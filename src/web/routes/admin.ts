// Panel super-admin : activer ou suspendre les commerces, chiffres globaux, journal d'audit,
// état des certificats. Connexion : mot de passe + code à 6 chiffres (obligatoire), session d'1 heure.
// En ligne, ajouter devant Cloudflare Access (voir README) : il faut prouver son identité avant même de voir la page.
import crypto from 'node:crypto';
import fs from 'node:fs';
import express, { type NextFunction, type Request, type Response } from 'express';
import QRCode from 'qrcode';
import { config } from '../../config.js';
import { tooMany } from '../../lib/rate-limit.js';
import { newTotpSecret, otpauthUrl, verifyTotp } from '../../lib/totp.js';
import {
  adminAudit,
  adminMerchants,
  adminResetTotp,
  adminSetStatus,
  adminStats,
  confirmAdminSession,
  endAdminSession,
  findAdminAccount,
  findAdminSession,
  setAdminTotpSecret,
  startAdminSession,
  type AdminSession,
} from '../../repo/admin.js';
import { hashPassword, verifyPassword } from '../../repo/staff.js';
import { readCookie } from '../auth.js';
import { codeForm, UUID } from '../forms.js';
import * as views from '../views/admin.js';
import { APP_NAME, messagePage, type Flash } from '../views/layout.js';

export const adminRoutes = express.Router();

const COOKIE = config.https ? '__Host-akfid-admin' : 'akfid-admin';
const DUMMY_HASH = hashPassword(crypto.randomBytes(16).toString('hex'));

declare module 'express-serve-static-core' {
  interface Request {
    admin?: AdminSession;
  }
}

// Le panel ne doit jamais être mis en cache ni indexé.
adminRoutes.use((req: Request, res: Response, next: NextFunction) => {
  res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' });
  next();
});

async function loadAdmin(req: Request): Promise<AdminSession | null> {
  const token = readCookie(req, COOKIE);
  return token ? findAdminSession(token) : null;
}

const setCookie = (res: Response, token: string) =>
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'strict', secure: config.https, path: '/', maxAge: 3_600_000 });
const clearCookie = (res: Response) =>
  res.clearCookie(COOKIE, { httpOnly: true, sameSite: 'strict', secure: config.https, path: '/' });

/** Exige une session admin complète (mot de passe + code). Vérifie le jeton CSRF des formulaires. */
async function requireAdmin(req: Request, res: Response, next: NextFunction): Promise<void> {
  const admin = await loadAdmin(req);
  if (!admin) return res.redirect('/admin/connexion');
  if (admin.pending) return res.redirect('/admin/code');
  if (req.method === 'POST') {
    const sent = Buffer.from(String(req.body?._csrf ?? ''));
    const expected = Buffer.from(admin.csrf);
    if (sent.length !== expected.length || !crypto.timingSafeEqual(sent, expected)) {
      res.status(403).send(messagePage({ title: 'Formulaire expiré', text: 'Rechargez la page et recommencez.' }));
      return;
    }
  }
  req.admin = admin;
  next();
}

// ---------- Connexion ----------

adminRoutes.get('/connexion', (_req, res) => {
  res.send(views.adminLoginPage({}));
});

adminRoutes.post('/connexion', async (req, res) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase().slice(0, 120);
  const password = String(req.body?.password ?? '').slice(0, 200);
  if (tooMany(`admin-login|${req.ip}`, 5, 15 * 60_000)) {
    return void res.status(429).send(views.adminLoginPage({ error: 'Trop d’essais. Réessayez dans 15 minutes.', email }));
  }
  const account = email ? await findAdminAccount(email) : undefined;
  const valid = verifyPassword(password, account?.password_hash ?? DUMMY_HASH);
  if (!account || !valid) {
    return void res.status(401).send(views.adminLoginPage({ error: 'E-mail ou mot de passe incorrect.', email }));
  }
  setCookie(res, await startAdminSession(account.admin_id));
  res.redirect('/admin/code');
});

async function codeView(admin: AdminSession, error?: string) {
  if (admin.totpEnabled) return views.adminCodePage({ error });
  // Première connexion : on crée la clé de l'application d'authentification.
  let secret = admin.totpSecret;
  if (!secret) {
    secret = newTotpSecret();
    await setAdminTotpSecret(admin.tokenHash, secret);
  }
  const qrSvg = await QRCode.toString(otpauthUrl(`${APP_NAME} Admin`, admin.email, secret), { type: 'svg', margin: 1 });
  return views.adminCodePage({ error, setup: { qrSvg, secret } });
}

adminRoutes.get('/code', async (req, res) => {
  const admin = await loadAdmin(req);
  if (!admin) return void res.redirect('/admin/connexion');
  if (!admin.pending) return void res.redirect('/admin');
  res.send(await codeView(admin));
});

