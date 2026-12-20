// Commerces. Toutes les fonctions reçoivent une transaction déjà enfermée dans UN commerce.
import crypto from 'node:crypto';
import type { Tx } from '../db/index.js';
import type { Merchant, MerchantStats } from './types.js';

/** Début de la journée en cours, heure de Paris (pour les compteurs « aujourd'hui »). */
const TODAY = `date_trunc('day', now() at time zone 'Europe/Paris') at time zone 'Europe/Paris'`;

const MERCHANT_COLUMNS = `id, slug, name, color, text_color, reward_points, reward_label,
  logo is not null as has_logo, status, daily_cap, created_at, plan, billing_status, paid_until, stripe_customer_id,
  pos_mode, pos_euros_per_point, pos_points_per_visit`;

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
  values: {
    name: string;
    color: string;
    textColor: string;
    rewardPoints: number;
    rewardLabel: string;
    dailyCap?: number | null;
  },
): Promise<void> {
  await tx.query(
    `update merchants set name = $1, color = $2, text_color = $3, reward_points = $4, reward_label = $5,
       daily_cap = $6`,
    [values.name, values.color, values.textColor, values.rewardPoints, values.rewardLabel, values.dailyCap ?? null],
  );
}

/** Règle de calcul des points venant de la caisse reliée. */
export async function updatePosRule(
  tx: Tx,
  values: { mode: 'montant' | 'passage'; eurosPerPoint: number; pointsPerVisit: number },
): Promise<void> {
  await tx.query('update merchants set pos_mode = $1, pos_euros_per_point = $2, pos_points_per_visit = $3', [
    values.mode,
    values.eurosPerPoint,
    values.pointsPerVisit,
  ]);
}

export async function setLogo(tx: Tx, png: Buffer | null): Promise<void> {
  await tx.query('update merchants set logo = $1', [png]);
}

export async function merchantStats(tx: Tx): Promise<MerchantStats> {
  const [row] = await tx.query<{ customers: number; points_today: number; rewards: number }>(
    `select
       (select count(*)::int from customers) as customers,
       (select coalesce(sum(delta), 0)::int from transactions
          where delta > 0 and created_at >= ${TODAY}) as points_today,
       (select count(*)::int from transactions where kind = 'recompense') as rewards`,
  );
  return row ?? { customers: 0, points_today: 0, rewards: 0 };
}


/** Points donnés aujourd'hui par chaque membre de l'équipe. */
export function pointsTodayByStaff(tx: Tx): Promise<{ staff_id: string; points: number }[]> {
  return tx.query(
    `select staff_id, sum(delta)::int as points from transactions
     where kind = 'ajout' and staff_id is not null and created_at >= ${TODAY}
     group by staff_id`,
  );
}

/** Points déjà donnés aujourd'hui par UN membre de l'équipe. */
export async function pointsGivenToday(tx: Tx, staffId: string): Promise<number> {
  const [row] = await tx.query<{ points: number }>(
    `select coalesce(sum(delta), 0)::int as points from transactions
     where kind = 'ajout' and staff_id = $1 and created_at >= ${TODAY}`,
    [staffId],
  );
  return row?.points ?? 0;
}

/** Vendeurs qui ont buté sur le plafond aujourd'hui (alerte pour le gérant). */
export function capAlertsToday(tx: Tx): Promise<{ name: string; attempts: number }[]> {
  return tx.query(
    `select s.name, count(*)::int as attempts
     from audit_log l join staff s on s.id = l.staff_id
     where l.action = 'points.plafond' and l.created_at >= ${TODAY}
     group by s.name order by attempts desc`,
  );
}
