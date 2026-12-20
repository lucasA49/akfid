// Configuration, lue dans le fichier .env (voir .env.example).
import fs from 'node:fs';
import path from 'node:path';

try {
  process.loadEnvFile();
} catch {
  // pas de fichier .env : valeurs par défaut
}

export const ROOT = path.resolve(import.meta.dirname, '..');
const env = process.env;
const fromRoot = (p?: string) => (p ? path.resolve(ROOT, p) : '');
const exists = (p: string) => p !== '' && fs.existsSync(p);

const port = Number(env.PORT || 3010);
const baseUrl = (env.BASE_URL || `http://localhost:${port}`).replace(/\/+$/, '');

const apple = {
  passTypeId: env.APPLE_PASS_TYPE_ID || '',
  teamId: env.APPLE_TEAM_ID || '',
  certFile: fromRoot(env.APPLE_CERT_FILE),
  keyFile: fromRoot(env.APPLE_KEY_FILE),
  keyPassphrase: env.APPLE_KEY_PASSPHRASE || undefined,
  wwdrFile: fromRoot(env.APPLE_WWDR_FILE),
  apnsHost: env.APPLE_APNS_HOST || 'api.push.apple.com',
};

const google = {
  issuerId: env.GOOGLE_ISSUER_ID || '',
  serviceAccountFile: fromRoot(env.GOOGLE_SERVICE_ACCOUNT_FILE),
  /**
   * Le contenu du fichier JSON du compte de service, encodé en base64 : pour les hébergeurs
   * où l'on ne peut pas déposer de fichier (le dossier certs/ n'est jamais envoyé sur GitHub).
   */
  serviceAccountJson: env.GOOGLE_SERVICE_ACCOUNT_JSON || '',
};

export const config = {
  appName: env.APP_NAME || 'AKFID',
  port,
  /** Adresse publique du site. Apple et Google exigent du https en production. */
  baseUrl,
  https: baseUrl.startsWith('https://'),
  /** PostgreSQL en production. Vide : base PostgreSQL embarquée (PGlite) pour le développement. */
  databaseUrl: env.DATABASE_URL || '',
  /** Connexion utilisée pour les migrations (propriétaire des tables). Par défaut : DATABASE_URL. */
  migrationDatabaseUrl: env.MIGRATION_DATABASE_URL || env.DATABASE_URL || '',
  pgliteDir: env.PGLITE_DIR === 'memory://' ? 'memory://' : fromRoot(env.PGLITE_DIR || 'data/pgdata'),
  sessionDays: 30,
  /**
   * Double vérification (code à 6 chiffres) obligatoire pour les gérants.
   * Par défaut : obligatoire en ligne (https), facultative sur l'ordinateur pour tester facilement.
   */
  gerantTwoFactorRequired: env.GERANT_2FA ? env.GERANT_2FA === 'obligatoire' : baseUrl.startsWith('https://'),
  /** E-mails envoyés par Brevo (gratuit jusqu'à 300 par jour). */
  mail: {
    brevoApiKey: env.BREVO_API_KEY || '',
    from: env.MAIL_FROM || '',
    fromName: env.MAIL_FROM_NAME || env.APP_NAME || 'AKFID',
    enabled: Boolean(env.BREVO_API_KEY && env.MAIL_FROM),
  },
  /** Cloudflare Turnstile : anti-robots sur les formulaires publics (gratuit). */
  turnstile: {
    siteKey: env.TURNSTILE_SITE_KEY || '',
    secretKey: env.TURNSTILE_SECRET_KEY || '',
    enabled: Boolean(env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET_KEY),
  },
  /**
   * Abonnements payés par Stripe (carte ou prélèvement SEPA). Tant que ce n'est pas configuré,
   * rien ne change : les commerces sont activés à la main par le super-admin (facture + virement).
   */
  stripe: {
    secretKey: env.STRIPE_SECRET_KEY || '',
    webhookSecret: env.STRIPE_WEBHOOK_SECRET || '',
    prices: { starter: env.STRIPE_PRICE_STARTER || '', pro: env.STRIPE_PRICE_PRO || '' },
    enabled: Boolean(env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET && env.STRIPE_PRICE_STARTER && env.STRIPE_PRICE_PRO),
  },
  /** Durée de l'essai gratuit (jours), appliquée seulement quand Stripe est configuré. */
  trialDays: Math.max(0, Number(env.TRIAL_DAYS || 30)),
  /** Notifications de l'application mobile (service Expo, gratuit). Jeton facultatif. */
  expoAccessToken: env.EXPO_ACCESS_TOKEN || '',
  /** Caisses reliées : chaque fournisseur demande un compte développeur (gratuit). */
  pos: {
    sumup: {
      clientId: env.SUMUP_CLIENT_ID || '',
      clientSecret: env.SUMUP_CLIENT_SECRET || '',
      enabled: Boolean(env.SUMUP_CLIENT_ID && env.SUMUP_CLIENT_SECRET),
    },
    zettle: {
      clientId: env.ZETTLE_CLIENT_ID || '',
      clientSecret: env.ZETTLE_CLIENT_SECRET || '',
      enabled: Boolean(env.ZETTLE_CLIENT_ID && env.ZETTLE_CLIENT_SECRET),
    },
    square: {
      appId: env.SQUARE_APP_ID || '',
      appSecret: env.SQUARE_APP_SECRET || '',
      webhookKey: env.SQUARE_WEBHOOK_KEY || '',
      host: env.SQUARE_ENV === 'sandbox' ? 'https://connect.squareupsandbox.com' : 'https://connect.squareup.com',
      enabled: Boolean(env.SQUARE_APP_ID && env.SQUARE_APP_SECRET && env.SQUARE_WEBHOOK_KEY),
    },
  },
  apple: {
    ...apple,
    enabled: Boolean(
      apple.passTypeId && apple.teamId && exists(apple.certFile) && exists(apple.keyFile) && exists(apple.wwdrFile),
    ),
  },
  google: {
    ...google,
    enabled: Boolean(google.issuerId && (google.serviceAccountJson || exists(google.serviceAccountFile))),
  },
};