adminRoutes.post('/code', async (req, res) => {
  const admin = await loadAdmin(req);
  if (!admin) return void res.redirect('/admin/connexion');
  if (!admin.pending) return void res.redirect('/admin');
  if (tooMany(`admin-code|${admin.tokenHash}`, 5, 10 * 60_000)) {
    await endAdminSession(admin.tokenHash);
    clearCookie(res);
    return void res.status(429).send(views.adminLoginPage({ error: 'Trop de codes incorrects. Recommencez.' }));
  }
  const form = codeForm.safeParse(req.body ?? {});
  const step = form.success && admin.totpSecret ? verifyTotp(admin.totpSecret, form.data.code, admin.totpLastStep) : null;
  if (step === null || !(await confirmAdminSession(admin.tokenHash, step))) {
    return void res.status(401).send(await codeView(admin, 'Code incorrect.'));
  }
  setCookie(res, readCookie(req, COOKIE)!); // la session dure maintenant 1 heure
  res.redirect('/admin');
});

adminRoutes.post('/deconnexion', async (req, res) => {
  const admin = await loadAdmin(req);
  if (admin) await endAdminSession(admin.tokenHash);
  clearCookie(res);
  res.redirect('/admin/connexion');
});

// ---------- Tableau de bord ----------

/** État des services : certificat Apple (date d'expiration), Google, e-mails, anti-robots. */
function serviceStatus(): views.ServiceStatus[] {
  const services: views.ServiceStatus[] = [];
  if (config.apple.enabled) {
    try {
      const cert = new crypto.X509Certificate(fs.readFileSync(config.apple.certFile));
      const days = Math.floor((new Date(cert.validTo).getTime() - Date.now()) / 86_400_000);
      services.push({
        label: 'Apple Wallet',
        ok: days > 0,
        warn: days <= 30,
        detail: days > 0 ? `Certificat valable encore ${days} jours${days <= 30 ? ' : à renouveler !' : ''}` : 'Certificat expiré !',
      });
    } catch {
      services.push({ label: 'Apple Wallet', ok: false, detail: 'Certificat illisible' });
    }
  } else {
    services.push({ label: 'Apple Wallet', ok: false, detail: 'Non configuré (compte Apple à 99 €/an)' });
  }
  services.push({
    label: 'Google Wallet',
    ok: config.google.enabled,
    detail: config.google.enabled ? 'Configuré' : 'Non configuré (gratuit)',
  });
  services.push({
    label: 'E-mails (Brevo)',
    ok: config.mail.enabled,
    detail: config.mail.enabled ? `Envoi depuis ${config.mail.from}` : 'Non configuré : les e-mails ne partent pas',
  });
  services.push({
    label: 'Anti-robots (Turnstile)',
    ok: config.turnstile.enabled,
    detail: config.turnstile.enabled ? 'Actif sur les formulaires publics' : 'Non configuré',
  });
  services.push({
    label: 'Double vérification des gérants',
    ok: config.gerantTwoFactorRequired,
    detail: config.gerantTwoFactorRequired ? 'Obligatoire' : 'Facultative (normal en local)',
  });
  return services;
}

function adminFlash(query: Request['query']): Flash | null {
  switch (query.msg) {
    case 'statut':
      return { type: 'ok', text: 'Statut du commerce mis à jour.' };
    case '2fa':
      return { type: 'ok', text: 'Double vérification du gérant réinitialisée : il la refera à sa prochaine connexion.' };
    default:
      return null;
  }
}

adminRoutes.get('/', requireAdmin, async (req, res) => {
  const admin = req.admin!;
  const [stats, merchants] = await Promise.all([adminStats(admin.tokenHash), adminMerchants(admin.tokenHash)]);
  res.send(
    views.adminDashboard({
      csrf: admin.csrf,
      email: admin.email,
      stats,
      merchants,
      services: serviceStatus(),
      flash: adminFlash(req.query),
    }),
  );
});

adminRoutes.get('/journal', requireAdmin, async (req, res) => {
  const admin = req.admin!;
  res.send(views.adminAuditPage({ csrf: admin.csrf, entries: await adminAudit(admin.tokenHash, 200) }));
});

adminRoutes.post('/commerces/:id/statut', requireAdmin, async (req, res) => {
  const id = String(req.params.id);
  const status = String(req.body?.status ?? '');
  if (!UUID.test(id) || !(await adminSetStatus(req.admin!.tokenHash, id, status, req.ip))) return void res.sendStatus(404);
  res.redirect('/admin?msg=statut');
});

adminRoutes.post('/commerces/:id/2fa', requireAdmin, async (req, res) => {
  const id = String(req.params.id);
  if (!UUID.test(id)) return void res.sendStatus(404);
  await adminResetTotp(req.admin!.tokenHash, id, req.ip);
  res.redirect('/admin?msg=2fa');
});
