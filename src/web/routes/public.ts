// Adresses publiques : accueil, comptes, inscription des clients, carte en ligne, Wallet.
import crypto from 'node:crypto';
import express from 'express';
import QRCode from 'qrcode';
import { config } from '../../config.js';
import { withTenant, withoutTenant } from '../../db/index.js';
import { createCustomer, findCustomerByContact, setMarketingOptin } from '../../repo/customers.js';
import { customerDataExport, eraseCustomer } from '../../services/privacy.js';
import { createMerchant, getLogo, getMerchant } from '../../repo/merchants.js';
import {
  audit,
  checkCredentials,
  confirmPendingSession,
  consumeAuthToken,
  createStaff,
  deleteSession,
  emailTaken,
  findAuthToken,
  markEmailVerified,
  setPassword,
  staffSecurity,
  useTotpStep,
} from '../../repo/staff.js';
import { requestPasswordReset, sendVerificationEmail } from '../../services/account.js';
import { verifyTotp } from '../../lib/totp.js';
import { checkTurnstile } from '../../lib/turnstile.js';
import { cardMerchantId, loadCard, merchantIdBySlug } from '../../services/cards.js';
import { iconPng, isPng } from '../../lib/png.js';
import { subscribe } from '../../lib/live.js';
import { tooMany, reset } from '../../lib/rate-limit.js';
import * as apple from '../../wallet/apple.js';
import * as google from '../../wallet/google.js';
import { endSession, pendingSession, startSession, SUSPENDED_PAGE } from '../auth.js';
import { codeForm, confirmForm, enrollForm, firstError, forgotForm, loginForm, resetForm, signupForm } from '../forms.js';
import { APP_NAME, messagePage } from '../views/layout.js';
import * as views from '../views/public.js';

export const publicRoutes = express.Router();

const qrSvg = (text: string) => QRCode.toString(text, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
const notFound = (title: string, text: string) => messagePage({ title, text });

class EmailTakenError extends Error {}

const ROBOT = 'Vérification anti-robot échouée. Réessayez.';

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
    background_color: '#f5f6fa',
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
  if (!(await checkTurnstile(body['cf-turnstile-response'], req.ip))) {
    return void res.status(400).send(views.authPage({ mode: 'inscription', error: ROBOT, values }));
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
    sendVerificationEmail({ merchantId, staffId, email }).catch((error: Error) => console.error('[E-mail]', error.message));
    res.redirect('/espace/reglages?msg=bienvenue');
  } catch (error) {
    if (!(error instanceof EmailTakenError)) throw error;
    res.status(400).send(views.authPage({ mode: 'inscription', error: 'Un compte existe déjà avec cet e-mail.', values }));
  }
});

publicRoutes.get('/connexion', (req, res) => {
  const notice = req.query.msg === 'mdp' ? 'Mot de passe changé. Connectez-vous avec le nouveau.' : undefined;
  res.send(views.authPage({ mode: 'connexion', notice }));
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
  if (!(await checkTurnstile(req.body?.['cf-turnstile-response'], req.ip))) {
    return void res.status(400).send(views.authPage({ mode: 'connexion', error: ROBOT, values: { email } }));
  }
  const account = form.success ? await checkCredentials(form.data.email, form.data.password) : null;
  if (!account) {
    return void res
      .status(401)
      .send(views.authPage({ mode: 'connexion', error: 'E-mail ou mot de passe incorrect.', values: { email } }));
  }
  reset(key);
  const { merchant, me } = await withTenant(account.merchantId, async (tx) => ({
    merchant: await getMerchant(tx),
    me: await staffSecurity(tx, account.staffId),
  }));
  if (merchant.status === 'suspendu') return void res.status(403).send(SUSPENDED_PAGE());
  if (me?.totp_enabled) {
    // Mot de passe correct : il reste le code à 6 chiffres de l'application d'authentification.
    await startSession(req, res, account, { pending: true });
    return void res.redirect('/connexion/code');
  }
  await withTenant(account.merchantId, (tx) =>
    audit(tx, { merchantId: account.merchantId, staffId: account.staffId, action: 'connexion', ip: req.ip }),
  );
  await startSession(req, res, account);
  res.redirect('/espace');
});

// ---------- Double vérification à la connexion ----------

publicRoutes.get('/connexion/code', async (req, res) => {
  if (!(await pendingSession(req))) return void res.redirect('/connexion');
  res.send(views.codePage({}));
});

