-- ============================================================================
-- AYIFIN — CENTRE DE SURVEILLANCE ET SÉCURITÉ SUPABASE AUTH (SUPERADMIN)
-- Projet : AYIFIN — Ayiti Finans
-- Développeur : ING. Worvensky-Wadson PIERRE
-- Fichier : AYIFIN_AUTH_SECURITY_MIGRATION.sql
--
-- EXÉCUTION MANUELLE :
--   Supabase -> SQL Editor -> New query -> Coller ce fichier -> Run
--
-- GARANTIES STRICTES DE SÉCURITÉ ET DE NON-RÉGRESSION :
--   1. Aucune suppression de table, colonne, fonction, trigger ou politique existante.
--   2. Aucune modification des tables, triggers, RPC ou politiques RLS existantes.
--   3. Aucune réinitialisation ni modification des données existantes.
--   4. Préfixe exclusif sa_pro_auth_* pour toutes les nouvelles structures.
--   5. Aucune conservation de mots de passe ou de jetons (access/refresh tokens).
--   6. Politiques RLS strictes : consultation globale réservée à is_superadmin().
--   7. Script additif, idempotent et transactionnel.
--
-- DÉPENDANCES VÉRIFIÉES DANS schema.sql :
--   - Extension pgcrypto (gen_random_uuid)
--   - Tables : public.entreprises(id), public.users(id), public.audit_log, auth.users(id)
--   - Fonctions : public.is_superadmin(), public._audit(...)
-- ============================================================================

begin;

-- ============================================================================
-- SECTION 1 : PARAMÈTRES DE SÉCURITÉ AUTH & RÈGLES DE DÉTECTION
-- ============================================================================

create table if not exists public.sa_pro_auth_settings (
  id text primary key default 'default' check (id = 'default'),
  session_idle_minutes int not null default 30 check (session_idle_minutes between 5 and 1440),
  session_max_hours int not null default 24 check (session_max_hours between 1 and 720),
  failed_attempts_threshold int not null default 5 check (failed_attempts_threshold between 2 and 50),
  failed_window_minutes int not null default 15 check (failed_window_minutes between 1 and 1440),
  multi_account_ip_threshold int not null default 3 check (multi_account_ip_threshold between 2 and 100),
  alert_new_ip boolean not null default true,
  alert_multi_session boolean not null default true,
  retention_jours int not null default 90 check (retention_jours between 7 and 3650),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

insert into public.sa_pro_auth_settings (id)
values ('default')
on conflict (id) do nothing;

-- ============================================================================
-- SECTION 2 : JOURNAL DES CONNEXIONS ET ÉVÉNEMENTS AUTH
-- (Ne stocke JAMAIS de mot de passe, access_token ou refresh_token)
-- ============================================================================

create table if not exists public.sa_pro_auth_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  entreprise_id uuid references public.entreprises(id) on delete set null,
  session_id uuid,
  event_type text not null check (event_type in (
    'CONNEXION_REUSSIE',
    'CONNEXION_ECHOUEE',
    'DECONNEXION',
    'RENOUVELLEMENT_SESSION',
    'CHANGEMENT_MDP',
    'SESSION_REVOQUEE',
    'BLOCAGE_AUTH_ADMIN',
    'DEBLOCAGE_AUTH_ADMIN',
    'CONSULTATION_ADMIN',
    'EXPORT_SECURITE'
  )),
  success boolean not null default false,
  email_masked text,
  email_hash text,
  user_nom text,
  user_role text,
  ip_address text,
  ip_source text not null default 'SERVER_HEADER',
  user_agent text,
  browser text,
  os text,
  device_type text check (device_type in ('DESKTOP', 'MOBILE', 'TABLET', 'BOT', 'INCONNU')),
  failure_reason text,
  verification_source text not null default 'EDGE_FUNCTION' check (verification_source in ('EDGE_FUNCTION', 'CLIENT_OBSERVED', 'SUPABASE_ADMIN')),
  metadata_json jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_sa_auth_logs_created on public.sa_pro_auth_logs(created_at desc);
create index if not exists idx_sa_auth_logs_user on public.sa_pro_auth_logs(user_id, created_at desc);
create index if not exists idx_sa_auth_logs_ent on public.sa_pro_auth_logs(entreprise_id, created_at desc);
create index if not exists idx_sa_auth_logs_event on public.sa_pro_auth_logs(event_type, success, created_at desc);
create index if not exists idx_sa_auth_logs_ip on public.sa_pro_auth_logs(ip_address, created_at desc);
create index if not exists idx_sa_auth_logs_email_hash on public.sa_pro_auth_logs(email_hash, created_at desc);

-- ============================================================================
-- SECTION 3 : SESSIONS OBSERVÉES & SUIVI D'ACTIVITÉ AYIFIN
-- ============================================================================

create table if not exists public.sa_pro_auth_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  entreprise_id uuid references public.entreprises(id) on delete set null,
  user_nom text,
  user_email text,
  user_role text,
  ip_address text,
  user_agent text,
  browser text,
  os text,
  device_type text not null default 'INCONNU' check (device_type in ('DESKTOP', 'MOBILE', 'TABLET', 'BOT', 'INCONNU')),
  statut text not null default 'ACTIVE' check (statut in ('ACTIVE', 'INACTIVE', 'EXPIREE', 'DECONNECTEE', 'REVOQUEE', 'INCONNU')),
  verification_level text not null default 'OBSERVEE_AYIFIN' check (verification_level in ('OBSERVEE_AYIFIN', 'VERIFIEE_EDGE', 'NON_CONFIRMEE')),
  started_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  ended_at timestamptz,
  revoked_by uuid references auth.users(id) on delete set null,
  revoked_reason text,
  created_at timestamptz not null default now()
);

