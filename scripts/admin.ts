// Crée le compte super-admin (ou le réinitialise si vous avez perdu l'accès).
//   npm run admin -- vous@exemple.fr
// Le mot de passe est tiré au hasard et affiché UNE seule fois ici. À la première connexion sur /admin,
// vous scannerez un QR code avec votre application d'authentification (double vérification obligatoire).
import crypto from 'node:crypto';
import { z } from 'zod';
import { config } from '../src/config.js';
import { closeDb, initDb, withOwner } from '../src/db/index.js';
import { upsertAdmin } from '../src/repo/admin.js';
import { ensureSiteStopped } from './guard.js';

const email = z.email().safeParse(String(process.argv[2] ?? '').trim().toLowerCase());
if (!email.success) {
  console.error('Indiquez votre adresse e-mail :  npm run admin -- vous@exemple.fr');
  process.exit(1);
}

await ensureSiteStopped();
await initDb();
const password = crypto.randomBytes(15).toString('base64url');
const result = await withOwner((tx) => upsertAdmin(tx, email.data, password));
await closeDb();

console.log(`
${result === 'cree' ? 'Compte super-admin créé.' : 'Compte super-admin réinitialisé (nouveau mot de passe, double vérification à refaire).'}
  Adresse       : ${config.baseUrl}/admin
  E-mail        : ${email.data}
  Mot de passe  : ${password}
Notez ce mot de passe dans votre gestionnaire de mots de passe : il n'est affiché qu'ici.
À la première connexion, scannez le QR code avec votre application d'authentification.`);
