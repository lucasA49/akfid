// Retrouver une carte à partir de son lien secret (page client, Apple Wallet, Google Wallet).
import { withTenant, withoutTenant } from '../db/index.js';
import { activeOffer, type Offer } from '../repo/campaigns.js';
import { getCustomerByToken } from '../repo/customers.js';
import { getLogo, getMerchant } from '../repo/merchants.js';
import type { Customer, Merchant } from '../repo/types.js';

export interface Card {
  merchant: Merchant;
  customer: Customer;
  logo: Buffer | null;
  /** Offre en cours affichée sur la carte. */
  offer: Offer | null;
}

const TOKEN_FORMAT = /^[A-Za-z0-9_-]{16,64}$/;

/** Commerce propriétaire d'une carte (seule recherche autorisée à traverser les commerces). */
export async function cardMerchantId(token: string): Promise<string | null> {
  if (!TOKEN_FORMAT.test(token)) return null;
  const [row] = await withoutTenant((tx) =>
    tx.query<{ merchant_id: string | null }>('select find_card_merchant($1) as merchant_id', [token]),
  );
  return row?.merchant_id ?? null;
}

export async function loadCard(token: string, withLogo = false): Promise<Card | null> {
  const merchantId = await cardMerchantId(token);
  if (!merchantId) return null;
  return withTenant(merchantId, async (tx) => {
    const customer = await getCustomerByToken(tx, token);
    if (!customer) return null;
    const merchant = await getMerchant(tx);
    return {
      customer,
      merchant,
      logo: withLogo && merchant.has_logo ? await getLogo(tx) : null,
      offer: await activeOffer(tx, customer.campaign_id),
    };
  });
}

/** Commerce correspondant à l'adresse de l'affiche (/c/:slug). */
export async function merchantIdBySlug(slug: string): Promise<string | null> {
  if (!/^[a-z0-9-]{1,60}$/.test(slug)) return null;
  const [row] = await withoutTenant((tx) =>
    tx.query<{ id: string | null }>('select find_merchant_by_slug($1) as id', [slug]),
  );
  return row?.id ?? null;
}
