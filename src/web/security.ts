// En-têtes de sécurité envoyés avec chaque réponse.
import type { NextFunction, Request, Response } from 'express';
import { config } from '../config.js';

const CSP = [
  "default-src 'self'",
  "script-src 'self'", // aucun script injecté ne peut s'exécuter
  "style-src 'self' 'unsafe-inline'", // couleurs du commerce passées en style
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "media-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

export function securityHeaders(req: Request, res: Response, next: NextFunction): void {
  res.set({
    'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    // Le lien d'une carte est secret : il ne doit pas fuiter vers d'autres sites.
    'Referrer-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(self), microphone=(), geolocation=(), payment=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
  });
  if (config.https) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
}
