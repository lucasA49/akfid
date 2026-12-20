// Connexion aux caisses (SumUp, Zettle, Square) : les points s'ajoutent selon le montant réellement payé.
//
// Comment ça marche, au comptoir :
//   1. Le vendeur scanne la carte du client et touche « Points du ticket de caisse ».
//   2. Le client paie sur la caisse (SumUp, Zettle ou Square), comme d'habitude.
//   3. La caisse prévient AKFID du paiement (montant seulement) : AKFID l'associe au client scanné
//      et ajoute les points selon la règle du gérant. La carte du client se met à jour.
// L'ordre peut être inversé : un paiement arrivé moins de 3 minutes avant le scan est associé aussi.
//
// Ces caisses ne savent pas QUI paie : le scan de la carte reste indispensable. Avantage anti-fraude :
// ces points correspondent toujours à un vrai paiement.
import crypto from 'node:crypto';
import { config } from '../config.js';
import { withTenant, withoutTenant, type Tx } from '../db/index.js';
import { activeOffer } from '../repo/campaigns.js';
import { addPoints } from '../repo/customers.js';
import { getMerchant } from '../repo/merchants.js';
import { audit } from '../repo/staff.js';
import type { Customer, Merchant, PosProvider } from '../repo/types.js';
import { open, seal } from '../lib/vault.js';
import { propagate } from './points.js';

export const POS_PROVIDERS: Record<PosProvider, { label: string }> = {
  sumup: { label: 'SumUp' },
  zettle: { label: 'Zettle by PayPal' },
  square: { label: 'Square' },
};

/** Un client scanné attend son paiement 10 minutes au plus. */
export const MATCH_MINUTES = 10;
/**
 * Un paiement arrivé AVANT le scan n'est associé que s'il date de moins de 3 minutes : au-delà,
 * c'était probablement un client sans carte de fidélité.
 */
export const PAST_PAYMENT_MINUTES = 3;

export const providerEnabled = (provider: PosProvider) => config.pos[provider].enabled;

export interface PosConnection {
  id: string;
  provider: PosProvider;
  account_id: string;
  status: 'actif' | 'erreur';
  last_payment_at: Date | null;
  created_at: Date;
}

export const listConnections = (tx: Tx) =>
  tx.query<PosConnection>(
    'select id, provider, account_id, status, last_payment_at, created_at from pos_connections order by created_at',
  );

/** Points pour un paiement, selon la règle du gérant. */
export function pointsFor(merchant: Merchant, amountCents: number): number {
  if (amountCents <= 0) return 0;
  if (merchant.pos_mode === 'passage') return merchant.pos_points_per_visit;
  return Math.min(1000, Math.floor(amountCents / (merchant.pos_euros_per_point * 100)));
}

const euros = (cents: number) => (cents / 100).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });

interface Match {
  merchant: Merchant;
  customer: Customer;
  points: number;
  amountCents: number;
}

/** Associe un paiement et un passage, et ajoute les points (dans la transaction ouverte). */
async function settle(
  tx: Tx,
  payment: { provider: string; payment_id: string; amount_cents: number },
  visit: { id: string; customer_id: string; staff_id: string | null },
): Promise<Match | null> {
  const merchant = await getMerchant(tx);
  const points = pointsFor(merchant, payment.amount_cents);
  await tx.query('update pos_visits set matched_at = now() where id = $1', [visit.id]);
  await tx.query(
    `update pos_payments set customer_id = $1, points = $2, matched_at = now() where provider = $3 and payment_id = $4`,
    [visit.customer_id, points, payment.provider, payment.payment_id],
  );
  if (points <= 0) return null;
  const label = POS_PROVIDERS[payment.provider as PosProvider]?.label ?? payment.provider;
  const customer = await addPoints(tx, {
    merchantId: merchant.id,
    staffId: visit.staff_id,
    customerId: visit.customer_id,
    delta: points,
    kind: 'caisse',
    note: `${label} · ${euros(payment.amount_cents)}`,
  });
  return { merchant, customer, points, amountCents: payment.amount_cents };
}

async function notifyCard(merchantId: string, match: Match | null): Promise<void> {
  if (!match) return;
  const offer = await withTenant(merchantId, (tx) => activeOffer(tx, match.customer.campaign_id));
  propagate(match.merchant, match.customer, offer);
}

