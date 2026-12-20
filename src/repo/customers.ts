// Clients (porteurs de cartes). Toujours appelé dans une transaction enfermée dans un commerce.
import crypto from 'node:crypto';
import type { Tx } from '../db/index.js';
import { blindIndex, open, seal } from '../lib/vault.js';
import type { Customer, HistoryEntry, PointsKind } from './types.js';

/** Ligne telle que la base la renvoie : téléphone et e-mail chiffrés. */
type CustomerRow = Customer & {
  phone_enc: string | null;
  email_enc: string | null;
  phone_idx: string | null;
  email_idx: string | null;
};

/** Déchiffre les coordonnées (et accepte encore une ancienne valeur en clair, avant sa migration). */
function toCustomer(row: CustomerRow): Customer {
  const { phone_enc, email_enc, phone_idx: _p, email_idx: _e, ...customer } = row;
  return {
    ...customer,
    phone: readSealed(row, 'phone', phone_enc) ?? row.phone,
    email: readSealed(row, 'email', email_enc) ?? row.email,
  };
}

/** Une valeur indéchiffrable (mauvaise clé DATA_KEY) ne bloque pas la page : elle est signalée et masquée. */
function readSealed(row: CustomerRow, field: 'phone' | 'email', sealed: string | null): string | null {
  try {
    return open(row.merchant_id, field, sealed);
  } catch {
    console.error(`[Chiffrement] ${field} illisible pour un client : la clé DATA_KEY a-t-elle changé ?`);
    return null;
  }
}

async function customers(tx: Tx, sql: string, params: unknown[] = []): Promise<Customer[]> {
  return (await tx.query<CustomerRow>(sql, params)).map(toCustomer);
}

/** Identifiant du commerce de la transaction (il sert à calculer les empreintes de recherche). */
async function currentMerchantId(tx: Tx): Promise<string> {
  const [row] = await tx.query<{ id: string | null }>('select app_merchant_id()::text as id');
  if (!row?.id) throw new Error('Aucun commerce indiqué');
  return row.id;
}