create index if not exists idx_sa_auth_sess_user on public.sa_pro_auth_sessions(user_id, statut, last_seen_at desc);
create index if not exists idx_sa_auth_sess_ent on public.sa_pro_auth_sessions(entreprise_id, statut, last_seen_at desc);
create index if not exists idx_sa_auth_sess_statut on public.sa_pro_auth_sessions(statut, last_seen_at desc);

-- ============================================================================
-- SECTION 4 : ALERTES DE SÉCURITÉ AUTH & ACTIVITÉS SUSPECTES
-- ============================================================================

create table if not exists public.sa_pro_auth_alerts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  entreprise_id uuid references public.entreprises(id) on delete set null,
  session_id uuid references public.sa_pro_auth_sessions(id) on delete set null,
  rule_code text not null check (rule_code in (
    'ECHECS_SUCCESSIFS',
    'MULTI_COMPTES_MEME_IP',
    'NOUVELLE_IP',
    'MULTI_SESSIONS',
    'COMPTE_INEXISTANT_REPETE',
    'ACTIVITE_INHABITUELLE',
    'MANUEL'
  )),
  severite text not null default 'MOYENNE' check (severite in ('FAIBLE', 'MOYENNE', 'ELEVEE', 'CRITIQUE')),
  statut text not null default 'OUVERTE' check (statut in ('OUVERTE', 'EN_ANALYSE', 'RESOLUE', 'IGNOREE')),
  titre text not null,
  details text,
  ip_address text,
  email_masked text,
  occurrence_count int not null default 1 check (occurrence_count >= 1),
  resolved_by uuid references auth.users(id) on delete set null,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_sa_auth_alerts_statut on public.sa_pro_auth_alerts(statut, severite, created_at desc);
create index if not exists idx_sa_auth_alerts_user on public.sa_pro_auth_alerts(user_id, created_at desc);

-- ============================================================================
-- SECTION 5 : FONCTION TRIGGER INDÉPENDANTE (sa_pro_auth_*)
-- ============================================================================

create or replace function public.sa_pro_auth_touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end $$;

do $$
begin
  if not exists (
    select 1 from pg_trigger
    where tgname = 'trg_sa_pro_auth_alerts_updated'
      and tgrelid = 'public.sa_pro_auth_alerts'::regclass
  ) then
    create trigger trg_sa_pro_auth_alerts_updated
      before update on public.sa_pro_auth_alerts
      for each row execute function public.sa_pro_auth_touch_updated_at();
  end if;

  if not exists (
    select 1 from pg_trigger
    where tgname = 'trg_sa_pro_auth_settings_updated'
      and tgrelid = 'public.sa_pro_auth_settings'::regclass
  ) then
    create trigger trg_sa_pro_auth_settings_updated
      before update on public.sa_pro_auth_settings
      for each row execute function public.sa_pro_auth_touch_updated_at();
  end if;
end $$;

-- ============================================================================
-- SECTION 6 : FONCTIONS UTILITAIRES SÉCURISÉES (PRÉFIXE sa_pro_auth_*)
-- ============================================================================

