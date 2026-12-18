// Le cœur du système : le commerçant change les points, et TOUTES les cartes du client
// se mettent à jour (Apple Wallet, Google Wallet, carte web ouverte).
import { withTenant } from '../db/index.js';
import { addPoints, allCustomers, touchAllCustomers } from '../repo/customers.js';
import { getMerchant, pointsGivenToday } from '../repo/merchants.js';
import type { Customer, Merchant, PointsKind, Role } from '../repo/types.js';
import { publish, type CardState } from '../lib/live.js';
import * as apple from '../wallet/apple.js';
import * as google from '../wallet/google.js';

export const cardState = (merchant: Merchant, customer: Customer): CardState => ({
  points: customer.points,
  rewardPoints: merchant.reward_points,
  rewardLabel: merchant.reward_label,
});

function propagate(merchant: Merchant, customer: Customer): void {
  publish(customer.token, cardState(merchant, customer));
  apple.notifyPassUpdated(merchant.id, customer.token).catch((e: Error) => console.error('[Apple Wallet]', e.message));
  void google.updateCustomer(merchant, customer);
}

/** Le vendeur a atteint le plafond de points fixé par son gérant pour aujourd'hui. */
export class DailyCapError extends Error {
  constructor(readonly remaining: number) {
    super('Plafond de points du jour atteint');
  }
}

/**
 * Change les points d'un client. Lève InsufficientPointsError si le solde deviendrait négatif,
 * et DailyCapError si un vendeur dépasse le plafond du jour choisi par le gérant (le gérant n'a pas de plafond).
 */
export async function changePoints(input: {
  merchantId: string;
  staffId: string;
  role: Role;
  customerId: string;
  delta: number;
  kind: PointsKind;
  note: string | null;
}): Promise<{ merchant: Merchant; customer: Customer }> {
  const result = await withTenant(input.merchantId, async (tx) => {
    const merchant = await getMerchant(tx);
    if (input.kind === 'ajout' && input.role === 'vendeur' && merchant.daily_cap !== null) {
      // Un vendeur à la fois : deux ajouts simultanés ne peuvent pas dépasser le plafond ensemble.
      await tx.query('select pg_advisory_xact_lock(hashtext($1))', [input.staffId]);
      const given = await pointsGivenToday(tx, input.staffId);
      if (given + input.delta > merchant.daily_cap) throw new DailyCapError(Math.max(0, merchant.daily_cap - given));
    }
    return { customer: await addPoints(tx, input), merchant };
  });
  // Les téléphones sont prévenus APRÈS l'enregistrement définitif.
  propagate(result.merchant, result.customer);
  return result;
}

/** Après un changement de nom, couleurs, logo ou récompense : rafraîchit toutes les cartes. */
export async function refreshAllCards(merchantId: string): Promise<void> {
  const { merchant, customers } = await withTenant(merchantId, async (tx) => {
    await touchAllCustomers(tx);
    return { merchant: await getMerchant(tx), customers: await allCustomers(tx) };
  });
  await google.updateMerchant(merchant);
  for (const customer of customers) {
    publish(customer.token, cardState(merchant, customer));
    await apple.notifyPassUpdated(merchant.id, customer.token).catch((e: Error) => console.error('[Apple Wallet]', e.message));
    await google.updateCustomer(merchant, customer);
  }
}
