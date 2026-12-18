-- =====================================================================
-- AKFID — phase 2 : coordonnées des clients chiffrées (une clé par commerce),
-- RGPD (export, suppression, durée de conservation), offres envoyées aux clients.
--
-- Les règles de 001 restent vraies : chaque commerce est enfermé dans ses
-- données, et l'application (rôle « akfid_app ») ne contourne aucun verrou.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Coordonnées chiffrées. Le téléphone et l'e-mail ne sont plus gardés en clair :
--   *_enc : la valeur chiffrée (AES-256-GCM, clé du commerce, gardée HORS de la base) ;
--   *_idx : une empreinte qui permet de retrouver un client par sa valeur exacte.
-- Les anciennes colonnes « phone » et « email » sont vidées au démarrage du site
-- (le chiffrement se fait dans l'application, qui seule a la clé).
-- ---------------------------------------------------------------------
alter table customers
  add column phone_enc text,
  add column email_enc text,
  add column phone_idx text,
  add column email_idx text;
create index customers_phone_idx on customers (merchant_id, phone_idx) where phone_idx is not null;
create index customers_email_idx on customers (merchant_id, email_idx) where email_idx is not null;

-- Commerces dont des clients ont encore un téléphone ou un e-mail en clair (renvoie seulement leurs identifiants).
create function contacts_to_encrypt() returns setof uuid
  language sql stable security definer set search_path = public
as $$ select distinct merchant_id from customers where phone is not null or email is not null $$;

-- ---------------------------------------------------------------------
-- Offres envoyées par le gérant à ses clients (seulement ceux qui ont accepté de les recevoir).
-- ---------------------------------------------------------------------
create table campaigns (
  id          uuid primary key default gen_random_uuid(),
  merchant_id uuid not null references merchants (id) on delete cascade,
  title       text not null check (char_length(title) between 1 and 40),
  body        text not null check (char_length(body) between 1 and 200),
  target      text not null check (target in ('tous', 'inactifs')),
  inactive_days integer check (inactive_days between 7 and 365),
  recipients  integer not null default 0,
  emails      integer not null default 0,
  staff_id    uuid references staff (id) on delete set null,
  created_at  timestamptz not null default now(),
  ends_at     timestamptz not null
);
create index campaigns_merchant on campaigns (merchant_id, created_at desc);

alter table campaigns enable row level security;
create policy merchant_isolation on campaigns
  using (merchant_id = app_merchant_id()) with check (merchant_id = app_merchant_id());

grant select, insert on campaigns to akfid_app;
grant update (recipients, emails, ends_at) on campaigns to akfid_app;

-- L'offre en cours affichée sur la carte du client.
alter table customers add column campaign_id uuid references campaigns (id) on delete set null;

-- ---------------------------------------------------------------------
-- Durée de conservation (RGPD) : une carte sans aucun passage depuis 3 ans est supprimée,
-- avec son historique. Une ligne est écrite dans le journal d'audit de chaque commerce concerné.
-- La durée est fixée ICI : l'application ne peut pas la raccourcir.
-- ---------------------------------------------------------------------
create function purge_inactive_customers() returns table (merchant_id uuid, removed integer)
  language plpgsql volatile security definer set search_path = public
as $$
begin
  return query
  with old as (
    select c.id, c.merchant_id from customers c
    where c.created_at < now() - interval '3 years'
      and not exists (select 1 from transactions t
                      where t.customer_id = c.id and t.created_at >= now() - interval '3 years')
  ), deleted as (
    delete from customers c using old where c.id = old.id returning c.merchant_id
  ), counts as (
    select d.merchant_id, count(*)::int as n from deleted d group by d.merchant_id
  ), logged as (
    insert into audit_log (merchant_id, action, details)
    select counts.merchant_id, 'rgpd.purge', jsonb_build_object('cartes_supprimees', counts.n, 'inactives_depuis', '3 ans')
    from counts
    returning audit_log.merchant_id, (details ->> 'cartes_supprimees')::int
  )
  select * from logged;
end
$$;

revoke all on function contacts_to_encrypt(), purge_inactive_customers() from public;
grant execute on function contacts_to_encrypt(), purge_inactive_customers() to akfid_app;