-- Vérifie si la session suivie du caller est toujours valide (utilisé par le client / Edge)
create or replace function public.sa_pro_auth_my_session_status(p_session_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_row public.sa_pro_auth_sessions%rowtype;
begin
  if auth.uid() is null or p_session_id is null then
    return jsonb_build_object('found', false, 'statut', 'INCONNU');
  end if;

  select * into v_row
  from public.sa_pro_auth_sessions
  where id = p_session_id and user_id = auth.uid();

  if v_row.id is null then
    return jsonb_build_object('found', false, 'statut', 'INCONNU');
  end if;

  return jsonb_build_object(
    'found', true,
    'id', v_row.id,
    'statut', v_row.statut,
    'revoked_reason', v_row.revoked_reason,
    'last_seen_at', v_row.last_seen_at
  );
end $$;

-- Purge manuelle contrôlée des journaux expirés selon retention_jours (jamais lancée à la migration)
create or replace function public.sa_pro_auth_purge_expired()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ret int := 90;
  v_cutoff timestamptz;
  v_logs_del int := 0;
  v_sess_del int := 0;
begin
  if not is_superadmin() then
    raise exception 'Action réservée au super administrateur autorisé';
  end if;

  select coalesce(retention_jours, 90) into v_ret
  from public.sa_pro_auth_settings
  where id = 'default';

  v_cutoff := now() - make_interval(days => greatest(7, v_ret));

  delete from public.sa_pro_auth_logs
  where created_at < v_cutoff;
  get diagnostics v_logs_del = row_count;

  delete from public.sa_pro_auth_sessions
  where statut in ('EXPIREE', 'DECONNECTEE', 'REVOQUEE')
    and coalesce(ended_at, last_seen_at) < v_cutoff;
  get diagnostics v_sess_del = row_count;

  perform _audit(
    null,
    'sa_pro_auth.PURGE',
    'sa_pro_auth_logs',
    null,
    format('Purge sécurité Auth (>%s jours) : %s log(s), %s session(s) archivée(s)', v_ret, v_logs_del, v_sess_del)
  );

  return jsonb_build_object(
    'retention_jours', v_ret,
    'logs_deleted', v_logs_del,
    'sessions_deleted', v_sess_del
  );
end $$;

-- ============================================================================
-- SECTION 7 : ROW LEVEL SECURITY STRICT (ACCÈS GLOBAL EXCLUSIF SUPERADMIN)
-- ============================================================================

alter table public.sa_pro_auth_settings enable row level security;
alter table public.sa_pro_auth_logs enable row level security;
alter table public.sa_pro_auth_sessions enable row level security;
alter table public.sa_pro_auth_alerts enable row level security;

do $$
begin
  -- Paramètres : SUPERADMIN uniquement
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='sa_pro_auth_settings' and policyname='sapro_auth_settings_sa') then
    create policy sapro_auth_settings_sa on public.sa_pro_auth_settings
      for all using (is_superadmin()) with check (is_superadmin());
  end if;

  -- Journaux Auth : consultation/administration exclusivement SUPERADMIN (écriture côté Edge service_role)
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='sa_pro_auth_logs' and policyname='sapro_auth_logs_sa') then
    create policy sapro_auth_logs_sa on public.sa_pro_auth_logs
      for select using (is_superadmin());
  end if;

  -- Sessions observées : SUPERADMIN voit tout ; un utilisateur authentifié peut lire uniquement sa propre session pour contrôle de révocation
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='sa_pro_auth_sessions' and policyname='sapro_auth_sess_sa') then
    create policy sapro_auth_sess_sa on public.sa_pro_auth_sessions
      for all using (is_superadmin()) with check (is_superadmin());
  end if;
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='sa_pro_auth_sessions' and policyname='sapro_auth_sess_own_sel') then
    create policy sapro_auth_sess_own_sel on public.sa_pro_auth_sessions
      for select using (user_id = auth.uid());
  end if;

  -- Alertes de sécurité Auth : exclusivement SUPERADMIN
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='sa_pro_auth_alerts' and policyname='sapro_auth_alerts_sa') then
    create policy sapro_auth_alerts_sa on public.sa_pro_auth_alerts
      for all using (is_superadmin()) with check (is_superadmin());
  end if;
end $$;

-- ============================================================================
-- SECTION 8 : PERMISSIONS EXPLICITES (AUCUN ACCÈS POUR public / anon)
-- ============================================================================

revoke all on
  public.sa_pro_auth_settings,
  public.sa_pro_auth_logs,
  public.sa_pro_auth_sessions,
  public.sa_pro_auth_alerts
from public, anon;

grant select, update on public.sa_pro_auth_settings to authenticated;
grant select on public.sa_pro_auth_logs to authenticated;
grant select, update on public.sa_pro_auth_sessions to authenticated;
grant select, update on public.sa_pro_auth_alerts to authenticated;

grant usage on schema public to service_role;
grant select, insert, update, delete on
  public.sa_pro_auth_settings,
  public.sa_pro_auth_logs,
  public.sa_pro_auth_sessions,
  public.sa_pro_auth_alerts
to service_role;
grant select, update on public.users to service_role;
grant insert on public.audit_log to service_role;

revoke all on function
  public.sa_pro_auth_touch_updated_at(),
  public.sa_pro_auth_my_session_status(uuid),
  public.sa_pro_auth_purge_expired()
from public, anon;

grant execute on function
  public.sa_pro_auth_my_session_status(uuid),
  public.sa_pro_auth_purge_expired()
to authenticated;

commit;

-- ============================================================================
-- SECTION 9 : REQUÊTES DE CONTRÔLE APRÈS MIGRATION
-- ============================================================================
-- 1) Vérifier les 4 tables et l'activation du RLS :
--    select tablename, rowsecurity
--    from pg_tables
--    where schemaname = 'public' and tablename like 'sa_pro_auth_%'
--    order by tablename;
--
-- 2) Vérifier les politiques RLS :
--    select tablename, policyname, cmd
--    from pg_policies
--    where schemaname = 'public' and tablename like 'sa_pro_auth_%'
--    order by tablename, policyname;
--
-- 3) Vérifier les paramètres initiaux :
--    select * from public.sa_pro_auth_settings;
