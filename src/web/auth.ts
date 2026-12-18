// Connexion de l'équipe du commerce : cookie de session, rôles, protection CSRF.
import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { config } from '../config.js';
import { withTenant } from '../db/index.js';
import { getMerchant } from '../repo/merchants.js';
import { createSession, deleteSession, findSession, type SessionInfo } from '../repo/staff.js';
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

function readCookie(req: Request, name: string): string | null {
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
): Promise<void> {
  const { token } = await withTenant(account.merchantId, async (tx) => {
    await tx.query('delete from sessions where expires_at < now()');
    return createSession(tx, { ...account, userAgent: req.get('user-agent'), days: config.sessionDays });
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
  const merchant = await withTenant(session.merchantId, getMerchant);
  req.viewer = { merchant, role: session.role, name: session.name, csrf: session.csrf };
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
