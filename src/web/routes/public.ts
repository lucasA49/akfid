// Adresses publiques : accueil, comptes, inscription des clients, carte en ligne, Wallet.
import crypto from 'node:crypto';
import express from 'express';
import QRCode from 'qrcode';
import { config } from '../../config.js';
import { withTenant } from '../../db/index.js';
import { createCustomer, findCustomerByContact } from '../../repo/customers.js';
import { createMerchant, getLogo, getMerchant } from '../../repo/merchants.js';
import { audit, checkCredentials, createStaff, emailTaken } from '../../repo/staff.js';
import { cardMerchantId, loadCard, merchantIdBySlug } from '../../services/cards.js';
import { iconPng, isPng } from '../../lib/png.js';
import { subscribe } from '../../lib/live.js';
import { tooMany, reset } from '../../lib/rate-limit.js';
import * as apple from '../../wallet/apple.js';
import * as google from '../../wallet/google.js';
import { endSession, startSession } from '../auth.js';
import { enrollForm, firstError, loginForm, signupForm } from '../forms.js';
import { APP_NAME, messagePage } from '../views/layout.js';
import * as views from '../views/public.js';

export const publicRoutes = express.Router();

const qrSvg = (text: string) => QRCode.toString(text, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
const notFound = (title: string, text: string) => messagePage({ title, text });

class EmailTakenError extends Error {}

// ---------- Accueil, application installable ----------

publicRoutes.get('/', (_req, res) => {
  res.send(views.homePage());
});

publicRoutes.get('/manifest.webmanifest', (_req, res) => {
  res.type('application/manifest+json').send({
    name: `${APP_NAME} – Espace commerçant`,
    short_name: APP_NAME,
    start_url: '/espace',
    scope: '/',
    display: 'standalone',
    background_color: '#f6f7fb',
    theme_color: '#4f46e5',
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
  });
});

const appIcons = new Map([192, 512].map((size) => [size, iconPng(size, '#4f46e5')]));
publicRoutes.get(['/icon-192.png', '/icon-512.png'], (req, res) => {
  const size = req.path.includes('512') ? 512 : 192;
  res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400' }).send(appIcons.get(size));
});

// ---------- Comptes commerçants ----------

publicRoutes.get('/inscription', (_req, res) => {
  res.send(views.authPage({ mode: 'inscription' }));
});

publicRoutes.post('/inscription', async (req, res) => {
  const body = req.body ?? {};
  const values = { name: String(body.name ?? ''), email: String(body.email ?? '') };
  if (tooMany(`signup|${req.ip}`, 10, 3_600_000)) {
    return void res
      .status(429)
      .send(views.authPage({ mode: 'inscription', error: 'Trop d’essais. Réessayez dans une heure.', values }));
  }
  const form = signupForm.safeParse(body);
  if (!form.success) {
    return void res.status(400).send(views.authPage({ mode: 'inscription', error: firstError(form.error), values }));
  }
  const { name, owner, email, password } = form.data;
  if (await emailTaken(email)) {
    return void res
      .status(400)
      .send(views.authPage({ mode: 'inscription', error: 'Un compte existe déjà avec cet e-mail.', values }));
  }

  const merchantId = crypto.randomUUID();
  try {
    const staffId = await withTenant(merchantId, async (tx) => {
      await createMerchant(tx, merchantId, name);
      const staff = await createStaff(tx, merchantId, { name: owner, email, password, role: 'gerant' });
      if (!staff) throw new EmailTakenError();
      await audit(tx, { merchantId, staffId: staff.id, action: 'commerce.creation', ip: req.ip });
      return staff.id;
    });
    await startSession(req, res, { staffId, merchantId });
    res.redirect('/espace/reglages?msg=bienvenue');
  } catch (error) {
    if (!(error instanceof EmailTakenError)) throw error;
    res.status(400).send(views.authPage({ mode: 'inscription', error: 'Un compte existe déjà avec cet e-mail.', values }));
  }
});

publicRoutes.get('/connexion', (_req, res) => {
  res.send(views.authPage({ mode: 'connexion' }));
});

publicRoutes.post('/connexion', async (req, res) => {
  const form = loginForm.safeParse(req.body ?? {});
  const email = form.success ? form.data.email : '';
  const key = `login|${req.ip}|${email}`;
  if (tooMany(key, 10, 15 * 60_000) || tooMany(`login-ip|${req.ip}`, 50, 15 * 60_000)) {
    return void res
      .status(429)
      .send(views.authPage({ mode: 'connexion', error: 'Trop d’essais. Réessayez dans 15 minutes.', values: { email } }));
  }
  const account = form.success ? await checkCredentials(form.data.email, form.data.password) : null;
  if (!account) {
    return void res
      .status(401)
      .send(views.authPage({ mode: 'connexion', error: 'E-mail ou mot de passe incorrect.', values: { email } }));
  }
  reset(key);
  await withTenant(account.merchantId, (tx) =>
    audit(tx, { merchantId: account.merchantId, staffId: account.staffId, action: 'connexion', ip: req.ip }),
  );
  await startSession(req, res, account);
  res.redirect('/espace');
});

publicRoutes.post('/deconnexion', async (req, res) => {
  // Pas de jeton CSRF exigé ici : au pire, un site tiers déconnecterait le commerçant.
  await endSession(req, res);
  res.redirect('/');
});

// ---------- Logo et inscription des clients ----------

publicRoutes.get('/logo/:slug.png', async (req, res) => {
  const merchantId = await merchantIdBySlug(req.params.slug);
  if (!merchantId) return void res.sendStatus(404);
  const { merchant, logo } = await withTenant(merchantId, async (tx) => ({
    merchant: await getMerchant(tx),
    logo: await getLogo(tx),
  }));
  const png = logo && isPng(logo) ? logo : iconPng(660, merchant.color);
  res.set({ 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=300' }).send(png);
});

// Page d'inscription (ouverte en scannant l'affiche du commerçant).
publicRoutes.get('/c/:slug', async (req, res) => {
  const merchantId = await merchantIdBySlug(req.params.slug);
  if (!merchantId) return void res.status(404).send(notFound('Commerce introuvable', 'Ce lien n’est pas valide.'));
  const merchant = await withTenant(merchantId, getMerchant);
  res.send(views.enrollPage({ merchant }));
});

publicRoutes.post('/c/:slug', async (req, res) => {
  const merchantId = await merchantIdBySlug(req.params.slug);
  if (!merchantId) return void res.sendStatus(404);
  const body = req.body ?? {};
  const values = {
    first_name: String(body.first_name ?? ''),
    phone: String(body.phone ?? ''),
    email: String(body.email ?? ''),
    marketing: body.marketing === '1',
  };

  const result = await withTenant(merchantId, async (tx) => {
    const merchant = await getMerchant(tx);
    if (merchant.status === 'suspendu') return { merchant, error: 'Ce programme de fidélité est en pause.' };
    if (tooMany(`enroll|${req.ip}`, 20, 3_600_000)) return { merchant, error: 'Trop d’inscriptions. Réessayez plus tard.' };
    const form = enrollForm.safeParse(body);
    if (!form.success) return { merchant, error: firstError(form.error) };
    const { first_name, phone, email, marketing } = form.data;
    if (await findCustomerByContact(tx, { phone, email })) {
      return {
        merchant,
        error: `Vous avez déjà une carte chez ${merchant.name}. Demandez au commerçant de vous la renvoyer.`,
      };
    }
    const customer = await createCustomer(tx, merchantId, { firstName: first_name, phone, email, marketingOptin: marketing });
    return { merchant, token: customer.token };
  });

  if ('token' in result) return void res.redirect(`/carte/${result.token}`);
  res.status(400).send(views.enrollPage({ merchant: result.merchant, error: result.error, values }));
});

// ---------- Carte du client ----------

const cardNotFound = () => notFound('Carte introuvable', 'Ce lien de carte n’est pas valide.');

publicRoutes.get('/carte/:token', async (req, res) => {
  const card = await loadCard(req.params.token);
  if (!card) return void res.status(404).send(cardNotFound());
  res.set('Cache-Control', 'no-store').send(
    views.cardPage({
      merchant: card.merchant,
      customer: card.customer,
      qrSvg: await qrSvg(card.customer.code),
      apple: config.apple.enabled,
      google: config.google.enabled,
    }),
  );
});

publicRoutes.get('/carte/:token/live', async (req, res) => {
  if (!(await cardMerchantId(req.params.token))) return void res.sendStatus(404);
  subscribe(req.params.token, req, res);
});

publicRoutes.get('/carte/:token/apple.pkpass', async (req, res) => {
  if (!config.apple.enabled) return void res.status(404).send(notFound('Indisponible', 'Apple Wallet n’est pas encore configuré.'));
  const card = await loadCard(req.params.token, true);
  if (!card) return void res.status(404).send(cardNotFound());
  res
    .set({
      'Content-Type': 'application/vnd.apple.pkpass',
      'Content-Disposition': `attachment; filename="carte-${card.merchant.slug}.pkpass"`,
      'Last-Modified': new Date(card.customer.updated_at).toUTCString(),
      'Cache-Control': 'no-store',
    })
    .send(apple.buildPass(card.merchant, card.customer, card.logo));
});

publicRoutes.get('/carte/:token/google', async (req, res) => {
  if (!config.google.enabled) return void res.status(404).send(notFound('Indisponible', 'Google Wallet n’est pas encore configuré.'));
  const card = await loadCard(req.params.token);
  if (!card) return void res.status(404).send(cardNotFound());
  res.redirect(google.saveUrl(card.merchant, card.customer));
});
