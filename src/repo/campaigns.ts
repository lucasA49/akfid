// Offres envoyées par le gérant à ses clients. Toujours dans une transaction enfermée dans un commerce.
import type { Tx } from '../db/index.js';

export interface Campaign {
  id: string;
  merchant_id: string;
  title: string;
  body: string;
  target: 'tous' | 'inactifs';
  inactive_days: number | null;
  recipients: number;
  emails: number;
  staff_id: string | null;
  created_at: Date;
  ends_at: Date;
}

/** Ce que la carte du client affiche de l'offre en cours. */
export type Offer = Pick<Campaign, 'id' | 'title' | 'body' | 'ends_at'>;

export async function createCampaign(
  tx: Tx,
  values: {
    merchantId: string;
    staffId: string;
    title: string;
    body: string;
    target: Campaign['target'];
    inactiveDays: number | null;
    days: number;
  },
): Promise<Campaign> {
  const [campaign] = await tx.query<Campaign>(
    `insert into campaigns (merchant_id, staff_id, title, body, target, inactive_days, ends_at)
     values ($1, $2, $3, $4, $5, $6, now() + make_interval(days => $7::int))
     returning *`,
    [values.merchantId, values.staffId, values.title, values.body, values.target, values.inactiveDays, values.days],
  );
  if (!campaign) throw new Error('Offre non enregistrée');
  return campaign;
}

export async function setCampaignCounts(tx: Tx, id: string, counts: { recipients?: number; emails?: number }): Promise<void> {
  await tx.query(
    'update campaigns set recipients = coalesce($2, recipients), emails = coalesce($3, emails) where id = $1',
    [id, counts.recipients ?? null, counts.emails ?? null],
  );
}

export async function stopCampaign(tx: Tx, id: string): Promise<boolean> {
  const rows = await tx.query('update campaigns set ends_at = now() where id = $1 and ends_at > now() returning id', [id]);
  return rows.length > 0;
}

export const listCampaigns = (tx: Tx, limit = 20) =>
  tx.query<Campaign>('select * from campaigns order by created_at desc limit $1', [limit]);

/** Dernière offre envoyée (une seule par 24 heures, pour ne pas lasser les clients). */
export async function lastCampaignDate(tx: Tx): Promise<Date | null> {
  const [row] = await tx.query<{ created_at: Date }>('select created_at from campaigns order by created_at desc limit 1');
  return row?.created_at ?? null;
}

/** L'offre affichée sur une carte, si elle est encore valable. */
export async function activeOffer(tx: Tx, campaignId: string | null): Promise<Offer | null> {
  if (!campaignId) return null;
  const [row] = await tx.query<Offer>(
    'select id, title, body, ends_at from campaigns where id = $1 and ends_at > now()',
    [campaignId],
  );
  return row ?? null;
}

/** Toutes les offres encore valables du commerce, par identifiant. */
export async function activeOffers(tx: Tx): Promise<Map<string, Offer>> {
  const rows = await tx.query<Offer>('select id, title, body, ends_at from campaigns where ends_at > now()');
  return new Map(rows.map((r) => [r.id, r]));
}
