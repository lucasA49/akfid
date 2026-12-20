// Le cœur du système : le commerçant change les points, et TOUTES les cartes du client
// se mettent à jour (Apple Wallet, Google Wallet, carte web ouverte).
import { withTenant, type Tx } from '../db/index.js';
import { addPoints, allCustomers, touchAllCustomers } from '../repo/customers.js';
import { activeOffer, activeOffers, type Offer } from '../repo/campaigns.js';
import { getMerchant, pointsGivenToday } from '../repo/merchants.js';
import type { Customer, Merchant, PointsKind, Role } from '../repo/types.js';
import { publish, type CardState } from '../lib/live.js';
import * as apple from '../wallet/apple.js';
import * as google from '../wallet/google.js';

export const cardState = (merchant: Merchant, customer: Customer, offer?: Offer | null): CardState => ({
  points: customer.points,
  rewardPoints: merchant.reward_points,
  rewardLabel: merchant.reward_label,
  ...(offer !== undefined ? { offer: offer ? { title: offer.title, body: offer.body } : null } : {}),
});

/** Prévient la carte web ouverte, les iPhone (Apple Wallet) et Google Wallet qu'une carte a changé. */
export function propagate(
  merchant: Merchant,
  customer: Customer,
  offer: Offer | null,
  options: { applePush?: boolean } = {},
): void {
  publish(customer.token, cardState(merchant, customer, offer));
  if (options.applePush !== false) {
    apple.notifyPassUpdated(merchant.id, customer.token).catch((e: Error) => console.error('[Apple Wallet]', e.message));
  }
  void google.updateCustomer(merchant, customer, offer);
}

/** Le vendeur a atteint le plafond de points fixé par son gérant pour aujourd'hui. */
export class DailyCapError extends Error {
  constructor(readonly remaining: number) {
    super('Plafond de points du jour atteint');
  }
}

export interface PointsChange {
  merchantId: string;
  staffId: string;
  role: Role;
  customerId: string;
  delta: number;
  kind: PointsKind;
  note: string | null;
}

/**
 * Change les points dans une transaction déjà ouverte (sans prévenir les téléphones).
 * Lève InsufficientPointsError si le solde deviendrait négatif, et DailyCapError si un vendeur
 * dépasse le plafond du jour choisi par le gérant (le gérant n'a pas de plafond).
 * Les deux erreurs sont levées AVANT toute écriture : la transaction reste utilisable.
 */
export async function changePointsInTx(
  tx: Tx,
  input: PointsChange,
): Promise<{ merchant: Merchant; customer: Customer; offer: Offer | null }> {
  const merchant = await getMerchant(tx);
  if (input.kind === 'ajout' && input.role === 'vendeur' && merchant.daily_cap !== null) {
    // Un vendeur à la fois : deux ajouts simultanés ne peuvent pas dépasser le plafond ensemble.
    await tx.query('select pg_advisory_xact_lock(hashtext($1))', [input.staffId]);
    const given = await pointsGivenToday(tx, input.staffId);
    if (given + input.delta > merchant.daily_cap) throw new DailyCapError(Math.max(0, merchant.daily_cap - given));
  }
  const customer = await addPoints(tx, input);
  return { customer, merchant, offer: await activeOffer(tx, customer.campaign_id) };
}

/** Change les points d'un client, puis prévient toutes ses cartes. */
export async function changePoints(input: PointsChange): Promise<{ merchant: Merchant; customer: Customer }> {
  const result = await withTenant(input.merchantId, (tx) => changePointsInTx(tx, input));
  // Les téléphones sont prévenus APRÈS l'enregistrement définitif.
  propagate(result.merchant, result.customer, result.offer);
  return { merchant: result.merchant, customer: result.customer };
}

/** Après un changement de nom, couleurs, logo ou récompense : rafraîchit toutes les cartes. */
export async function refreshAllCards(merchantId: string): Promise<void> {
  const { merchant, customers, offers } = await withTenant(merchantId, async (tx) => {
    await touchAllCustomers(tx);
    return { merchant: await getMerchant(tx), customers: await allCustomers(tx), offers: await activeOffers(tx) };
  });
  await google.updateMerchant(merchant);
  for (const customer of customers) {
    const offer = (customer.campaign_id && offers.get(customer.campaign_id)) || null;
    publish(customer.token, cardState(merchant, customer, offer));
    await apple.notifyPassUpdated(merchant.id, customer.token).catch((e: Error) => console.error('[Apple Wallet]', e.message));
    await google.updateCustomer(merchant, customer, offer);
  }
}
