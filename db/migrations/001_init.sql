-- =====================================================================
-- AKFID — schéma initial
--
-- Principe de sécurité : chaque commerce est ENFERMÉ dans ses données.
--   * L'application travaille avec le rôle « akfid_app », qui n'a que des
--     droits limités et ne peut pas contourner les verrous.
--   * Chaque table a un verrou (Row-Level Security) : une ligne n'est
--     visible ou modifiable que si elle appartient au commerce indiqué
--     dans le paramètre de transaction « app.merchant_id ».
--   * Sans commerce indiqué, la base ne renvoie RIEN.
--   * Les rares recherches qui doivent traverser les commerces (connexion,
--     carte ouverte par son lien, iPhone qui demande ses mises à jour)
--     passent par des fonctions dédiées qui ne renvoient que le strict
--     nécessaire.
--   * L'historique des points et le journal d'audit ne peuvent être ni
--     modifiés ni effacés par l'application.
-- =====================================================================

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'akfid_app') then
    create role akfid_app nologin;
  end if;
end
$$;

-- L'utilisateur qui lance les migrations doit pouvoir « devenir » akfid_app.
do $$
begin
  execute format('grant akfid_app to %I', current_user);
end
$$;

-- Le commerce courant de la transaction (null si aucun).
create function app_merchant_id() returns uuid
  language sql stable
as $$ select nullif(current_setting('app.merchant_id', true), '')::uuid $$;

-- Horodatage à la milliseconde (Apple compare les dates de mise à jour en millisecondes).
create function now_ms() returns timestamptz
  language sql volatile
as $$ select date_trunc('milliseconds', clock_timestamp()) $$;

-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------

create table merchants (
  id            uuid primary key,
  slug          text not null unique,
  name          text not null,
  color         text not null default '#1f2937' check (color ~ '^#[0-9a-f]{6}$'),
  text_color    text not null default '#ffffff' check (text_color in ('#ffffff', '#111827')),
  reward_points integer not null default 10 check (reward_points between 1 and 1000),
  reward_label  text not null default 'Une récompense offerte',
  logo          bytea,
  status        text not null default 'essai' check (status in ('essai', 'actif', 'suspendu')),
  created_at    timestamptz not null default now()
);

-- Comptes des commerces : gérant (tous les droits sur son commerce) ou vendeur (caisse).
create table staff (
  id            uuid primary key default gen_random_uuid(),
  merchant_id   uuid not null references merchants (id) on delete cascade,
  name          text not null,
  email         text not null unique check (email = lower(email)),
  password_hash text not null,
  role          text not null check (role in ('gerant', 'vendeur')),
  disabled_at   timestamptz,
  created_at    timestamptz not null default now()
);
create index staff_merchant on staff (merchant_id);

-- Sessions : le cookie contient un jeton aléatoire, la base n'en garde que l'empreinte.
create table sessions (
  token_hash  text primary key,
  staff_id    uuid not null references staff (id) on delete cascade,
  merchant_id uuid not null references merchants (id) on delete cascade,
  csrf_token  text not null,
  user_agent  text,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null
);
create index sessions_staff on sessions (staff_id);

create table customers (
  id              uuid primary key default gen_random_uuid(),
  merchant_id     uuid not null references merchants (id) on delete cascade,
  token           text not null unique,   -- lien secret de la carte + numéro de série Apple
  code            text not null,          -- code court lu en caisse (QR ou saisie)
  auth_token      text not null,          -- jeton d'authentification Apple Wallet
  first_name      text not null,
  phone           text,
  email           text,
  marketing_optin boolean not null default false,
  points          integer not null default 0 check (points >= 0),
  updated_at      timestamptz not null default now_ms(),
  created_at      timestamptz not null default now(),
  unique (merchant_id, code)
);
create index customers_merchant_updated on customers (merchant_id, updated_at desc);

-- Historique des points : on ajoute des lignes, on n'en modifie ni n'en efface jamais.
create table transactions (
  id          bigint generated always as identity primary key,
  merchant_id uuid not null references merchants (id) on delete cascade,
  customer_id uuid not null references customers (id) on delete cascade,
  staff_id    uuid references staff (id) on delete set null,
  delta       integer not null check (delta <> 0),
  kind        text not null check (kind in ('ajout', 'recompense', 'correction')),
  note        text,
  created_at  timestamptz not null default now()
);
create index transactions_customer on transactions (customer_id, id desc);
create index transactions_merchant_day on transactions (merchant_id, created_at);

-- iPhone abonnés aux mises à jour d'une carte Apple Wallet.
create table apple_registrations (
  device_id   text not null,
  serial      text not null references customers (token) on delete cascade,
  merchant_id uuid not null references merchants (id) on delete cascade,
  push_token  text not null,
  created_at  timestamptz not null default now(),
  primary key (device_id, serial)
);
create index apple_registrations_serial on apple_registrations (serial);

