// Super-admin (le fondateur). Tout passe par des fonctions de la base qui exigent une session
// admin valide et vérifiée par code : même avec un bug ici, la base refuserait l'accès.
import crypto from 'node:crypto';
import { withoutTenant } from '../db/index.js';
import type { Tx } from '../db/index.js';
import { hashPassword, hashToken } from './staff.js';

export interface AdminSession {
  adminId: string;
  email: string;
  csrf: string;
  pending: boolean;
  totpSecret: string | null;
  totpEnabled: boolean;
  totpLastStep: number | null;
  tokenHash: string;
}

export interface AdminMerchant {
  id: string;
  name: string;
  slug: string;
  status: 'essai' | 'actif' | 'suspendu';
  created_at: Date;
  owner_name: string | null;
  owner_email: string | null;
  customers: number;
  staff: number;
  points_30d: number;
  last_activity: Date | null;
  plan: 'starter' | 'pro' | null;
  billing_status: 'aucun' | 'actif' | 'impaye' | 'annule';
  paid_until: Date | null;
}

export interface AdminStats {
  merchants: number;
  trial: number;
  active: number;
  suspended: number;
  customers: number;
  points_7d: number;
}

export interface AdminAuditEntry {
  created_at: Date;
  merchant_name: string | null;
  action: string;
  details: Record<string, unknown> | null;
  ip: string | null;
}

const call = <T>(sql: string, params: unknown[]) => withoutTenant((tx) => tx.query<T>(sql, params));

export async function findAdminAccount(email: string): Promise<{ admin_id: string; password_hash: string } | undefined> {
  return (await call<{ admin_id: string; password_hash: string }>('select * from admin_find_account($1)', [email]))[0];
}

/** Mot de passe correct : ouvre une session en attente du code (10 minutes). */
export async function startAdminSession(adminId: string): Promise<string> {
  const token = crypto.randomBytes(32).toString('base64url');
  await call('select admin_start_session($1, $2, $3)', [adminId, hashToken(token), crypto.randomBytes(24).toString('base64url')]);
  return token;
}

export async function findAdminSession(token: string): Promise<AdminSession | null> {
  if (token.length > 100) return null;
  const tokenHash = hashToken(token);
  const [row] = await call<{
    admin_id: string;
    email: string;
    csrf_token: string;
    mfa_pending: boolean;
    totp_secret: string | null;
    totp_enabled: boolean;
    totp_last_step: string | null;
  }>('select * from admin_find_session($1)', [tokenHash]);
  if (!row) return null;
  return {
    adminId: row.admin_id,
    email: row.email,
    csrf: row.csrf_token,
    pending: row.mfa_pending,
    totpSecret: row.totp_secret,
    totpEnabled: row.totp_enabled,
    totpLastStep: row.totp_last_step === null ? null : Number(row.totp_last_step),
    tokenHash,
  };
}

export const setAdminTotpSecret = (tokenHash: string, secret: string) =>
  call('select admin_set_totp_secret($1, $2)', [tokenHash, secret]);

export async function confirmAdminSession(tokenHash: string, step: number): Promise<boolean> {
  const [row] = await call<{ ok: boolean }>('select admin_confirm_session($1, $2) as ok', [tokenHash, step]);
  return row?.ok === true;
}

export const endAdminSession = (tokenHash: string) => call('select admin_end_session($1)', [tokenHash]);

export const adminMerchants = (tokenHash: string) => call<AdminMerchant>('select * from admin_merchants($1)', [tokenHash]);

export async function adminStats(tokenHash: string): Promise<AdminStats> {
  const [row] = await call<AdminStats>('select * from admin_stats($1)', [tokenHash]);
  return row ?? { merchants: 0, trial: 0, active: 0, suspended: 0, customers: 0, points_7d: 0 };
}

export async function adminSetStatus(tokenHash: string, merchantId: string, status: string, ip: string | undefined) {
  const [row] = await call<{ ok: boolean }>('select admin_set_status($1, $2, $3, $4) as ok', [
    tokenHash,
    merchantId,
    status,
    ip ?? null,
  ]);
  return row?.ok === true;
}

export async function adminResetTotp(tokenHash: string, merchantId: string, ip: string | undefined): Promise<number> {
  const [row] = await call<{ n: number }>('select admin_reset_totp($1, $2, $3) as n', [tokenHash, merchantId, ip ?? null]);
  return row?.n ?? 0;
}

export const adminAudit = (tokenHash: string, limit = 100) =>
  call<AdminAuditEntry>('select * from admin_audit($1, $2)', [tokenHash, limit]);

/**
 * Crée un compte super-admin, ou lui donne un nouveau mot de passe et retire sa double vérification
 * (il la refera à la connexion). Exige une transaction PROPRIÉTAIRE (withOwner) : npm run admin uniquement.
 */
export async function upsertAdmin(ownerTx: Tx, email: string, password: string): Promise<'cree' | 'reinitialise'> {
  const [row] = await ownerTx.query<{ created: boolean }>(
    `insert into platform_admins (email, password_hash) values (lower($1), $2)
     on conflict (email) do update set password_hash = excluded.password_hash,
       totp_secret = null, totp_enabled_at = null, totp_last_step = null
     returning (xmax = 0) as created`,
    [email, hashPassword(password)],
  );
  await ownerTx.query(
    'delete from admin_sessions where admin_id in (select id from platform_admins where email = lower($1))',
    [email],
  );
  return row?.created ? 'cree' : 'reinitialise';
}
