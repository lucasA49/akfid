// Connexion de l'équipe du commerce : cookie de session, rôles, protection CSRF.
import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { config } from '../config.js';
import { withTenant } from '../db/index.js';
import { getMerchant } from '../repo/merchants.js';
import { access, hasPro } from '../services/billing.js';
import { createSession, deleteSession, findPendingSession, findSession, staffSecurity, type SessionInfo } from '../repo/staff.js';
import type { Role } from '../repo/types.js';
import type { Viewer } from './views/layout.js';
import { messagePage } from './views/layout.js';

const COOKIE = config.https ? '__Host-akfid' : 'akfid';

declare module 'express-serve-static-core' {
  interface Request {
    session?: SessionInfo;
    viewer?: Viewer;
  }
}

export function readCookie(req: Request, name: string): string | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index > 0 && part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim());
  }
  return null;
}

export async function startSession(
  req: Request,
  res: Response,
  account: { staffId: string; merchantId: string },
  options: { pending?: boolean } = {},
): Promise<void> {
  const { token } = await withTenant(account.merchantId, async (tx) => {
    await tx.query('delete from sessions where expires_at < now()');
    return createSession(tx, {
      ...account,
      userAgent: req.get('user-agent'),
      days: config.sessionDays,
      pending: options.pending ?? false,
    });
  });
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.https,
    path: '/',
    maxAge: config.sessionDays * 86_400_000,
  });
}

export async function endSession(req: Request, res: Response): Promise<void> {
  if (req.session) {
    const { merchantId, tokenHash } = req.session;
    await withTenant(merchantId, (tx) => deleteSession(tx, tokenHash));
  }
  res.clearCookie(COOKIE, { path: '/', httpOnly: true, sameSite: 'lax', secure: config.https });
}

/** Session en attente du code à 6 chiffres (mot de passe déjà vérifié), ou null. */
export async function pendingSession(req: Request) {
  const token = readCookie(req, COOKIE);
  return token && token.length < 100 ? findPendingSession(token) : null;
}

/** Charge la session si le cookie est présent (sans l'exiger). */
export async function loadSession(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const token = readCookie(req, COOKIE);
  if (token && token.length < 100) {
    const session = await findSession(token);
    if (session) req.session = session;
  }
  next();
}

const sameSecret = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/** Exige une session ; vérifie le jeton CSRF sur les formulaires envoyés. */
export async function requireStaff(req: Request, res: Response, next: NextFunction): Promise<void> {
  const session = req.session;
  if (!session) {
    if (req.method === 'GET') return res.redirect('/connexion');
    res.sendStatus(401);
    return;
  }
  if (req.method === 'POST' && !sameSecret(String(req.body?._csrf ?? ''), session.csrf)) {
    res.status(403).send(messagePage({ title: 'Formulaire expiré', text: 'Rechargez la page et recommencez.' }));
    return;
  }
  const { merchant, me } = await withTenant(session.merchantId, async (tx) => ({
    merchant: await getMerchant(tx),
    me: await staffSecurity(tx, session.staffId),
  }));
  if (!me) {
    await endSession(req, res);
    return res.redirect('/connexion');
  }
  if (merchant.status === 'suspendu') {
    await endSession(req, res);
    res.status(403).send(SUSPENDED_PAGE());
    return;
  }
  req.viewer = {
    merchant,
    role: session.role,
    name: session.name,
    csrf: session.csrf,
    email: me.email,
    emailVerified: me.email_verified,
    totpEnabled: me.totp_enabled,
    access: access(merchant),
  };
  // Double vérification obligatoire pour les gérants : tant qu'elle n'est pas activée,
  // seule la page qui permet de l'activer est accessible.
  if (config.gerantTwoFactorRequired && session.role === 'gerant' && !me.totp_enabled && !req.path.startsWith('/securite')) {
    if (req.method === 'GET') return res.redirect('/espace/securite');
    res.status(403).send(messagePage({ title: 'Double vérification requise', text: 'Activez d’abord la double vérification.', viewer: req.viewer }));
    return;
  }
  // Essai terminé ou abonnement arrêté : le gérant ne voit plus que la page Abonnement (et son compte).
  // Les cartes des clients continuent de fonctionner : on ne pénalise jamais le client final.
  if (!req.viewer.access.ok) {
    if (session.role === 'gerant') {
      if (req.path.startsWith('/abonnement') || req.path.startsWith('/securite')) return next();
      if (req.method === 'GET') return res.redirect('/espace/abonnement');
    }
    res.status(402).send(
      messagePage({
        title: 'Abonnement à renouveler',
        text:
          session.role === 'gerant'
            ? 'Choisissez une formule pour continuer à utiliser votre espace.'
            : 'L’abonnement du commerce est à renouveler : prévenez le gérant. Les cartes de vos clients fonctionnent toujours.',
      }),
    );
    return;
  }
  next();
}

export const SUSPENDED_PAGE = () =>
  messagePage({
    title: 'Espace suspendu',
    text: 'L’espace de ce commerce est suspendu. Contactez-nous pour le réactiver : vos données sont conservées.',
  });

/** Offres, statistiques et caisse : formule Pro (ou essai gratuit). */
export function requirePro(req: Request, res: Response, next: NextFunction): void {
  if (req.viewer && !hasPro(req.viewer.merchant)) {
    res.status(402).send(
      messagePage({
        title: 'Formule Pro',
        text: 'Cette fonction fait partie de la formule Pro (49 €/mois). Vous pouvez changer de formule depuis la page Abonnement, dans Réglages.',
        viewer: req.viewer,
      }),
    );
    return;
  }
  next();
}

export function requireRole(role: Role) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.viewer?.role !== role) {
      res.status(403).send(
        messagePage({ title: 'Accès réservé', text: 'Cette page est réservée au gérant du commerce.', viewer: req.viewer }),
      );
      return;
    }
    next();
  };
}
