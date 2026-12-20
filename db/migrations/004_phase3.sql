-- =====================================================================
-- AKFID — phase 3 : abonnements payés par Stripe, application mobile
-- des commerçants (connexion par jeton, file d'attente hors ligne,
-- notifications) et connexion aux caisses (SumUp, Zettle, Square).
--
-- Les règles de 001 restent vraies : chaque commerce est enfermé dans ses
-- données, et l'application (rôle « akfid_app ») ne contourne aucun verrou.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Abonnements (Stripe)
-- L'application ne peut PAS modifier ces colonnes : seule la fonction appelée
-- par les messages signés de Stripe (billing_apply) le fait.
-- ---------------------------------------------------------------------
alter table merchants
  add column plan                   text check (plan in ('starter', 'pro')),
  add column billing_status         text not null default 'aucun'
                                    check (billing_status in ('aucun', 'actif', 'impaye', 'annule')),
  add column paid_until             timestamptz,
  add column stripe_customer_id     text,
  add column stripe_subscription_id text,
  add column billing_event_at       timestamptz;

-- Messages Stripe déjà traités (Stripe peut envoyer deux fois le même).
-- Verrou activé sans aucune règle : invisible pour l'application, sauf par billing_apply.
create table billing_events (
  id         text primary key,
  created_at timestamptz not null default now()
);
alter table billing_events enable row level security;

-- Applique un message Stripe vérifié (signature contrôlée par le serveur).
-- Renvoie false si le message a déjà été traité, est plus ancien que le dernier appliqué,
-- ou concerne un commerce inconnu.
create function billing_apply(
  p_event_id text, p_event_at timestamptz, p_merchant_id uuid, p_customer text,
  p_subscription text, p_status text, p_plan text, p_paid_until timestamptz)
  returns boolean
  language plpgsql volatile security definer set search_path = public
as $$
declare v_row merchants%rowtype;
begin
  if p_status is not null and p_status not in ('actif', 'impaye', 'annule') then return false; end if;
  if p_plan is not null and p_plan not in ('starter', 'pro') then p_plan := null; end if;
  insert into billing_events (id) values (p_event_id) on conflict do nothing;
  if not found then return false; end if;

  select * into v_row from merchants where id = p_merchant_id for update;
  if not found then return false; end if;
  -- Un message plus ancien que le dernier appliqué n'écrase rien.
  if v_row.billing_event_at is not null and p_event_at < v_row.billing_event_at then return false; end if;
  -- L'arrêt d'un ANCIEN abonnement ne touche pas le nouvel abonnement en cours.
  if p_status = 'annule' and v_row.stripe_subscription_id is not null
     and p_subscription is not null and p_subscription <> v_row.stripe_subscription_id then
    return false;
  end if;

  update merchants set
    stripe_customer_id     = coalesce(p_customer, stripe_customer_id),
    stripe_subscription_id = coalesce(p_subscription, stripe_subscription_id),
    billing_status         = coalesce(p_status, billing_status),
    plan                   = coalesce(p_plan, plan),
    paid_until             = coalesce(p_paid_until, paid_until),
    billing_event_at       = p_event_at,
    -- Premier paiement : le commerce passe d'« essai » à « actif » (une suspension par l'admin reste).
    status = case when p_status = 'actif' and status = 'essai' then 'actif' else status end
  where id = p_merchant_id;

  if p_status is not null and p_status is distinct from v_row.billing_status then
    insert into audit_log (merchant_id, action, details)
    values (p_merchant_id, 'abonnement.' || p_status, jsonb_build_object('formule', coalesce(p_plan, v_row.plan)));
  end if;
  return true;
end
$$;

-- L'admin réactive à la main un commerce qui paie par virement : un ancien abonnement
-- Stripe arrêté ne doit plus le bloquer.
create or replace function admin_set_status(p_token_hash text, p_merchant_id uuid, p_status text, p_ip text)
  returns boolean
  language plpgsql volatile security definer set search_path = public
