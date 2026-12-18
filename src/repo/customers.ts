// Clients (porteurs de cartes). Toujours appelé dans une transaction enfermée dans un commerce.
import crypto from 'node:crypto';
import type { Tx } from '../db/index.js';
import type { Customer, HistoryEntry, PointsKind } from './types.js';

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
  for (let attempt = 0; attempt < 10; attempt++) {
    const rows = await tx.query<Customer>(
      `insert into customers (merchant_id, token, code, auth_token, first_name, phone, email, marketing_optin)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       on conflict do nothing
       returning *`,
      [merchantId, randomToken(18), randomCode(), randomToken(24), values.firstName, values.phone, values.email, values.marketingOptin],
    );
    if (rows[0]) return rows[0];
  }
  throw new Error('Impossible de générer un code client unique');
}

export async function getCustomer(tx: Tx, id: string): Promise<Customer | undefined> {
  return (await tx.query<Customer>('select * from customers where id = $1', [id]))[0];
}

export async function getCustomerByCode(tx: Tx, code: string): Promise<Customer | undefined> {
  return (await tx.query<Customer>('select * from customers where code = $1', [code.toUpperCase()]))[0];
}

export async function getCustomerByToken(tx: Tx, token: string): Promise<Customer | undefined> {
  return (await tx.query<Customer>('select * from customers where token = $1', [token]))[0];
}

export async function findCustomerByContact(
  tx: Tx,
  contact: { phone: string | null; email: string | null },
): Promise<Customer | undefined> {
  return (
    await tx.query<Customer>(
      `select * from customers where ($1::text is not null and phone = $1) or ($2::text is not null and email = $2) limit 1`,
      [contact.phone, contact.email],
    )
  )[0];
}

export async function listCustomers(tx: Tx, query: string): Promise<Customer[]> {
  const q = query.trim();
  if (!q) return tx.query<Customer>('select * from customers order by updated_at desc limit 50');
  const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  const digits = q.replace(/\D/g, '');
  return tx.query<Customer>(
    `select * from customers
     where first_name ilike $1 or email ilike $1 or code = $2
        or ($3 <> '' and regexp_replace(coalesce(phone, ''), '\\D', '', 'g') like '%' || $3 || '%')
     order by updated_at desc limit 50`,
    [like, q.toUpperCase(), digits],
  );
}

export const allCustomers = (tx: Tx) => tx.query<Customer>('select * from customers');

/** Marque toutes les cartes du commerce comme modifiées (après un changement de couleur, logo…). */
export async function touchAllCustomers(tx: Tx): Promise<void> {
  await tx.query('update customers set updated_at = now_ms()');
}

/** Ajoute (ou retire si delta < 0) des points, et l'inscrit dans l'historique. */
export async function addPoints(
  tx: Tx,
  input: { merchantId: string; staffId: string | null; customerId: string; delta: number; kind: PointsKind; note: string | null },
): Promise<Customer> {
  const [customer] = await tx.query<Customer>(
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
