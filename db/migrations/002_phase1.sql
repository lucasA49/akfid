-- =====================================================================
-- AKFID — phase 1 : plafond par vendeur, double vérification, e-mails
-- (mot de passe oublié, vérification), panel super-admin.
--
-- Les règles de 001 restent vraies : chaque commerce est enfermé dans ses
-- données, et l'application (rôle « akfid_app ») ne contourne aucun verrou.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Plafond de points : chaque gérant choisit (ou non) une limite par vendeur et par jour.
-- ---------------------------------------------------------------------
alter table merchants add column daily_cap integer check (daily_cap between 1 and 100000);

-- Un commerce ne peut plus changer lui-même son statut (essai, actif, suspendu) :
-- seul le super-admin le fait, par une fonction dédiée plus bas.
revoke insert, update on merchants from akfid_app;
grant insert (id, slug, name) on merchants to akfid_app;
grant update (name, color, text_color, reward_points, reward_label, logo, daily_cap) on merchants to akfid_app;

-- ---------------------------------------------------------------------
-- Double vérification (code à 6 chiffres d'une application d'authentification)
-- et vérification de l'adresse e-mail.
-- ---------------------------------------------------------------------
alter table staff
  add column totp_secret       text,
  add column totp_enabled_at   timestamptz,
  add column totp_last_step    bigint,      -- dernier code accepté : un code ne sert qu'une fois
  add column email_verified_at timestamptz;

-- Une session « en attente » : mot de passe correct, code à 6 chiffres pas encore saisi.
alter table sessions add column mfa_pending boolean not null default false;

-- Une session en attente ne donne accès à rien.
create or replace function auth_find_session(p_token_hash text)
  returns table (staff_id uuid, merchant_id uuid, role text, name text, csrf_token text)
  language sql stable security definer set search_path = public
as $$
  select u.id, u.merchant_id, u.role, u.name, s.csrf_token
  from sessions s join staff u on u.id = s.staff_id
  where s.token_hash = p_token_hash and s.expires_at > now() and u.disabled_at is null and not s.mfa_pending
$$;

-- Page « code à 6 chiffres » : retrouver la session en attente.
create function auth_find_pending_session(p_token_hash text)
  returns table (staff_id uuid, merchant_id uuid)
  language sql stable security definer set search_path = public
as $$
  select s.staff_id, s.merchant_id
  from sessions s join staff u on u.id = s.staff_id
  where s.token_hash = p_token_hash and s.expires_at > now() and u.disabled_at is null and s.mfa_pending
$$;

