// Chiffrement des coordonnées des clients (téléphone, e-mail), avec une clé PAR COMMERCE.
//
//  - Une clé maître (DATA_KEY, 32 octets en base64) reste hors de la base : dans le coffre à secrets
//    de l'hébergeur. Sans elle, une copie volée de la base ne montre aucun téléphone ni e-mail.
//  - Chaque commerce a sa propre clé, dérivée de la clé maître et de son identifiant (HKDF) :
//    la clé d'un commerce ne déchiffre rien chez un autre.
//  - Chiffrement AES-256-GCM : toute modification du texte chiffré est détectée.
//  - Pour retrouver un client par téléphone ou e-mail sans déchiffrer toute la base, on garde une
//    « empreinte » (HMAC) de la valeur : elle permet la comparaison exacte, pas la lecture.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config, ROOT } from '../config.js';

const KEY_FILE = path.join(ROOT, 'data', 'cle-chiffrement.key');
let master: Buffer | null = null;

function loadMasterKey(): Buffer {
  const fromEnv = process.env.DATA_KEY?.trim();
  if (fromEnv) {
    const key = Buffer.from(fromEnv, 'base64');
    if (key.length !== 32) throw new Error('DATA_KEY doit faire 32 octets en base64 (voir README, « Clé de chiffrement »).');
    return key;
  }
  // Tests : base en mémoire, clé en mémoire.
  if (config.pgliteDir === 'memory://') return crypto.randomBytes(32);
  // Sans DATA_KEY : clé gardée dans data/ (à côté de la base locale). Suffisant pour tester,
  // mais en production la clé doit être séparée de la base : mettez DATA_KEY.
  if (fs.existsSync(KEY_FILE)) return Buffer.from(fs.readFileSync(KEY_FILE, 'utf8').trim(), 'base64');
  fs.mkdirSync(path.dirname(KEY_FILE), { recursive: true });
  const key = crypto.randomBytes(32);
  fs.writeFileSync(KEY_FILE, key.toString('base64'), { mode: 0o600 });
  if (config.https) {
    console.warn('[Chiffrement] DATA_KEY absente : clé créée dans data/. En production, définissez DATA_KEY.');
  }
  return key;
}

const masterKey = () => (master ??= loadMasterKey());

const keys = new Map<string, { enc: Buffer; index: Buffer }>();
function merchantKeys(merchantId: string) {
  let k = keys.get(merchantId);
  if (!k) {
    const derive = (info: string) =>
      Buffer.from(crypto.hkdfSync('sha256', masterKey(), 'akfid-v1', `${info}:${merchantId}`, 32));
    k = { enc: derive('chiffrement'), index: derive('empreinte') };
    keys.set(merchantId, k);
  }
  return k;
}

/** Chiffre une valeur pour un commerce. Résultat : « v1.<base64url> ». */
export function seal(merchantId: string, field: string, value: string | null): string | null {
  if (value === null || value === '') return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', merchantKeys(merchantId).enc, iv);
  cipher.setAAD(Buffer.from(`${merchantId}:${field}`));
  const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return `v1.${Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url')}`;
}

/** Déchiffre une valeur. Lève une erreur si la clé n'est pas la bonne ou si la donnée a été modifiée. */
export function open(merchantId: string, field: string, sealed: string | null): string | null {
  if (!sealed) return null;
  if (!sealed.startsWith('v1.')) throw new Error('Format chiffré inconnu');
  const raw = Buffer.from(sealed.slice(3), 'base64url');
  const decipher = crypto.createDecipheriv('aes-256-gcm', merchantKeys(merchantId).enc, raw.subarray(0, 12));
  decipher.setAAD(Buffer.from(`${merchantId}:${field}`));
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8');
}

/** Téléphone ramené à une forme unique : « +33 6 12… », « 0033612… » et « 0612… » donnent la même chose. */
export function normalizePhone(value: string): string {
  const digits = value.replace(/[^\d+]/g, '');
  const fr = /^(?:\+33|0033)(\d{9})$/.exec(digits);
  if (fr) return `0${fr[1]}`;
  return digits.replace(/^00/, '+');
}

/** Empreinte (HMAC) pour la recherche exacte. Null si la valeur est vide. */
export function blindIndex(merchantId: string, field: 'phone' | 'email', value: string | null): string | null {
  if (!value) return null;
  const normalized = field === 'phone' ? normalizePhone(value) : value.trim().toLowerCase();
  if (!normalized) return null;
  return crypto.createHmac('sha256', merchantKeys(merchantId).index).update(`${field}:${normalized}`).digest('base64url');
}
