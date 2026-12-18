// Cloudflare Turnstile : vérifie qu'un formulaire public a été envoyé par une personne, pas un robot.
// Inactif tant que les clés ne sont pas dans .env (rien ne change alors pour les formulaires).
import { config } from '../config.js';

export const turnstileEnabled = () => config.turnstile.enabled;

/** Zone affichée dans le formulaire (le script de Cloudflare la remplit). */
export const turnstileField = () =>
  config.turnstile.enabled
    ? `<div class="cf-turnstile" data-sitekey="${config.turnstile.siteKey}" data-language="fr" data-theme="auto"></div>`
    : '';

export const TURNSTILE_SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js';

/** true si le formulaire est accepté (toujours vrai quand Turnstile n'est pas configuré). */
export async function checkTurnstile(token: unknown, ip: string | undefined): Promise<boolean> {
  if (!config.turnstile.enabled) return true;
  if (typeof token !== 'string' || token.length === 0 || token.length > 2048) return false;
  try {
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: new URLSearchParams({ secret: config.turnstile.secretKey, response: token, ...(ip ? { remoteip: ip } : {}) }),
    });
    const result = (await response.json()) as { success?: boolean };
    return result.success === true;
  } catch (error) {
    console.error('[Turnstile]', (error as Error).message);
    return false;
  }
}