as $$
declare v_admin uuid := admin_require(p_token_hash);
begin
  if p_status not in ('essai', 'actif', 'suspendu') then return false; end if;
  update merchants set status = p_status,
    billing_status = case when p_status = 'actif' and billing_status = 'annule' then 'aucun' else billing_status end
  where id = p_merchant_id;
  if not found then return false; end if;
  if p_status = 'suspendu' then delete from sessions where merchant_id = p_merchant_id; end if;
  insert into audit_log (merchant_id, action, details, ip)
  values (p_merchant_id, 'admin.statut', jsonb_build_object('statut', p_status, 'admin', v_admin), p_ip);
  return true;
end
$$;

-- La liste du super-admin montre aussi la formule et l'état du paiement.
drop function admin_merchants(text);
create function admin_merchants(p_token_hash text)
  returns table (id uuid, name text, slug text, status text, created_at timestamptz,
                 owner_name text, owner_email text, customers int, staff int,
                 points_30d int, last_activity timestamptz,
                 plan text, billing_status text, paid_until timestamptz)
  language plpgsql stable security definer set search_path = public
as $$
begin
  perform admin_require(p_token_hash);
  return query
  select m.id, m.name, m.slug, m.status, m.created_at,
    (select u.name from staff u where u.merchant_id = m.id and u.role = 'gerant' order by u.created_at limit 1),
    (select u.email from staff u where u.merchant_id = m.id and u.role = 'gerant' order by u.created_at limit 1),
    (select count(*)::int from customers c where c.merchant_id = m.id),
    (select count(*)::int from staff u where u.merchant_id = m.id and u.disabled_at is null),
    (select coalesce(sum(t.delta), 0)::int from transactions t
       where t.merchant_id = m.id and t.delta > 0 and t.created_at > now() - interval '30 days'),
    (select max(t.created_at) from transactions t where t.merchant_id = m.id),
    m.plan, m.billing_status, m.paid_until
  from merchants m
  order by m.created_at desc;
end
$$;
revoke all on function admin_merchants(text), billing_apply(text, timestamptz, uuid, text, text, text, text, timestamptz) from public;
grant execute on function admin_merchants(text), billing_apply(text, timestamptz, uuid, text, text, text, text, timestamptz) to akfid_app;

-- ---------------------------------------------------------------------
-- 2. Application mobile des commerçants
-- ---------------------------------------------------------------------

-- Une session ouverte depuis l'application (jeton) ou depuis le site (cookie).
alter table sessions add column client text not null default 'web' check (client in ('web', 'app'));

-- Opérations envoyées par l'application : chacune a un identifiant choisi par le téléphone,
-- pour qu'une opération faite hors ligne puis renvoyée deux fois ne compte qu'une fois.
create table app_operations (
  merchant_id uuid not null references merchants (id) on delete cascade,
  id          uuid not null,
  staff_id    uuid references staff (id) on delete set null,
  scanned_at  timestamptz not null,
  result      jsonb,
  created_at  timestamptz not null default now(),
  primary key (merchant_id, id)
);
alter table app_operations enable row level security;
create policy merchant_isolation on app_operations
  using (merchant_id = app_merchant_id()) with check (merchant_id = app_merchant_id());
grant select, insert on app_operations to akfid_app;
grant update (result) on app_operations to akfid_app;

-- Téléphones qui reçoivent les notifications (alertes anti-fraude du gérant).
-- Liés à la session : à la déconnexion (ou quand le vendeur est désactivé), ils disparaissent.
create table push_devices (
  token       text not null,
  merchant_id uuid not null references merchants (id) on delete cascade,
  staff_id    uuid not null references staff (id) on delete cascade,
  session     text not null references sessions (token_hash) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (merchant_id, token)
);
alter table push_devices enable row level security;
create policy merchant_isolation on push_devices
  using (merchant_id = app_merchant_id()) with check (merchant_id = app_merchant_id());
grant select, insert, update, delete on push_devices to akfid_app;

-- ---------------------------------------------------------------------
-- 3. Connexion aux caisses (SumUp, Zettle, Square)
-- ---------------------------------------------------------------------

-- Points ajoutés à partir d'un vrai paiement en caisse : un nouveau type dans l'historique.
alter table transactions drop constraint transactions_kind_check;
alter table transactions add constraint transactions_kind_check
  check (kind in ('ajout', 'recompense', 'correction', 'caisse'));