/**
 * Un paiement est arrivé de la caisse. On l'enregistre (une seule fois), puis on l'associe
 * au client scanné le plus ancien qui attend encore son ticket.
 */
export async function recordPayment(
  merchantId: string,
  provider: PosProvider,
  payment: { id: string; amountCents: number; currency: string; paidAt: Date },
): Promise<Match | null | 'doublon' | 'ignore'> {
  if (payment.currency.toUpperCase() !== 'EUR' || !Number.isInteger(payment.amountCents) || payment.amountCents <= 0) {
    return 'ignore';
  }
  const result = await withTenant(merchantId, async (tx) => {
    const inserted = await tx.query(
      `insert into pos_payments (merchant_id, provider, payment_id, amount_cents, currency, paid_at)
       values ($1, $2, $3, $4, $5, $6) on conflict do nothing returning payment_id`,
      [merchantId, provider, payment.id.slice(0, 120), payment.amountCents, payment.currency.toUpperCase(), payment.paidAt],
    );
    if (inserted.length === 0) return 'doublon' as const;
    await tx.query('update pos_connections set last_payment_at = now(), status = $2 where provider = $1', [provider, 'actif']);
    const [visit] = await tx.query<{ id: string; customer_id: string; staff_id: string | null }>(
      `select id, customer_id, staff_id from pos_visits
       where matched_at is null and created_at >= now() - make_interval(mins => $1)
       order by created_at limit 1 for update skip locked`,
      [MATCH_MINUTES],
    );
    if (!visit) return null;
    return settle(tx, { provider, payment_id: payment.id.slice(0, 120), amount_cents: payment.amountCents }, visit);
  });
  if (result !== 'doublon') await notifyCard(merchantId, result);
  return result;
}

/**
 * Le vendeur a scanné le client et attend le ticket. Si un paiement vient d'arriver sans client
 * (moins de 3 minutes), on l'associe tout de suite ; sinon le client attend le prochain paiement (10 minutes).
 */
export async function waitForTicket(
  merchantId: string,
  staffId: string,
  customerId: string,
): Promise<{ matched: true; points: number; amountCents: number } | { matched: false }> {
  const match = await withTenant(merchantId, async (tx) => {
    // Un seul passage en attente par client.
    await tx.query('delete from pos_visits where customer_id = $1 and matched_at is null', [customerId]);
    const [visit] = await tx.query<{ id: string; customer_id: string; staff_id: string | null }>(
      'insert into pos_visits (merchant_id, customer_id, staff_id) values ($1, $2, $3) returning id, customer_id, staff_id',
      [merchantId, customerId, staffId],
    );
    const [payment] = await tx.query<{ provider: string; payment_id: string; amount_cents: number }>(
      `select provider, payment_id, amount_cents from pos_payments
       where matched_at is null and created_at >= now() - make_interval(mins => $1)
       order by created_at desc limit 1 for update skip locked`,
      [PAST_PAYMENT_MINUTES],
    );
    if (!payment || !visit) return undefined;
    return { match: await settle(tx, payment, visit), amountCents: payment.amount_cents };
  });
  if (!match) return { matched: false };
  await notifyCard(merchantId, match.match);
  return { matched: true, points: match.match?.points ?? 0, amountCents: match.amountCents };
}

/** Le commerce a-t-il une caisse reliée ? */
export async function hasConnection(tx: Tx): Promise<boolean> {
  const rows = await tx.query("select 1 from pos_connections where status = 'actif' limit 1");
  return rows.length > 0;
}

// ---------- Connexion d'un compte de caisse (OAuth) ----------

const redirectUri = (provider: PosProvider) => `${config.baseUrl}/espace/caisse/retour/${provider}`;

/** Jeton « state » lié à la session : empêche un site tiers de relier SA caisse à votre commerce. */
export function oauthState(sessionSecret: string, provider: PosProvider, now = Date.now()): string {
  const ts = Math.floor(now / 1000).toString(36);
  const mac = crypto.createHmac('sha256', sessionSecret).update(`${provider}.${ts}`).digest('base64url').slice(0, 32);
  return `${ts}.${mac}`;
}

export function checkOauthState(sessionSecret: string, provider: PosProvider, state: string, now = Date.now()): boolean {
  const [ts, mac] = state.split('.');
  if (!ts || !mac) return false;
  const age = now / 1000 - Number.parseInt(ts, 36);
  if (!(age >= 0 && age < 15 * 60)) return false;
  const expected = oauthState(sessionSecret, provider, Number.parseInt(ts, 36) * 1000);
  return expected.length === state.length && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(state));
}