/** Valeurs chiffrées et empreintes à enregistrer pour un téléphone et un e-mail. */
function sealedContact(merchantId: string, phone: string | null, email: string | null) {
  return {
    phone_enc: seal(merchantId, 'phone', phone),
    email_enc: seal(merchantId, 'email', email),
    phone_idx: blindIndex(merchantId, 'phone', phone),
    email_idx: blindIndex(merchantId, 'email', email),
  };
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sans 0/O ni 1/I

function randomCode(length = 6): string {
  return Array.from(crypto.randomBytes(length), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

const randomToken = (bytes: number) => crypto.randomBytes(bytes).toString('base64url');

export class InsufficientPointsError extends Error {
  constructor() {
    super('Solde insuffisant');
  }
}

export async function createCustomer(
  tx: Tx,
  merchantId: string,
  values: { firstName: string; phone: string | null; email: string | null; marketingOptin: boolean },
): Promise<Customer> {
  const c = sealedContact(merchantId, values.phone, values.email);
  for (let attempt = 0; attempt < 10; attempt++) {
    const rows = await customers(
      tx,
      `insert into customers (merchant_id, token, code, auth_token, first_name, marketing_optin,
         phone_enc, email_enc, phone_idx, email_idx)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       on conflict do nothing
       returning *`,
      [merchantId, randomToken(18), randomCode(), randomToken(24), values.firstName, values.marketingOptin,
        c.phone_enc, c.email_enc, c.phone_idx, c.email_idx],
    );
    if (rows[0]) return rows[0];
  }
  throw new Error('Impossible de générer un code client unique');
}

export async function getCustomer(tx: Tx, id: string): Promise<Customer | undefined> {
  return (await customers(tx, 'select * from customers where id = $1', [id]))[0];
}

export async function getCustomerByCode(tx: Tx, code: string): Promise<Customer | undefined> {
  return (await customers(tx, 'select * from customers where code = $1', [code.toUpperCase()]))[0];
}

export async function getCustomerByToken(tx: Tx, token: string): Promise<Customer | undefined> {
  return (await customers(tx, 'select * from customers where token = $1', [token]))[0];
}

export async function findCustomerByContact(
  tx: Tx,
  contact: { phone: string | null; email: string | null },
): Promise<Customer | undefined> {
  const merchantId = await currentMerchantId(tx);
  const phoneIdx = blindIndex(merchantId, 'phone', contact.phone);
  const emailIdx = blindIndex(merchantId, 'email', contact.email);
  if (!phoneIdx && !emailIdx) return undefined;
  return (
    await customers(
      tx,
      `select * from customers where ($1::text is not null and phone_idx = $1) or ($2::text is not null and email_idx = $2) limit 1`,
      [phoneIdx, emailIdx],
    )
  )[0];
}

/**
 * Recherche : prénom (même partiel), code client, ou téléphone / e-mail EXACTS
 * (ils sont chiffrés : la base ne peut comparer que leur empreinte).
 */
export async function listCustomers(tx: Tx, query: string): Promise<Customer[]> {
  const q = query.trim();
  if (!q) return customers(tx, 'select * from customers order by updated_at desc limit 50');
  const merchantId = await currentMerchantId(tx);
  const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  const phoneIdx = q.replace(/\D/g, '').length >= 6 ? blindIndex(merchantId, 'phone', q) : null;
  const emailIdx = q.includes('@') ? blindIndex(merchantId, 'email', q) : null;
  return customers(
    tx,
    `select * from customers
     where first_name ilike $1 or code = $2
        or ($3::text is not null and phone_idx = $3) or ($4::text is not null and email_idx = $4)
     order by updated_at desc limit 50`,
    [like, q.toUpperCase(), phoneIdx, emailIdx],
  );
}

/** Chiffre les coordonnées encore en clair (données d'avant la phase 2). Renvoie le nombre de clients traités. */
export async function encryptPlainContacts(tx: Tx, merchantId: string): Promise<number> {
  const rows = await tx.query<{ id: string; phone: string | null; email: string | null }>(
    'select id, phone, email from customers where phone is not null or email is not null',
  );
  for (const row of rows) {
    const c = sealedContact(merchantId, row.phone, row.email);
    await tx.query(
      `update customers set phone_enc = $1, email_enc = $2, phone_idx = $3, email_idx = $4, phone = null, email = null
       where id = $5`,
      [c.phone_enc, c.email_enc, c.phone_idx, c.email_idx, row.id],
    );
  }
  return rows.length;
}

/** Supprime une carte et tout son historique (droit à l'effacement). Renvoie la carte supprimée. */
export async function deleteCustomer(tx: Tx, id: string): Promise<Customer | undefined> {
  return (await customers(tx, 'delete from customers where id = $1 returning *', [id]))[0];
}

/** Le client accepte (ou refuse) de recevoir les offres du commerce. Refuser retire l'offre en cours. */
export async function setMarketingOptin(tx: Tx, id: string, optin: boolean): Promise<void> {
  await tx.query(
    `update customers set marketing_optin = $1,
       campaign_id = case when $1 then campaign_id else null end, updated_at = now_ms()
     where id = $2`,
    [optin, id],
  );
}

/** Tous les clients avec leur dernier passage (export du gérant). */
export async function exportCustomers(tx: Tx): Promise<(Customer & { last_visit: Date | null; visits: number })[]> {
  const rows = await tx.query<CustomerRow & { last_visit: Date | null; visits: number }>(
    `select c.*, v.last_visit, coalesce(v.visits, 0)::int as visits
     from customers c
     left join (select customer_id, max(created_at) as last_visit, count(*) filter (where kind in ('ajout', 'caisse')) as visits
                from transactions group by customer_id) v on v.customer_id = c.id
     order by c.created_at`,
  );
  return rows.map((row) => ({ ...toCustomer(row), last_visit: row.last_visit, visits: row.visits }));
}

export const allCustomers = (tx: Tx) => customers(tx, 'select * from customers');

/** Marque toutes les cartes du commerce comme modifiées (après un changement de couleur, logo…). */
export async function touchAllCustomers(tx: Tx): Promise<void> {
  await tx.query('update customers set updated_at = now_ms()');
}

/** Ajoute (ou retire si delta < 0) des points, et l'inscrit dans l'historique. */
export async function addPoints(
  tx: Tx,
  input: { merchantId: string; staffId: string | null; customerId: string; delta: number; kind: PointsKind; note: string | null },
): Promise<Customer> {
  const [customer] = await customers(
    tx,
    `update customers set points = points + $1, updated_at = now_ms()
     where id = $2 and points + $1 >= 0
     returning *`,
    [input.delta, input.customerId],
  );
  if (!customer) throw new InsufficientPointsError();
  await tx.query(
    `insert into transactions (merchant_id, customer_id, staff_id, delta, kind, note) values ($1, $2, $3, $4, $5, $6)`,
    [input.merchantId, input.customerId, input.staffId, input.delta, input.kind, input.note],
  );
  return customer;
}

export function customerHistory(tx: Tx, customerId: string, limit = 15): Promise<HistoryEntry[]> {
  return tx.query<HistoryEntry>(
    `select t.id::text as id, t.delta, t.kind, t.note, t.created_at, s.name as staff_name
     from transactions t left join staff s on s.id = t.staff_id
     where t.customer_id = $1 order by t.id desc limit $2`,
    [customerId, limit],
  );
}

/** Condition « client inactif » : aucun passage depuis N jours (et inscrit depuis plus longtemps). */
const INACTIVE = `c.created_at < now() - make_interval(days => $2::int)
  and not exists (select 1 from transactions t where t.customer_id = c.id
                  and t.created_at >= now() - make_interval(days => $2::int))`;

/**
 * Attache une offre aux clients qui ont accepté de recevoir les offres
 * (tous, ou seulement les inactifs depuis N jours). Renvoie les clients concernés.
 */
export function assignCampaign(tx: Tx, campaignId: string, inactiveDays: number | null): Promise<Customer[]> {
  return customers(
    tx,
    `update customers c set campaign_id = $1, updated_at = now_ms()
     where c.marketing_optin and ($2::int is null or (${INACTIVE}))
     returning c.*`,
    [campaignId, inactiveDays],
  );
}

/** Retire une offre des cartes (offre arrêtée par le gérant). Renvoie les clients concernés. */
export function clearCampaign(tx: Tx, campaignId: string): Promise<Customer[]> {
  return customers(
    tx,
    'update customers set campaign_id = null, updated_at = now_ms() where campaign_id = $1 returning *',
    [campaignId],
  );
}

/** Nombre de clients que toucherait une offre : tous ceux qui l'acceptent, et les inactifs à 30, 60 et 90 jours. */
export async function audienceCounts(tx: Tx): Promise<{ optin: number; total: number; inactive: Record<number, number> }> {
  const [row] = await tx.query<{ optin: number; total: number; i30: number; i60: number; i90: number }>(
    `with last as (
       select c.id, c.marketing_optin, greatest(c.created_at, max(t.created_at)) as last_seen, c.created_at
       from customers c left join transactions t on t.customer_id = c.id
       group by c.id
     )
     select count(*)::int as total,
       count(*) filter (where marketing_optin)::int as optin,
       count(*) filter (where marketing_optin and last_seen < now() - interval '30 days')::int as i30,
       count(*) filter (where marketing_optin and last_seen < now() - interval '60 days')::int as i60,
       count(*) filter (where marketing_optin and last_seen < now() - interval '90 days')::int as i90
     from last`,
  );
  return {
    total: row?.total ?? 0,
    optin: row?.optin ?? 0,
    inactive: { 30: row?.i30 ?? 0, 60: row?.i60 ?? 0, 90: row?.i90 ?? 0 },
  };
}
