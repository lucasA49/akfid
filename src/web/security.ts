// En-têtes de sécurité envoyés avec chaque réponse.
import type { NextFunction, Request, Response } from 'express';
import { config } from '../config.js';

// Cloudflare Turnstile (anti-robots) n'est autorisé que s'il est configuré.
const turnstile = config.turnstile.enabled ? ' https://challenges.cloudflare.com' : '';

// Formulaires qui redirigent vers une page de paiement (Stripe) ou d'autorisation (caisses) :
// le navigateur n'accepte ces redirections que vers les adresses listées ici.
const formTargets = [
  ...(config.stripe.enabled ? ['https://checkout.stripe.com', 'https://billing.stripe.com'] : []),
  ...(config.pos.square.enabled ? [config.pos.square.host] : []),
  ...(config.pos.zettle.enabled ? ['https://oauth.zettle.com'] : []),
  ...(config.pos.sumup.enabled ? ['https://api.sumup.com'] : []),
]
  .map((host) => ` ${host}`)
  .join('');

const CSP = [
  "default-src 'self'",
  `script-src 'self'${turnstile}`, // aucun script injecté ne peut s'exécuter
  "style-src 'self' 'unsafe-inline'", // couleurs du commerce passées en style
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "media-src 'self' blob:",
  config.turnstile.enabled ? 'frame-src https://challenges.cloudflare.com' : "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  `form-action 'self'${formTargets}`,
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