/** Adresse de la page du fournisseur où le gérant autorise AKFID à lire ses paiements. */
export function authorizeUrl(provider: PosProvider, state: string): string {
  if (provider === 'square') {
    const q = new URLSearchParams({
      client_id: config.pos.square.appId,
      scope: 'PAYMENTS_READ MERCHANT_PROFILE_READ',
      session: 'false',
      state,
    });
    return `${config.pos.square.host}/oauth2/authorize?${q}`;
  }
  if (provider === 'zettle') {
    const q = new URLSearchParams({
      response_type: 'code',
      client_id: config.pos.zettle.clientId,
      scope: 'READ:PURCHASE READ:USERINFO',
      redirect_uri: redirectUri('zettle'),
      state,
    });
    return `https://oauth.zettle.com/authorize?${q}`;
  }
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: config.pos.sumup.clientId,
    scope: 'transactions.history user.profile_readonly',
    redirect_uri: redirectUri('sumup'),
    state,
  });
  return `https://api.sumup.com/authorize?${q}`;
}

export class PosError extends Error {}

async function call<T>(url: string, init: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
  const text = await response.text();
  if (!response.ok) throw new PosError(`${new URL(url).host} a répondu ${response.status}`);
  return (text ? JSON.parse(text) : {}) as T;
}

const form = (values: Record<string, string>) => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(values),
});

interface Tokens {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  expires_at?: string;
}

const expiry = (t: Tokens) =>
  t.expires_at ? new Date(t.expires_at) : t.expires_in ? new Date(Date.now() + t.expires_in * 1000) : null;

/** UUID version 1 (exigé par Zettle pour nommer un abonnement aux messages). */
function uuidV1(): string {
  const time = BigInt(Date.now()) * 10_000n + 0x01b21dd213814000n;
  const low = (time & 0xffffffffn).toString(16).padStart(8, '0');
  const mid = ((time >> 32n) & 0xffffn).toString(16).padStart(4, '0');
  const high = (((time >> 48n) & 0x0fffn) | 0x1000n).toString(16).padStart(4, '0');
  const rand = crypto.randomBytes(8);
  rand[0] = (rand[0]! & 0x3f) | 0x80;
  rand[2] = rand[2]! | 0x01; // « nœud » aléatoire (multicast), comme le prévoit la norme
  const hex = rand.toString('hex');
  return `${low}-${mid}-${high}-${hex.slice(0, 4)}-${hex.slice(4, 16)}`;
}

/** Le compte de caisse est déjà relié à un autre commerce. */
export class AlreadyLinkedError extends Error {}

/**
 * Retour de la page du fournisseur : échange le code contre des jetons, retrouve le compte,
 * prépare la réception des paiements, et enregistre la connexion (jetons chiffrés).
 */