-- Journal d'audit : qui a fait quoi, quand. Non modifiable par l'application.
create table audit_log (
  id          bigint generated always as identity primary key,
  merchant_id uuid references merchants (id) on delete cascade,
  staff_id    uuid,
  action      text not null,
  details     jsonb,
  ip          text,
  created_at  timestamptz not null default now()
);
create index audit_log_merchant on audit_log (merchant_id, id desc);

-- ---------------------------------------------------------------------
-- Verrous par commerce (Row-Level Security)
-- ---------------------------------------------------------------------

alter table merchants enable row level security;
create policy merchant_isolation on merchants
  using (id = app_merchant_id()) with check (id = app_merchant_id());

alter table staff enable row level security;
create policy merchant_isolation on staff
  using (merchant_id = app_merchant_id()) with check (merchant_id = app_merchant_id());

alter table sessions enable row level security;
create policy merchant_isolation on sessions
  using (merchant_id = app_merchant_id()) with check (merchant_id = app_merchant_id());

alter table customers enable row level security;
create policy merchant_isolation on customers
  using (merchant_id = app_merchant_id()) with check (merchant_id = app_merchant_id());

alter table transactions enable row level security;
create policy merchant_isolation on transactions
  using (merchant_id = app_merchant_id()) with check (merchant_id = app_merchant_id());

alter table apple_registrations enable row level security;
create policy merchant_isolation on apple_registrations
  using (merchant_id = app_merchant_id()) with check (merchant_id = app_merchant_id());

alter table audit_log enable row level security;
create policy merchant_isolation on audit_log
  using (merchant_id = app_merchant_id()) with check (merchant_id = app_merchant_id());

-- ---------------------------------------------------------------------
-- Droits du rôle applicatif (le strict nécessaire)
-- ---------------------------------------------------------------------

grant usage on schema public to akfid_app;
grant select, insert, update on merchants to akfid_app;
grant select, insert, update, delete on staff, sessions, customers, apple_registrations to akfid_app;
grant select, insert on transactions, audit_log to akfid_app;   -- ni modification ni suppression
grant usage on all sequences in schema public to akfid_app;
grant execute on function app_merchant_id() to akfid_app;
grant execute on function now_ms() to akfid_app;

-- ---------------------------------------------------------------------
-- Recherches autorisées à traverser les commerces (renvoient le minimum)
-- ---------------------------------------------------------------------

-- Connexion : retrouver un compte par e-mail.
create function auth_find_staff(p_email text)
  returns table (staff_id uuid, merchant_id uuid, password_hash text, role text, disabled boolean)
  language sql stable security definer set search_path = public
as $$
  select id, merchant_id, password_hash, role, disabled_at is not null
  from staff where email = lower(p_email)
$$;

-- Session : retrouver le compte à partir de l'empreinte du cookie.
create function auth_find_session(p_token_hash text)
  returns table (staff_id uuid, merchant_id uuid, role text, name text, csrf_token text)
  language sql stable security definer set search_path = public
as $$
  select u.id, u.merchant_id, u.role, u.name, s.csrf_token
  from sessions s join staff u on u.id = s.staff_id
  where s.token_hash = p_token_hash and s.expires_at > now() and u.disabled_at is null
$$;

-- Inscription d'un commerçant : savoir si l'e-mail est déjà pris.
create function auth_email_taken(p_email text) returns boolean
  language sql stable security definer set search_path = public
as $$ select exists (select 1 from staff where email = lower(p_email)) $$;

-- Page d'inscription client (lien de l'affiche) : retrouver le commerce.
create function find_merchant_by_slug(p_slug text) returns uuid
  language sql stable security definer set search_path = public
as $$ select id from merchants where slug = p_slug $$;

-- Carte ouverte par son lien secret : retrouver le commerce de la carte.
create function find_card_merchant(p_token text) returns uuid
  language sql stable security definer set search_path = public
as $$ select merchant_id from customers where token = p_token $$;

-- iPhone : quelles cartes de CET appareil ont changé (peuvent venir de plusieurs commerces).
create function apple_updated_serials(p_device_id text, p_since timestamptz)
  returns table (serial text, updated_at timestamptz)
  language sql stable security definer set search_path = public
as $$
  select c.token, c.updated_at
  from apple_registrations r join customers c on c.token = r.serial
  where r.device_id = p_device_id and c.updated_at > p_since
$$;

revoke all on function auth_find_staff(text), auth_find_session(text), auth_email_taken(text),
  find_merchant_by_slug(text), find_card_merchant(text), apple_updated_serials(text, timestamptz) from public;
grant execute on function auth_find_staff(text), auth_find_session(text), auth_email_taken(text),
  find_merchant_by_slug(text), find_card_merchant(text), apple_updated_serials(text, timestamptz) to akfid_app;