publicRoutes.post('/connexion/code', async (req, res) => {
  const pending = await pendingSession(req);
  if (!pending) return void res.redirect('/connexion');
  if (tooMany(`code|${pending.tokenHash}`, 5, 10 * 60_000)) {
    // 5 codes faux : on oblige à recommencer depuis le mot de passe.
    await withTenant(pending.merchantId, (tx) => deleteSession(tx, pending.tokenHash));
    return void res
      .status(429)
      .send(views.authPage({ mode: 'connexion', error: 'Trop de codes incorrects. Reconnectez-vous.' }));
  }
  const form = codeForm.safeParse(req.body ?? {});
  const ok =
    form.success &&
    (await withTenant(pending.merchantId, async (tx) => {
      const me = await staffSecurity(tx, pending.staffId);
      if (!me?.totp_enabled || !me.totp_secret) return false;
      const step = verifyTotp(me.totp_secret, form.data.code, me.totp_last_step);
      if (step === null || !(await useTotpStep(tx, pending.staffId, step))) return false;
      await confirmPendingSession(tx, pending.tokenHash, config.sessionDays);
      await audit(tx, {
        merchantId: pending.merchantId,
        staffId: pending.staffId,
        action: 'connexion',
        details: { double_verification: true },
        ip: req.ip,
      });
      return true;
    }));
  if (!ok) {
    return void res
      .status(401)
      .send(views.codePage({ error: 'Code incorrect. Vérifiez que l’heure de votre téléphone est juste, puis réessayez.' }));
  }
  res.redirect('/espace');
});

// ---------- Mot de passe oublié, vérification de l'adresse e-mail ----------

publicRoutes.get('/mot-de-passe-oublie', (_req, res) => {
  res.send(views.forgotPage({}));
});

publicRoutes.post('/mot-de-passe-oublie', async (req, res) => {
  const email = String(req.body?.email ?? '').slice(0, 120);
  if (tooMany(`forgot|${req.ip}`, 5, 3_600_000)) {
    return void res.status(429).send(views.forgotPage({ error: 'Trop de demandes. Réessayez dans une heure.', email }));
  }
  if (!(await checkTurnstile(req.body?.['cf-turnstile-response'], req.ip))) {
    return void res.status(400).send(views.forgotPage({ error: ROBOT, email }));
  }
  const form = forgotForm.safeParse(req.body ?? {});
  if (!form.success) return void res.status(400).send(views.forgotPage({ error: firstError(form.error), email }));
  await requestPasswordReset(form.data.email, req.ip).catch((error: Error) => console.error('[Mot de passe]', error.message));
  res.send(views.forgotPage({ sent: true }));
});

const expiredLink = () =>
  messagePage({ title: 'Lien expiré', text: 'Ce lien n’est plus valable. Refaites une demande depuis la page de connexion.' });

publicRoutes.get('/reinitialisation/:token', async (req, res) => {
  if (!(await findAuthToken(req.params.token, 'reinitialisation'))) return void res.status(404).send(expiredLink());
  res.set('Cache-Control', 'no-store').send(views.resetPage({}));
});

publicRoutes.post('/reinitialisation/:token', async (req, res) => {
  const link = await findAuthToken(req.params.token, 'reinitialisation');
  if (!link) return void res.status(404).send(expiredLink());
  const form = resetForm.safeParse(req.body ?? {});
  if (!form.success) return void res.status(400).send(views.resetPage({ error: firstError(form.error) }));
  const done = await withTenant(link.merchantId, async (tx) => {
    if (!(await consumeAuthToken(tx, link.tokenHash))) return false;
    await setPassword(tx, link.staffId, form.data.password);
    await markEmailVerified(tx, link.staffId); // le lien reçu prouve que l'adresse est la bonne
    await audit(tx, { merchantId: link.merchantId, staffId: link.staffId, action: 'mot_de_passe.modification', ip: req.ip });
    return true;
  });
  if (!done) return void res.status(404).send(expiredLink());
  res.redirect('/connexion?msg=mdp');
});

publicRoutes.get('/verification/:token', async (req, res) => {
  const link = await findAuthToken(req.params.token, 'verification');
  if (!link) return void res.status(404).send(expiredLink());
  await withTenant(link.merchantId, async (tx) => {
    if (!(await consumeAuthToken(tx, link.tokenHash))) return;
    await markEmailVerified(tx, link.staffId);
    await audit(tx, { merchantId: link.merchantId, staffId: link.staffId, action: 'email.verification', ip: req.ip });
  });
  res.send(messagePage({ title: 'Adresse confirmée', text: 'Merci ! Votre adresse e-mail est confirmée.', ok: true }));
});

// ---------- État du service (surveillance par l'hébergeur ou UptimeRobot) ----------