export async function connect(input: {
  merchantId: string;
  staffId: string;
  provider: PosProvider;
  code: string;
  contactEmail: string;
  ip?: string;
}): Promise<void> {
  const { provider, code, merchantId } = input;
  let tokens: Tokens;
  let accountId: string;
  let signingKey: string | null = null;
  let subscriptionId: string | null = null;

  if (provider === 'square') {
    const s = config.pos.square;
    const data = await call<Tokens & { merchant_id: string }>(`${s.host}/oauth2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Square-Version': '2026-12-16' },
      body: JSON.stringify({ client_id: s.appId, client_secret: s.appSecret, code, grant_type: 'authorization_code' }),
    });
    tokens = data;
    accountId = data.merchant_id;
  } else if (provider === 'zettle') {
    const z = config.pos.zettle;
    tokens = await call<Tokens>(
      'https://oauth.zettle.com/token',
      form({ grant_type: 'authorization_code', code, redirect_uri: redirectUri('zettle'), client_id: z.clientId, client_secret: z.clientSecret }),
    );
    const auth = { Authorization: `Bearer ${tokens.access_token}` };
    const me = await call<{ organizationUuid: string }>('https://oauth.zettle.com/users/self', { headers: auth });
    accountId = me.organizationUuid;
    subscriptionId = uuidV1();
    const sub = await call<{ signingKey: string }>('https://pusher.izettle.com/organizations/self/subscriptions', {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        uuid: subscriptionId,
        transportName: 'WEBHOOK',
        eventNames: ['PurchaseCreated'],
        destination: `${config.baseUrl}/caisse/webhook/zettle`,
        contactEmail: input.contactEmail,
      }),
    });
    signingKey = sub.signingKey;
  } else {
    const u = config.pos.sumup;
    tokens = await call<Tokens>(
      'https://api.sumup.com/token',
      form({ grant_type: 'authorization_code', code, redirect_uri: redirectUri('sumup'), client_id: u.clientId, client_secret: u.clientSecret }),
    );
    accountId = await sumupMerchantCode(tokens.access_token);
  }
  if (!accountId) throw new PosError('Compte de caisse introuvable');

  // Le compte est-il déjà relié à un AUTRE commerce ? (la fonction ne renvoie que l'identifiant)
  const [owner] = await withoutTenant((tx) =>
    tx.query<{ merchant_id: string | null }>('select pos_find_connection($1, $2) as merchant_id', [provider, accountId]),
  );
  if (owner?.merchant_id && owner.merchant_id !== merchantId) throw new AlreadyLinkedError();

  await withTenant(merchantId, async (tx) => {
    await tx.query('delete from pos_connections where provider = $1', [provider]);
    await tx.query(
      `insert into pos_connections (merchant_id, provider, account_id, access_token, refresh_token, expires_at,
         signing_key, subscription_id, sync_cursor)
       values ($1, $2, $3, $4, $5, $6, $7, $8, now())`,
      [
        merchantId,
        provider,
        accountId,
        seal(merchantId, `pos:${provider}:access`, tokens.access_token),
        seal(merchantId, `pos:${provider}:refresh`, tokens.refresh_token ?? null),
        expiry(tokens),
        seal(merchantId, `pos:${provider}:signing`, signingKey),
        subscriptionId,
      ],
    );
    await audit(tx, { merchantId, staffId: input.staffId, action: 'caisse.connexion', details: { caisse: provider }, ip: input.ip });
  });
}

async function sumupMerchantCode(accessToken: string): Promise<string> {
  const auth = { headers: { Authorization: `Bearer ${accessToken}` } };
  const me = await call<{ merchant_profile?: { merchant_code?: string } }>('https://api.sumup.com/v0.1/me', auth).catch(
    () => ({}) as { merchant_profile?: { merchant_code?: string } },
  );
  if (me.merchant_profile?.merchant_code) return me.merchant_profile.merchant_code;
  const memberships = await call<{ items?: { type?: string; resource_id?: string }[] }>(
    'https://api.sumup.com/v0.1/memberships',
    auth,
  );
  return memberships.items?.find((m) => m.type === 'merchant')?.resource_id ?? '';
}

interface ConnectionSecrets {
  account_id: string;
  access_token: string;
  refresh_token: string | null;
  expires_at: Date | null;
  signing_key: string | null;
  subscription_id: string | null;
  sync_cursor: Date | null;
}

async function secrets(tx: Tx, merchantId: string, provider: PosProvider): Promise<ConnectionSecrets | null> {
  const [row] = await tx.query<ConnectionSecrets>(
    `select account_id, access_token, refresh_token, expires_at, signing_key, subscription_id, sync_cursor
     from pos_connections where provider = $1`,
    [provider],
  );
  if (!row) return null;
  return {
    ...row,
    access_token: open(merchantId, `pos:${provider}:access`, row.access_token) ?? '',
    refresh_token: open(merchantId, `pos:${provider}:refresh`, row.refresh_token),
    signing_key: open(merchantId, `pos:${provider}:signing`, row.signing_key),
  };
}

/** Jeton d'accès encore valable (renouvelé si besoin). Zettle et SumUp donnent des jetons courts. */
async function freshToken(merchantId: string, provider: 'zettle' | 'sumup'): Promise<string | null> {
  const current = await withTenant(merchantId, (tx) => secrets(tx, merchantId, provider));
  if (!current) return null;
  if (current.expires_at && new Date(current.expires_at).getTime() > Date.now() + 60_000) return current.access_token;
  if (!current.refresh_token) return null;
  const app = config.pos[provider];
  const url = provider === 'zettle' ? 'https://oauth.zettle.com/token' : 'https://api.sumup.com/token';
  const tokens = await call<Tokens>(
    url,
    form({ grant_type: 'refresh_token', refresh_token: current.refresh_token, client_id: app.clientId, client_secret: app.clientSecret }),
  );
  await withTenant(merchantId, (tx) =>
    tx.query('update pos_connections set access_token = $2, refresh_token = $3, expires_at = $4 where provider = $1', [
      provider,
      seal(merchantId, `pos:${provider}:access`, tokens.access_token),
      // Le fournisseur peut donner un nouveau jeton de renouvellement : on garde toujours le plus récent.
      seal(merchantId, `pos:${provider}:refresh`, tokens.refresh_token ?? current.refresh_token),
      expiry(tokens),
    ]),
  );
  return tokens.access_token;
}

/** Délie une caisse. Prévient le fournisseur si possible (sans bloquer si ça échoue). */
export async function disconnect(merchantId: string, staffId: string, provider: PosProvider, ip?: string): Promise<void> {
  const current = await withTenant(merchantId, (tx) => secrets(tx, merchantId, provider));
  if (current) {
    try {
      if (provider === 'zettle') {
        const token = await freshToken(merchantId, 'zettle');
        if (token && current.subscription_id) {
          await call(`https://pusher.izettle.com/organizations/self/subscriptions/${current.subscription_id}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${token}` },
          });
        }
      } else if (provider === 'square') {
        const s = config.pos.square;
        await call(`${s.host}/oauth2/revoke`, {
          method: 'POST',
          headers: { Authorization: `Client ${s.appSecret}`, 'Content-Type': 'application/json', 'Square-Version': '2026-12-16' },
          body: JSON.stringify({ client_id: s.appId, access_token: current.access_token }),
        });
      }
    } catch (error) {
      console.error('[Caisse] déconnexion chez le fournisseur :', (error as Error).message);
    }
  }
  await withTenant(merchantId, async (tx) => {
    await tx.query('delete from pos_connections where provider = $1', [provider]);
    await audit(tx, { merchantId, staffId, action: 'caisse.deconnexion', details: { caisse: provider }, ip });
  });
}

