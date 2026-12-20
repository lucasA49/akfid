// Statistiques du commerce (page Statistiques du gérant). Dans une transaction enfermée dans un commerce.
import type { Tx } from '../db/index.js';

export interface Insights {
  customers: number;
  newCustomers: number;
  activeCustomers: number;
  visits: number;
  points: number;
  rewards: number;
  /** Clients venus au moins 2 fois (depuis toujours). */
  returning: number;
  optin: number;
  inactive: { days: number; count: number }[];
  /** Passages par jour sur 30 jours, du plus ancien au plus récent (heure de Paris). */
  daily: { day: string; visits: number; points: number }[];
  team: { name: string; visits: number; points: number }[];
  top: { id: string; first_name: string; code: string; visits: number; points: number }[];
}

const DAYS = 30;

export async function insights(tx: Tx): Promise<Insights> {
  const [totals] = await tx.query<{
    customers: number;
    new_customers: number;
    active_customers: number;
    visits: number;
    points: number;
    rewards: number;
    returning: number;
    optin: number;
  }>(
    `select
       (select count(*)::int from customers) as customers,
       (select count(*)::int from customers where created_at >= now() - interval '${DAYS} days') as new_customers,
       (select count(distinct customer_id)::int from transactions
          where kind in ('ajout', 'caisse') and created_at >= now() - interval '${DAYS} days') as active_customers,
       (select count(*)::int from transactions where kind in ('ajout', 'caisse') and created_at >= now() - interval '${DAYS} days') as visits,
       (select coalesce(sum(delta), 0)::int from transactions
          where kind in ('ajout', 'caisse') and created_at >= now() - interval '${DAYS} days') as points,
       (select count(*)::int from transactions where kind = 'recompense' and created_at >= now() - interval '${DAYS} days') as rewards,
       (select count(*)::int from (select customer_id from transactions where kind in ('ajout', 'caisse')
          group by customer_id having count(*) >= 2) r) as returning,
       (select count(*)::int from customers where marketing_optin) as optin`,
  );

  const inactive = await tx.query<{ days: number; count: number }>(
    `with last as (
       select c.id, greatest(c.created_at, max(t.created_at)) as last_seen
       from customers c left join transactions t on t.customer_id = c.id group by c.id
     )
     select d.days, (select count(*)::int from last where last_seen < now() - make_interval(days => d.days)) as count
     from (values (30), (60), (90)) as d(days) order by d.days`,
  );

  const daily = await tx.query<{ day: string; visits: number; points: number }>(
    `with days as (
       select generate_series(
         date_trunc('day', now() at time zone 'Europe/Paris') - interval '${DAYS - 1} days',
         date_trunc('day', now() at time zone 'Europe/Paris'),
         interval '1 day') as day
     ), tx as (
       select date_trunc('day', created_at at time zone 'Europe/Paris') as day, count(*)::int as visits, sum(delta)::int as points
       from transactions where kind in ('ajout', 'caisse') and created_at >= now() - interval '${DAYS + 1} days'
       group by 1
     )
     select to_char(days.day, 'YYYY-MM-DD') as day, coalesce(tx.visits, 0)::int as visits, coalesce(tx.points, 0)::int as points
     from days left join tx on tx.day = days.day order by days.day`,
  );

  const team = await tx.query<{ name: string; visits: number; points: number }>(
    `select s.name, count(t.id)::int as visits, coalesce(sum(t.delta), 0)::int as points
     from staff s left join transactions t
       on t.staff_id = s.id and t.kind in ('ajout', 'caisse') and t.created_at >= now() - interval '${DAYS} days'
     where s.disabled_at is null
     group by s.id, s.name order by points desc, s.name`,
  );

  const top = await tx.query<{ id: string; first_name: string; code: string; visits: number; points: number }>(
    `select c.id, c.first_name, c.code, count(*)::int as visits, sum(t.delta)::int as points
     from transactions t join customers c on c.id = t.customer_id
     where t.kind in ('ajout', 'caisse') and t.created_at >= now() - interval '${DAYS} days'
     group by c.id order by visits desc, points desc limit 5`,
  );

  return {
    customers: totals?.customers ?? 0,
    newCustomers: totals?.new_customers ?? 0,
    activeCustomers: totals?.active_customers ?? 0,
    visits: totals?.visits ?? 0,
    points: totals?.points ?? 0,
    rewards: totals?.rewards ?? 0,
    returning: totals?.returning ?? 0,
    optin: totals?.optin ?? 0,
    inactive,
    daily,
    team,
    top,
  };
}
