// Commerces. Toutes les fonctions reçoivent une transaction déjà enfermée dans UN commerce.
import crypto from 'node:crypto';
import type { Tx } from '../db/index.js';
import type { Merchant, MerchantStats } from './types.js';

const MERCHANT_COLUMNS = `id, slug, name, color, text_color, reward_points, reward_label,
  logo is not null as has_logo, status`;

export function slugify(text: string): string {
  return (
    text
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'commerce'
  );
}

/** Crée le commerce dont l'identifiant est celui du contexte de la transaction. */
export async function createMerchant(tx: Tx, id: string, name: string): Promise<Merchant> {
  const base = slugify(name);
  for (let attempt = 0; attempt < 8; attempt++) {
    const slug = attempt === 0 ? base : `${base}-${crypto.randomBytes(3).toString('hex')}`;
    const rows = await tx.query<Merchant>(
      `insert into merchants (id, slug, name) values ($1, $2, $3)
       on conflict (slug) do nothing
       returning ${MERCHANT_COLUMNS}`,
      [id, slug, name],
    );
    if (rows[0]) return rows[0];
  }
  throw new Error('Impossible de trouver une adresse libre pour ce commerce');
}

export async function getMerchant(tx: Tx): Promise<Merchant> {
  const [merchant] = await tx.query<Merchant>(`select ${MERCHANT_COLUMNS} from merchants`);
  if (!merchant) throw new Error('Commerce introuvable');
  return merchant;
}

export async function getLogo(tx: Tx): Promise<Buffer | null> {
  const [row] = await tx.query<{ logo: Uint8Array | null }>('select logo from merchants');
  return row?.logo ? Buffer.from(row.logo) : null;
}

export async function updateMerchant(
  tx: Tx,
  values: { name: string; color: string; textColor: string; rewardPoints: number; rewardLabel: string },
): Promise<void> {
  await tx.query(
    `update merchants set name = $1, color = $2, text_color = $3, reward_points = $4, reward_label = $5`,
    [values.name, values.color, values.textColor, values.rewardPoints, values.rewardLabel],
  );
}

export async function setLogo(tx: Tx, png: Buffer | null): Promise<void> {
  await tx.query('update merchants set logo = $1', [png]);
}

export async function merchantStats(tx: Tx): Promise<MerchantStats> {
  const [row] = await tx.query<{ customers: number; points_today: number; rewards: number }>(
    `select
       (select count(*)::int from customers) as customers,
       (select coalesce(sum(delta), 0)::int from transactions
          where delta > 0 and created_at >= date_trunc('day', now() at time zone 'Europe/Paris') at time zone 'Europe/Paris') as points_today,
       (select count(*)::int from transactions where kind = 'recompense') as rewards`,
  );
  return row ?? { customers: 0, points_today: 0, rewards: 0 };
}
