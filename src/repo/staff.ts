// Comptes des commerces (gérants et vendeurs), sessions et journal d'audit.
import crypto from 'node:crypto';
import { withoutTenant, type Tx } from '../db/index.js';
import type { Role, Staff, StaffSecurity } from './types.js';

// ---------- Mots de passe ----------

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt:${salt.toString('hex')}:${hash.toString('hex')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, salt, hash] = stored.split(':');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const candidate = crypto.scryptSync(password, Buffer.from(salt, 'hex'), 64);
  const expected = Buffer.from(hash, 'hex');
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

// Empreinte calculée même quand le compte n'existe pas, pour ne pas révéler par le temps de réponse
// si une adresse e-mail est inscrite.
const DUMMY_HASH = hashPassword(crypto.randomBytes(16).toString('hex'));

// ---------- Comptes ----------

export async function createStaff(
  tx: Tx,
  merchantId: string,
  values: { name: string; email: string; password: string; role: Role },
): Promise<Staff | null> {
  const rows = await tx.query<Staff>(
    `insert into staff (merchant_id, name, email, password_hash, role) values ($1, $2, lower($3), $4, $5)
     on conflict (email) do nothing
     returning id, merchant_id, name, email, role, disabled_at, created_at`,
    [merchantId, values.name, values.email, hashPassword(values.password), values.role],
  );
  return rows[0] ?? null;
}

export const listStaff = (tx: Tx) =>
  tx.query<Staff>(
    `select id, merchant_id, name, email, role, disabled_at, created_at from staff
     order by role, disabled_at nulls first, name`,
  );

export async function setStaffDisabled(tx: Tx, staffId: string, disabled: boolean): Promise<boolean> {
  const rows = await tx.query(
    `update staff set disabled_at = case when $2 then now() else null end
     where id = $1 and role = 'vendeur' returning id`,
    [staffId, disabled],
  );
  if (disabled) await tx.query('delete from sessions where staff_id = $1', [staffId]);
  return rows.length > 0;
}

export const emailTaken = (email: string) =>
  withoutTenant(async (tx) => {
    const [row] = await tx.query<{ taken: boolean }>('select auth_email_taken($1) as taken', [email]);
    return Boolean(row?.taken);
  });

/** Vérifie e-mail + mot de passe. Renvoie le compte, ou null. */
export async function checkCredentials(
  email: string,
  password: string,
): Promise<{ staffId: string; merchantId: string; role: Role } | null> {
  const [row] = await withoutTenant((tx) =>
    tx.query<{ staff_id: string; merchant_id: string; password_hash: string; role: Role; disabled: boolean }>(
      'select * from auth_find_staff($1)',
      [email],
    ),
  );
  const valid = verifyPassword(password, row?.password_hash ?? DUMMY_HASH);
  if (!row || !valid || row.disabled) return null;
  return { staffId: row.staff_id, merchantId: row.merchant_id, role: row.role };
}

// ---------- Sessions ----------

export const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

export async function createSession(
  tx: Tx,
  values: {
    staffId: string;
    merchantId: string;
    userAgent: string | undefined;
    days: number;
    pending?: boolean;
    client?: 'web' | 'app';
  },
): Promise<{ token: string; tokenHash: string }> {
  const token = crypto.randomBytes(32).toString('base64url');
  // Session en attente du code à 6 chiffres : 10 minutes seulement.
  const minutes = values.pending ? 10 : values.days * 24 * 60;
  await tx.query(
    `insert into sessions (token_hash, staff_id, merchant_id, csrf_token, user_agent, expires_at, mfa_pending, client)
     values ($1, $2, $3, $4, $5, now() + make_interval(mins => $6), $7, $8)`,
    [
      hashToken(token),
      values.staffId,
      values.merchantId,
      crypto.randomBytes(24).toString('base64url'),
      values.userAgent?.slice(0, 200) ?? null,
      minutes,
      values.pending ?? false,
      values.client ?? 'web',
    ],
  );
  return { token, tokenHash: hashToken(token) };
}

/** Session en attente du code à 6 chiffres (mot de passe déjà vérifié). */
export async function findPendingSession(token: string): Promise<{ staffId: string; merchantId: string; tokenHash: string } | null> {
  const tokenHash = hashToken(token);
  const [row] = await withoutTenant((tx) =>
    tx.query<{ staff_id: string; merchant_id: string }>('select * from auth_find_pending_session($1)', [tokenHash]),
  );
  return row ? { staffId: row.staff_id, merchantId: row.merchant_id, tokenHash } : null;
}

/** Code correct : la session devient complète. */
export async function confirmPendingSession(tx: Tx, tokenHash: string, days: number): Promise<void> {
  await tx.query(
    `update sessions set mfa_pending = false, expires_at = now() + make_interval(days => $2) where token_hash = $1`,
    [tokenHash, days],
  );
}

export interface SessionInfo {
  staffId: string;
  merchantId: string;
  role: Role;
  name: string;
  csrf: string;
  tokenHash: string;
}