// ---------- Messages envoyés par les caisses ----------

const safeEqual = (a: Buffer, b: Buffer) => a.length === b.length && crypto.timingSafeEqual(a, b);

/** Square signe l'adresse de réception suivie du message, en HMAC-SHA256, encodé en base64. */
export function verifySquareSignature(raw: Buffer, header: string | undefined): boolean {
  const key = config.pos.square.webhookKey;
  if (!header || !key) return false;
  const expected = crypto
    .createHmac('sha256', key)
    .update(`${config.baseUrl}/caisse/webhook/square`)
    .update(raw)
    .digest();
  return safeEqual(Buffer.from(header, 'base64'), expected);
}

/** Message Square (paiement terminé, ou autorisation retirée par le commerçant). */
export async function handleSquareEvent(event: {
  merchant_id?: string;
  type?: string;
  data?: { object?: { payment?: { id?: string; status?: string; amount_money?: { amount?: number; currency?: string }; created_at?: string } } };
}): Promise<void> {
  if (!event.merchant_id) return;
  const [row] = await withoutTenant((tx) =>
    tx.query<{ merchant_id: string | null }>('select pos_find_connection($1, $2) as merchant_id', ['square', event.merchant_id]),
  );
  const merchantId = row?.merchant_id;
  if (!merchantId) return;
  if (event.type === 'oauth.authorization.revoked') {
    await withTenant(merchantId, (tx) => tx.query("update pos_connections set status = 'erreur' where provider = 'square'"));
    return;
  }
  const payment = event.data?.object?.payment;
  if (!payment?.id || payment.status !== 'COMPLETED') return;
  await recordPayment(merchantId, 'square', {
    id: payment.id,
    amountCents: Number(payment.amount_money?.amount ?? 0),
    currency: payment.amount_money?.currency ?? '',
    paidAt: payment.created_at ? new Date(payment.created_at) : new Date(),
  });
}

