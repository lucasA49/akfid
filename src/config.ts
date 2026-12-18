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
  apple: {
    ...apple,
    enabled: Boolean(
      apple.passTypeId && apple.teamId && exists(apple.certFile) && exists(apple.keyFile) && exists(apple.wwdrFile),
    ),
  },
  google: {
    ...google,
    enabled: Boolean(google.issuerId && exists(google.serviceAccountFile)),
  },
};
