// Comptes des commerces (gérants et vendeurs), sessions et journal d'audit.
import crypto from 'node:crypto';
import { withoutTenant, type Tx } from '../db/index.js';
import type { Role, Staff } from './types.js';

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
  values: { staffId: string; merchantId: string; userAgent: string | undefined; days: number },
): Promise<{ token: string }> {
  const token = crypto.randomBytes(32).toString('base64url');
  await tx.query(
    `insert into sessions (token_hash, staff_id, merchant_id, csrf_token, user_agent, expires_at)
     values ($1, $2, $3, $4, $5, now() + make_interval(days => $6))`,
    [
      hashToken(token),
      values.staffId,
      values.merchantId,
      crypto.randomBytes(24).toString('base64url'),
      values.userAgent?.slice(0, 200) ?? null,
      values.days,
    ],
  );
  return { token };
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
