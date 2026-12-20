// Abonnements des commerçants, payés par Stripe (carte bancaire ou prélèvement SEPA).
//
// Principe :
//   * Le gérant choisit sa formule : il est envoyé sur la page de paiement de Stripe
//     (AKFID ne voit jamais de numéro de carte ni d'IBAN).
//   * Stripe prélève chaque mois, relance en cas d'échec, envoie les factures, et propose au gérant
//     un espace pour changer sa carte ou résilier.
//   * Stripe prévient AKFID par des messages signés ; seule la base (billing_apply) les applique.
//
// Tant que Stripe n'est pas configuré, rien ne change : aucun blocage, activation à la main.
import crypto from 'node:crypto';
import { config } from '../config.js';
import { withoutTenant } from '../db/index.js';
import type { BillingStatus, Merchant, Plan } from '../repo/types.js';

export const PLANS: Record<Plan, { label: string; price: number; features: string[] }> = {
  starter: {
    label: 'Starter',
    price: 29,
    features: ['Carte de fidélité Apple Wallet et Google Wallet', 'Clients illimités', 'Équipe et application mobile'],
  },
  pro: {
    label: 'Pro',
    price: 49,
    features: [
      'Tout Starter',
      'Offres envoyées sur l’écran verrouillé',
      'Statistiques et relance des clients absents',
      'Connexion à la caisse (SumUp, Zettle, Square)',
    ],
  },
};

const DAY = 86_400_000;

export interface Access {
  /** L'espace est utilisable. */
  ok: boolean;
  /** Pourquoi il ne l'est plus. */
  reason: 'essai_termine' | 'abonnement_arrete' | null;
  /** Fin de l'essai gratuit (commerce en essai, sans abonnement). */
  trialEndsAt: Date | null;
  trialDaysLeft: number | null;
  /** Paiement en échec : Stripe réessaie, l'espace reste ouvert. */
  unpaid: boolean;
}

/** Ce que le commerce peut faire selon son abonnement. */
export function access(merchant: Merchant, now = Date.now()): Access {
  const open = { ok: true, reason: null, trialEndsAt: null, trialDaysLeft: null, unpaid: false } as const;
  if (!config.stripe.enabled) return open;
  const billing: BillingStatus = merchant.billing_status;
  if (billing === 'actif') return open;
  if (billing === 'impaye') return { ...open, unpaid: true };
  if (billing === 'annule') return { ...open, ok: false, reason: 'abonnement_arrete' };
  // Pas d'abonnement Stripe : activé à la main par l'admin (virement), ou en essai gratuit.
  if (merchant.status === 'actif') return open;
  const trialEndsAt = new Date(new Date(merchant.created_at).getTime() + config.trialDays * DAY);
  const trialDaysLeft = Math.max(0, Math.ceil((trialEndsAt.getTime() - now) / DAY));
  return trialEndsAt.getTime() > now
    ? { ...open, trialEndsAt, trialDaysLeft }
    : { ...open, ok: false, reason: 'essai_termine', trialEndsAt, trialDaysLeft: 0 };
}

/**
 * Fonctions de la formule Pro (offres, statistiques, caisse). Ouvertes à tous pendant l'essai,
 * et à tout le monde tant que Stripe n'est pas configuré.
 */
export const hasPro = (merchant: Merchant) =>
  !config.stripe.enabled || merchant.billing_status === 'aucun' || merchant.billing_status === 'annule' || merchant.plan !== 'starter';

// ---------- Appels à l'API Stripe ----------

/** Paramètres au format attendu par Stripe : a[b][c]=valeur. */
function formEncode(params: Record<string, unknown>, prefix = '', out = new URLSearchParams()): URLSearchParams {
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    const name = prefix ? `${prefix}[${key}]` : key;
    if (typeof value === 'object') formEncode(value as Record<string, unknown>, name, out);
    else out.append(name, String(value));
  }
  return out;
}

export class StripeError extends Error {}