publicRoutes.get('/sante', async (_req, res) => {
  try {
    await withoutTenant((tx) => tx.query('select 1'));
    res.set('Cache-Control', 'no-store').json({ ok: true });
  } catch {
    res.status(503).json({ ok: false });
  }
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

  const turnstileOk = await checkTurnstile(body['cf-turnstile-response'], req.ip);
  const result = await withTenant(merchantId, async (tx) => {
    const merchant = await getMerchant(tx);
    if (merchant.status === 'suspendu') return { merchant, error: 'Ce programme de fidélité est en pause.' };
    if (tooMany(`enroll|${req.ip}`, 20, 3_600_000)) return { merchant, error: 'Trop d’inscriptions. Réessayez plus tard.' };
    if (!turnstileOk) return { merchant, error: ROBOT };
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
      offer: card.offer,
      flash: req.query.msg === 'offres_oui' ? 'Vous recevrez les offres.' : req.query.msg === 'offres_non' ? 'Vous ne recevrez plus d’offres.' : null,
    }),
  );
});

// ---------- Données personnelles du client (RGPD), avec le lien secret de sa carte ----------

/** Les formulaires de la carte n'acceptent que les envois venant de notre propre site. */
function fromOurSite(req: express.Request): boolean {
  const origin = req.get('origin');
  return !origin || origin === new URL(config.baseUrl).origin;
}

publicRoutes.get('/carte/:token/mes-donnees', async (req, res) => {
  const merchantId = await cardMerchantId(req.params.token);
  const data = merchantId ? await customerDataExport(merchantId, req.params.token) : null;
  if (!data) return void res.status(404).send(cardNotFound());
  res
    .set({
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="mes-donnees.json"',
      'Cache-Control': 'no-store',
    })
    .send(JSON.stringify(data, null, 2));
});

// Lien « ne plus recevoir les offres » des e-mails : une page de confirmation (un lien seul ne change rien).
publicRoutes.get('/carte/:token/offres', async (req, res) => {
  const card = await loadCard(req.params.token);
  if (!card) return void res.status(404).send(cardNotFound());
  res.set('Cache-Control', 'no-store').send(views.consentPage({ merchant: card.merchant, customer: card.customer }));
});

publicRoutes.post('/carte/:token/offres', async (req, res) => {
  const card = await loadCard(req.params.token);
  if (!card) return void res.status(404).send(cardNotFound());
  if (!fromOurSite(req)) return void res.sendStatus(403);
  const optin = req.body?.optin === '1';
  await withTenant(card.merchant.id, async (tx) => {
    await setMarketingOptin(tx, card.customer.id, optin);
    await audit(tx, {
      merchantId: card.merchant.id,
      staffId: null,
      action: optin ? 'client.offres_acceptees' : 'client.offres_refusees',
      details: { code: card.customer.code },
    });
  });
  res.redirect(`/carte/${card.customer.token}?msg=${optin ? 'offres_oui' : 'offres_non'}`);
});

publicRoutes.post('/carte/:token/supprimer', async (req, res) => {
  const card = await loadCard(req.params.token);
  if (!card) return void res.status(404).send(cardNotFound());
  if (!fromOurSite(req)) return void res.sendStatus(403);
  if (tooMany(`erase|${req.ip}`, 10, 3_600_000)) return void res.sendStatus(429);
  if (!confirmForm.safeParse(req.body ?? {}).success) return void res.redirect(`/carte/${card.customer.token}`);
  await eraseCustomer({ merchantId: card.merchant.id, customerId: card.customer.id, by: 'client', ip: req.ip });
  res.send(
    messagePage({
      title: 'Carte supprimée',
      text: `Votre carte ${card.merchant.name} et tout son historique ont été effacés. Vous pouvez aussi la retirer de votre téléphone (Wallet ou écran d’accueil).`,
      ok: true,
    }),
  );
});

// La carte s'ajoute à l'écran d'accueil comme une application, au nom et aux couleurs du commerce.
publicRoutes.get('/carte/:token/manifest.webmanifest', async (req, res) => {
  const card = await loadCard(req.params.token);
  if (!card) return void res.sendStatus(404);
  const path = `/carte/${card.customer.token}`;
  res
    .type('application/manifest+json')
    .set('Cache-Control', 'no-store')
    .send({
      name: `Ma carte ${card.merchant.name}`,
      short_name: card.merchant.name.slice(0, 20),
      start_url: path,
      scope: path,
      display: 'standalone',
      background_color: card.merchant.color,
      theme_color: card.merchant.color,
      icons: [{ src: `/logo/${card.merchant.slug}.png`, sizes: 'any', type: 'image/png', purpose: 'any' }],
    });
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
    .send(apple.buildPass(card.merchant, card.customer, card.logo, card.offer));
});

publicRoutes.get('/carte/:token/google', async (req, res) => {
  if (!config.google.enabled) return void res.status(404).send(notFound('Indisponible', 'Google Wallet n’est pas encore configuré.'));
  const card = await loadCard(req.params.token);
  if (!card) return void res.status(404).send(cardNotFound());
  res.redirect(google.saveUrl(card.merchant, card.customer, card.offer));
});