-- Règle de calcul choisie par le gérant.
alter table merchants
  add column pos_mode             text not null default 'montant' check (pos_mode in ('montant', 'passage')),
  add column pos_euros_per_point  integer not null default 1 check (pos_euros_per_point between 1 and 1000),
  add column pos_points_per_visit integer not null default 1 check (pos_points_per_visit between 1 and 100);
grant update (pos_mode, pos_euros_per_point, pos_points_per_visit) on merchants to akfid_app;

-- Compte de caisse relié. Les jetons d'accès sont chiffrés avec la clé du commerce.
create table pos_connections (
  id              uuid primary key default gen_random_uuid(),
  merchant_id     uuid not null references merchants (id) on delete cascade,
  provider        text not null check (provider in ('sumup', 'zettle', 'square')),
  account_id      text not null,          -- identifiant du compte chez le fournisseur de caisse
  access_token    text not null,          -- chiffré
  refresh_token   text,                   -- chiffré
  expires_at      timestamptz,
  signing_key     text,                   -- chiffré (Zettle : clé qui signe ses messages)
  subscription_id text,                   -- Zettle : abonnement aux messages
  sync_cursor     timestamptz,            -- SumUp : date du dernier paiement lu
  status          text not null default 'actif' check (status in ('actif', 'erreur')),
  last_payment_at timestamptz,
  created_at      timestamptz not null default now(),
  unique (provider, account_id),
  unique (merchant_id, provider)
);
alter table pos_connections enable row level security;
create policy merchant_isolation on pos_connections
  using (merchant_id = app_merchant_id()) with check (merchant_id = app_merchant_id());
grant select, insert, update, delete on pos_connections to akfid_app;

-- Paiements reçus des caisses (seulement le montant : aucune donnée de carte bancaire).
create table pos_payments (
  merchant_id  uuid not null references merchants (id) on delete cascade,
  provider     text not null,
  payment_id   text not null,
  amount_cents integer not null,
  currency     text not null,
  paid_at      timestamptz not null,
  customer_id  uuid references customers (id) on delete set null,
  points       integer,
  matched_at   timestamptz,
  created_at   timestamptz not null default now(),
  primary key (merchant_id, provider, payment_id)
);
create index pos_payments_waiting on pos_payments (merchant_id, created_at) where matched_at is null;
alter table pos_payments enable row level security;
create policy merchant_isolation on pos_payments
  using (merchant_id = app_merchant_id()) with check (merchant_id = app_merchant_id());
grant select, insert on pos_payments to akfid_app;
grant update (customer_id, points, matched_at) on pos_payments to akfid_app;

-- Client scanné en caisse qui attend son ticket (10 minutes au plus).
create table pos_visits (
  id          uuid primary key default gen_random_uuid(),
  merchant_id uuid not null references merchants (id) on delete cascade,
  customer_id uuid not null references customers (id) on delete cascade,
  staff_id    uuid references staff (id) on delete set null,
  matched_at  timestamptz,
  created_at  timestamptz not null default now()
);
create index pos_visits_waiting on pos_visits (merchant_id, created_at) where matched_at is null;
alter table pos_visits enable row level security;
create policy merchant_isolation on pos_visits
  using (merchant_id = app_merchant_id()) with check (merchant_id = app_merchant_id());
grant select, insert, delete on pos_visits to akfid_app;
grant update (matched_at) on pos_visits to akfid_app;

-- Message d'une caisse : retrouver le commerce relié à ce compte de caisse (rien d'autre).
create function pos_find_connection(p_provider text, p_account_id text) returns uuid
  language sql stable security definer set search_path = public
as $$ select merchant_id from pos_connections where provider = p_provider and account_id = p_account_id $$;

-- Lecture régulière des paiements SumUp : quels commerces ont une caisse SumUp reliée.
create function pos_sumup_merchants() returns table (merchant_id uuid)
  language sql stable security definer set search_path = public
as $$ select merchant_id from pos_connections where provider = 'sumup' and status = 'actif' $$;

revoke all on function pos_find_connection(text, text), pos_sumup_merchants() from public;
grant execute on function pos_find_connection(text, text), pos_sumup_merchants() to akfid_app;