async function stripe<T>(path: string, params: Record<string, unknown>): Promise<T> {
  const response = await fetch(`https://api.stripe.com${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.stripe.secretKey}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: formEncode(params),
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await response.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!response.ok) throw new StripeError(data.error?.message ?? `Stripe a répondu ${response.status}`);
  return data;
}

/** Page de paiement Stripe pour souscrire une formule. Renvoie son adresse. */
export async function checkoutUrl(merchant: Merchant, plan: Plan, email: string): Promise<string> {
  const session = await stripe<{ url: string }>('/v1/checkout/sessions', {
    mode: 'subscription',
    line_items: { 0: { price: config.stripe.prices[plan], quantity: 1 } },
    success_url: `${config.baseUrl}/espace/abonnement?msg=merci`,
    cancel_url: `${config.baseUrl}/espace/abonnement`,
    client_reference_id: merchant.id,
    metadata: { merchant_id: merchant.id },
    subscription_data: { metadata: { merchant_id: merchant.id } },
    locale: 'fr',
    allow_promotion_codes: true,
    billing_address_collection: 'required',
    tax_id_collection: { enabled: true },
    ...(merchant.stripe_customer_id
      ? { customer: merchant.stripe_customer_id, customer_update: { name: 'auto', address: 'auto' } }
      : { customer_email: email }),
  });
  return session.url;
}

/** Espace Stripe du gérant : carte ou IBAN, factures, changement de formule, résiliation. */
export async function portalUrl(merchant: Merchant): Promise<string> {
  if (!merchant.stripe_customer_id) throw new StripeError('Aucun abonnement Stripe');
  const session = await stripe<{ url: string }>('/v1/billing_portal/sessions', {
    customer: merchant.stripe_customer_id,
    return_url: `${config.baseUrl}/espace/abonnement`,
  });
  return session.url;
}

// ---------- Messages envoyés par Stripe ----------

/**
 * Vérifie la signature d'un message Stripe (en-tête Stripe-Signature : t=…,v1=…).
 * Refuse aussi un message de plus de 5 minutes (rejeu).
 */
export function verifyStripeSignature(raw: Buffer, header: string | undefined, secret: string, now = Date.now()): boolean {
  if (!header || !secret) return false;
  const parts = header.split(',').map((p) => p.trim().split('='));
  const timestamp = Number(parts.find(([k]) => k === 't')?.[1]);
  const signatures = parts.filter(([k]) => k === 'v1').map(([, v]) => v ?? '');
  if (!Number.isFinite(timestamp) || signatures.length === 0) return false;
  if (Math.abs(now / 1000 - timestamp) > 300) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${timestamp}.`).update(raw).digest();
  return signatures.some((sig) => {
    const given = Buffer.from(sig, 'hex');
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  });
}

interface StripeSubscription {
  id: string;
  customer: string;
  status: string;
  metadata?: { merchant_id?: string };
  current_period_end?: number;
  items?: { data?: { price?: { id?: string }; current_period_end?: number }[] };
}

export interface StripeEvent {
  id: string;
  type: string;
  created: number;
  data: { object: Record<string, unknown> };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** État Stripe d'un abonnement → état AKFID. */
function billingStatus(stripeStatus: string): Exclude<BillingStatus, 'aucun'> | null {
  if (stripeStatus === 'active' || stripeStatus === 'trialing') return 'actif';
  if (stripeStatus === 'past_due' || stripeStatus === 'unpaid') return 'impaye';
  if (stripeStatus === 'canceled' || stripeStatus === 'incomplete_expired') return 'annule';
  return null; // « incomplete » : paiement en cours, on attend la suite
}

function planOf(priceId: string | undefined): Plan | null {
  if (priceId && priceId === config.stripe.prices.pro) return 'pro';
  if (priceId && priceId === config.stripe.prices.starter) return 'starter';
  return null;
}

/** Applique un message Stripe déjà vérifié. Renvoie true s'il a changé quelque chose. */
export async function handleStripeEvent(event: StripeEvent): Promise<boolean> {
  const at = new Date(event.created * 1000);
  let values: {
    merchantId: string | undefined;
    customer: string | null;
    subscription: string | null;
    status: string | null;
    plan: Plan | null;
    paidUntil: Date | null;
  } | null = null;

  if (event.type === 'checkout.session.completed') {
    const session = event.data.object as {
      client_reference_id?: string;
      customer?: string;
      subscription?: string;
      metadata?: { merchant_id?: string };
    };
    values = {
      merchantId: session.metadata?.merchant_id ?? session.client_reference_id,
      customer: session.customer ?? null,
      subscription: session.subscription ?? null,
      status: null, // l'état arrive avec les messages de l'abonnement
      plan: null,
      paidUntil: null,
    };
  } else if (event.type.startsWith('customer.subscription.')) {
    const sub = event.data.object as unknown as StripeSubscription;
    const item = sub.items?.data?.[0];
    const periodEnd = sub.current_period_end ?? item?.current_period_end;
    values = {
      merchantId: sub.metadata?.merchant_id,
      customer: sub.customer ?? null,
      subscription: sub.id,
      status: event.type === 'customer.subscription.deleted' ? 'annule' : billingStatus(sub.status),
      plan: planOf(item?.price?.id),
      paidUntil: periodEnd ? new Date(periodEnd * 1000) : null,
    };
  }
  if (!values?.merchantId || !UUID.test(values.merchantId)) return false;

  const [row] = await withoutTenant((tx) =>
    tx.query<{ applied: boolean }>('select billing_apply($1, $2, $3, $4, $5, $6, $7, $8) as applied', [
      event.id,
      at,
      values.merchantId,
      values.customer,
      values.subscription,
      values.status,
      values.plan,
      values.paidUntil,
    ]),
  );
  return Boolean(row?.applied);
}