-- Liens envoyés par e-mail (mot de passe oublié, vérification de l'adresse).
-- La base ne garde que l'empreinte du lien.
create table auth_tokens (
  token_hash  text primary key,
  merchant_id uuid not null references merchants (id) on delete cascade,
  staff_id    uuid not null references staff (id) on delete cascade,
  kind        text not null check (kind in ('reinitialisation', 'verification')),
  expires_at  timestamptz not null,
  created_at  timestamptz not null default now()
);
create index auth_tokens_staff on auth_tokens (staff_id);
alter table auth_tokens enable row level security;
create policy merchant_isolation on auth_tokens
  using (merchant_id = app_merchant_id()) with check (merchant_id = app_merchant_id());
grant select, insert, delete on auth_tokens to akfid_app;

-- Lien ouvert depuis un e-mail : retrouver le compte concerné (rien d'autre).
create function auth_find_token(p_token_hash text, p_kind text)
  returns table (staff_id uuid, merchant_id uuid)
  language sql stable security definer set search_path = public
as $$
  select staff_id, merchant_id from auth_tokens
  where token_hash = p_token_hash and kind = p_kind and expires_at > now()
$$;

revoke all on function auth_find_pending_session(text), auth_find_token(text, text) from public;
grant execute on function auth_find_session(text), auth_find_pending_session(text), auth_find_token(text, text) to akfid_app;

-- ---------------------------------------------------------------------
-- Super-admin (le fondateur). Ces deux tables n'appartiennent à aucun commerce :
-- le verrou est activé SANS aucune politique, donc l'application ne peut ni les lire
-- ni les modifier directement. Tout passe par les fonctions ci-dessous, et celles qui
-- donnent accès aux données exigent une session admin valide et vérifiée par code.
-- Les comptes admin ne se créent qu'en ligne de commande (npm run admin).
-- ---------------------------------------------------------------------
create table platform_admins (
  id              uuid primary key default gen_random_uuid(),
  email           text not null unique check (email = lower(email)),
  password_hash   text not null,
  totp_secret     text,
  totp_enabled_at timestamptz,
  totp_last_step  bigint,
  created_at      timestamptz not null default now()
);
alter table platform_admins enable row level security;

create table admin_sessions (
  token_hash  text primary key,
  admin_id    uuid not null references platform_admins (id) on delete cascade,
  csrf_token  text not null,
  mfa_pending boolean not null default true,
  expires_at  timestamptz not null,
  created_at  timestamptz not null default now()
);
alter table admin_sessions enable row level security;

-- Connexion : le compte admin correspondant à l'e-mail.
create function admin_find_account(p_email text)
  returns table (admin_id uuid, password_hash text)
  language sql stable security definer set search_path = public
as $$ select id, password_hash from platform_admins where email = lower(p_email) $$;

-- Mot de passe correct : session en attente du code, valable 10 minutes.
create function admin_start_session(p_admin_id uuid, p_token_hash text, p_csrf text)
  returns void
  language sql volatile security definer set search_path = public
as $$
  delete from admin_sessions where expires_at < now();
  insert into admin_sessions (token_hash, admin_id, csrf_token, mfa_pending, expires_at)
  values (p_token_hash, p_admin_id, p_csrf, true, now() + interval '10 minutes');
$$;

-- La session (en attente ou non) et ce qu'il faut pour vérifier le code.
create function admin_find_session(p_token_hash text)
  returns table (admin_id uuid, email text, csrf_token text, mfa_pending boolean,
                 totp_secret text, totp_enabled boolean, totp_last_step bigint)
  language sql stable security definer set search_path = public
as $$
  select a.id, a.email, s.csrf_token, s.mfa_pending, a.totp_secret, a.totp_enabled_at is not null, a.totp_last_step
  from admin_sessions s join platform_admins a on a.id = s.admin_id
  where s.token_hash = p_token_hash and s.expires_at > now()
$$;

-- Première connexion : enregistre la clé de l'application d'authentification (pas encore active).
create function admin_set_totp_secret(p_token_hash text, p_secret text)
  returns void
  language sql volatile security definer set search_path = public
as $$
  update platform_admins a set totp_secret = p_secret
  from admin_sessions s
  where s.token_hash = p_token_hash and s.admin_id = a.id and s.expires_at > now() and a.totp_enabled_at is null
$$;

-- Code correct : la session devient complète pour 1 heure.
create function admin_confirm_session(p_token_hash text, p_step bigint)
  returns boolean
  language plpgsql volatile security definer set search_path = public
as $$
declare v_admin uuid;
begin
  select s.admin_id into v_admin from admin_sessions s
  where s.token_hash = p_token_hash and s.expires_at > now() and s.mfa_pending;
  if v_admin is null then return false; end if;
  update platform_admins set totp_last_step = p_step, totp_enabled_at = coalesce(totp_enabled_at, now())
  where id = v_admin and (totp_last_step is null or totp_last_step < p_step);
  if not found then return false; end if;
  update admin_sessions set mfa_pending = false, expires_at = now() + interval '1 hour' where token_hash = p_token_hash;
  insert into audit_log (merchant_id, action, details) values (null, 'admin.connexion', jsonb_build_object('admin', v_admin));
  return true;
end
$$;

create function admin_end_session(p_token_hash text)
  returns void
  language sql volatile security definer set search_path = public
as $$ delete from admin_sessions where token_hash = p_token_hash $$;

-- Garde commune : lève une erreur si la session admin n'est pas valide et vérifiée.
create function admin_require(p_token_hash text)
  returns uuid
  language plpgsql stable security definer set search_path = public
as $$
declare v_admin uuid;
begin
  select admin_id into v_admin from admin_sessions
  where token_hash = p_token_hash and expires_at > now() and not mfa_pending;
  if v_admin is null then raise exception 'session admin invalide' using errcode = '42501'; end if;
  return v_admin;
end
$$;

-- Liste des commerces, avec le strict nécessaire pour les gérer (aucune donnée de client).
create function admin_merchants(p_token_hash text)
  returns table (id uuid, name text, slug text, status text, created_at timestamptz,
                 owner_name text, owner_email text, customers int, staff int,
                 points_30d int, last_activity timestamptz)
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
    (select max(t.created_at) from transactions t where t.merchant_id = m.id)
  from merchants m
  order by m.created_at desc;
end
$$;

-- Chiffres globaux.
create function admin_stats(p_token_hash text)
  returns table (merchants int, trial int, active int, suspended int, customers int, points_7d int)
  language plpgsql stable security definer set search_path = public
as $$
begin
  perform admin_require(p_token_hash);
  return query
  select (select count(*)::int from merchants),
    (select count(*)::int from merchants where status = 'essai'),
    (select count(*)::int from merchants where status = 'actif'),
    (select count(*)::int from merchants where status = 'suspendu'),
    (select count(*)::int from customers),
    (select coalesce(sum(delta), 0)::int from transactions where delta > 0 and created_at > now() - interval '7 days');
end
$$;

-- Activer ou suspendre un commerce (une suspension déconnecte toute son équipe). Journalisé.
create function admin_set_status(p_token_hash text, p_merchant_id uuid, p_status text, p_ip text)
  returns boolean
  language plpgsql volatile security definer set search_path = public
as $$
declare v_admin uuid := admin_require(p_token_hash);
begin
  if p_status not in ('essai', 'actif', 'suspendu') then return false; end if;
  update merchants set status = p_status where id = p_merchant_id;
  if not found then return false; end if;
  if p_status = 'suspendu' then delete from sessions where merchant_id = p_merchant_id; end if;
  insert into audit_log (merchant_id, action, details, ip)
  values (p_merchant_id, 'admin.statut', jsonb_build_object('statut', p_status, 'admin', v_admin), p_ip);
  return true;
end
$$;

-- Gérant qui a perdu son téléphone : on retire sa double vérification (il la refera). Journalisé.
create function admin_reset_totp(p_token_hash text, p_merchant_id uuid, p_ip text)
  returns int
  language plpgsql volatile security definer set search_path = public
as $$
declare v_admin uuid := admin_require(p_token_hash); v_count int;
begin
  update staff set totp_secret = null, totp_enabled_at = null, totp_last_step = null
  where merchant_id = p_merchant_id and role = 'gerant';
  get diagnostics v_count = row_count;
  delete from sessions where merchant_id = p_merchant_id and staff_id in
    (select id from staff where merchant_id = p_merchant_id and role = 'gerant');
  insert into audit_log (merchant_id, action, details, ip)
  values (p_merchant_id, 'admin.reinitialisation_2fa', jsonb_build_object('admin', v_admin), p_ip);
  return v_count;
end
$$;

-- Journal d'audit de toute la plateforme (lecture seule).
create function admin_audit(p_token_hash text, p_limit int)
  returns table (created_at timestamptz, merchant_name text, action text, details jsonb, ip text)
  language plpgsql stable security definer set search_path = public
as $$
begin
  perform admin_require(p_token_hash);
  return query
  select l.created_at, m.name, l.action, l.details, l.ip
  from audit_log l left join merchants m on m.id = l.merchant_id
  order by l.id desc limit least(greatest(p_limit, 1), 500);
end
$$;

revoke all on function admin_find_account(text), admin_start_session(uuid, text, text), admin_find_session(text),
  admin_set_totp_secret(text, text), admin_confirm_session(text, bigint), admin_end_session(text),
  admin_require(text), admin_merchants(text), admin_stats(text), admin_set_status(text, uuid, text, text),
  admin_reset_totp(text, uuid, text), admin_audit(text, int) from public;
grant execute on function admin_find_account(text), admin_start_session(uuid, text, text), admin_find_session(text),
  admin_set_totp_secret(text, text), admin_confirm_session(text, bigint), admin_end_session(text),
  admin_merchants(text), admin_stats(text), admin_set_status(text, uuid, text, text),
  admin_reset_totp(text, uuid, text), admin_audit(text, int) to akfid_app;