/** Message Zettle : signé avec la clé propre à CE commerce (donnée à l'abonnement). */
export async function handleZettleMessage(raw: Buffer, signature: string | undefined): Promise<'ok' | 'refuse'> {
  let message: { organizationUuid?: string; eventName?: string; messageId?: string; payload?: unknown; timestamp?: string };
  try {
    message = JSON.parse(raw.toString('utf8'));
  } catch {
    return 'refuse';
  }
  if (!message.organizationUuid) return 'refuse';
  const [row] = await withoutTenant((tx) =>
    tx.query<{ merchant_id: string | null }>('select pos_find_connection($1, $2) as merchant_id', ['zettle', message.organizationUuid]),
  );
  const merchantId = row?.merchant_id;
  if (!merchantId) return 'ok'; // compte inconnu (délié) : on accuse réception pour que Zettle arrête
  if (message.eventName === 'TestMessage') return 'ok';

  const conn = await withTenant(merchantId, (tx) => secrets(tx, merchantId, 'zettle'));
  const payload = typeof message.payload === 'string' ? message.payload : JSON.stringify(message.payload ?? '');
  const expected = conn?.signing_key
    ? crypto.createHmac('sha256', conn.signing_key).update(`${message.timestamp ?? ''}.${payload}`).digest()
    : null;
  if (!expected || !signature || !safeEqual(Buffer.from(signature, 'hex'), expected)) return 'refuse';
  if (message.eventName !== 'PurchaseCreated') return 'ok';

  const purchase = JSON.parse(payload) as { purchaseUuid?: string; amount?: number; currency?: string; created?: string; refund?: boolean };
  if (!purchase.purchaseUuid || purchase.refund) return 'ok';
  await recordPayment(merchantId, 'zettle', {
    id: purchase.purchaseUuid,
    amountCents: Number(purchase.amount ?? 0),
    currency: purchase.currency ?? '',
    paidAt: purchase.created ? new Date(purchase.created) : new Date(),
  });
  return 'ok';
}

// ---------- SumUp : pas de message pour les paiements en caisse, on lit l'historique chaque minute ----------

/** Lit les nouveaux paiements SumUp d'un commerce. Renvoie le nombre de paiements lus. */
export async function pollSumUp(merchantId: string): Promise<number> {
  const token = await freshToken(merchantId, 'sumup');
  const conn = await withTenant(merchantId, (tx) => secrets(tx, merchantId, 'sumup'));
  if (!token || !conn) {
    await withTenant(merchantId, (tx) => tx.query("update pos_connections set status = 'erreur' where provider = 'sumup'"));
    return 0;
  }
  // On relit les 2 dernières minutes déjà vues : un paiement enregistré en retard n'est pas oublié (les doublons sont ignorés).
  const since = new Date(new Date(conn.sync_cursor ?? Date.now()).getTime() - 120_000);
  const q = new URLSearchParams({ order: 'ascending', limit: '100', oldest_time: since.toISOString() });
  q.append('statuses[]', 'SUCCESSFUL');
  q.append('types[]', 'PAYMENT');
  const page = await call<{ items?: { id?: string; amount?: number; currency?: string; timestamp?: string; status?: string; type?: string }[] }>(
    `https://api.sumup.com/v2.1/merchants/${encodeURIComponent(conn.account_id)}/transactions/history?${q}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  let latest = conn.sync_cursor ? new Date(conn.sync_cursor) : new Date();
  let count = 0;
  for (const item of page.items ?? []) {
    if (!item.id || item.status !== 'SUCCESSFUL' || item.type !== 'PAYMENT') continue;
    const paidAt = item.timestamp ? new Date(item.timestamp) : new Date();
    if (paidAt > latest) latest = paidAt;
    // SumUp donne le montant en euros (10.5) : on le convertit en centimes.
    const result = await recordPayment(merchantId, 'sumup', {
      id: item.id,
      amountCents: Math.round(Number(item.amount ?? 0) * 100),
      currency: item.currency ?? '',
      paidAt,
    });
    if (result !== 'doublon') count++;
  }
  await withTenant(merchantId, (tx) =>
    tx.query("update pos_connections set sync_cursor = $1, status = 'actif' where provider = 'sumup'", [latest]),
  );
  return count;
}

export async function pollAllSumUp(): Promise<void> {
  const merchants = await withoutTenant((tx) => tx.query<{ merchant_id: string }>('select * from pos_sumup_merchants()'));
  for (const { merchant_id } of merchants) {
    await pollSumUp(merchant_id).catch((error: Error) => console.error('[SumUp]', error.message));
  }
}

let timer: NodeJS.Timeout | null = null;

/** Au démarrage du serveur : lecture des paiements SumUp chaque minute (si SumUp est configuré). */
export function startPosTasks(): void {
  if (!config.pos.sumup.enabled || timer) return;
  timer = setInterval(() => void pollAllSumUp(), 60_000);
  timer.unref();
}