export async function findSession(token: string): Promise<SessionInfo | null> {
  const tokenHash = hashToken(token);
  const [row] = await withoutTenant((tx) =>
    tx.query<{ staff_id: string; merchant_id: string; role: Role; name: string; csrf_token: string }>(
      'select * from auth_find_session($1)',
      [tokenHash],
    ),
  );
  if (!row) return null;
  return {
    staffId: row.staff_id,
    merchantId: row.merchant_id,
    role: row.role,
    name: row.name,
    csrf: row.csrf_token,
    tokenHash,
  };
}

export async function deleteSession(tx: Tx, tokenHash: string): Promise<void> {
  await tx.query('delete from sessions where token_hash = $1', [tokenHash]);
}

// ---------- Journal d'audit ----------

export async function audit(
  tx: Tx,
  entry: { merchantId: string; staffId: string | null; action: string; details?: Record<string, unknown>; ip?: string },
): Promise<void> {
  await tx.query(`insert into audit_log (merchant_id, staff_id, action, details, ip) values ($1, $2, $3, $4, $5)`, [
    entry.merchantId,
    entry.staffId,
    entry.action,
    entry.details ? JSON.stringify(entry.details) : null,
    entry.ip ?? null,
  ]);
}

// ---------- Sécurité du compte : double vérification, e-mail, mot de passe ----------

export async function staffSecurity(tx: Tx, staffId: string): Promise<StaffSecurity | undefined> {
  const [row] = await tx.query<StaffSecurity>(
    `select email, email_verified_at is not null as email_verified, totp_secret,
       totp_enabled_at is not null as totp_enabled, totp_last_step::int as totp_last_step
     from staff where id = $1`,
    [staffId],
  );
  return row;
}

/** Enregistre une nouvelle clé (pas encore active tant qu'un premier code n'a pas été validé). */
export async function setTotpSecret(tx: Tx, staffId: string, secret: string): Promise<void> {
  await tx.query('update staff set totp_secret = $2 where id = $1 and totp_enabled_at is null', [staffId, secret]);
}

/**
 * Note le code utilisé (un code ne sert qu'une fois) et active la double vérification si besoin.
 * Renvoie false si ce code (ou un plus récent) a déjà servi.
 */
export async function useTotpStep(tx: Tx, staffId: string, step: number): Promise<boolean> {
  const rows = await tx.query(
    `update staff set totp_last_step = $2, totp_enabled_at = coalesce(totp_enabled_at, now())
     where id = $1 and totp_secret is not null and (totp_last_step is null or totp_last_step < $2)
     returning id`,
    [staffId, step],
  );
  return rows.length > 0;
}

export async function disableTotp(tx: Tx, staffId: string): Promise<void> {
  await tx.query('update staff set totp_secret = null, totp_enabled_at = null, totp_last_step = null where id = $1', [staffId]);
}

/** Nouveau mot de passe : toutes les sessions ouvertes de ce compte sont fermées. */
export async function setPassword(tx: Tx, staffId: string, password: string): Promise<void> {
  await tx.query('update staff set password_hash = $2 where id = $1', [staffId, hashPassword(password)]);
  await tx.query('delete from sessions where staff_id = $1', [staffId]);
}

export async function markEmailVerified(tx: Tx, staffId: string): Promise<void> {
  await tx.query('update staff set email_verified_at = coalesce(email_verified_at, now()) where id = $1', [staffId]);
}

// ---------- Liens envoyés par e-mail ----------

export type AuthTokenKind = 'reinitialisation' | 'verification';

/** Crée un lien à usage unique ; les anciens liens du même type pour ce compte sont annulés. */
export async function createAuthToken(
  tx: Tx,
  values: { merchantId: string; staffId: string; kind: AuthTokenKind; minutes: number },
): Promise<string> {
  const token = crypto.randomBytes(32).toString('base64url');
  await tx.query('delete from auth_tokens where staff_id = $1 and kind = $2', [values.staffId, values.kind]);
  await tx.query(
    `insert into auth_tokens (token_hash, merchant_id, staff_id, kind, expires_at)
     values ($1, $2, $3, $4, now() + make_interval(mins => $5))`,
    [hashToken(token), values.merchantId, values.staffId, values.kind, values.minutes],
  );
  return token;
}

/** Le compte concerné par un lien encore valide, ou null. */
export async function findAuthToken(
  token: string,
  kind: AuthTokenKind,
): Promise<{ staffId: string; merchantId: string; tokenHash: string } | null> {
  if (token.length > 100) return null;
  const tokenHash = hashToken(token);
  const [row] = await withoutTenant((tx) =>
    tx.query<{ staff_id: string; merchant_id: string }>('select * from auth_find_token($1, $2)', [tokenHash, kind]),
  );
  return row ? { staffId: row.staff_id, merchantId: row.merchant_id, tokenHash } : null;
}

/** Utilise le lien (il ne marche qu'une fois). Renvoie false s'il a déjà servi. */
export async function consumeAuthToken(tx: Tx, tokenHash: string): Promise<boolean> {
  const rows = await tx.query('delete from auth_tokens where token_hash = $1 and expires_at > now() returning token_hash', [
    tokenHash,
  ]);
  return rows.length > 0;
}
