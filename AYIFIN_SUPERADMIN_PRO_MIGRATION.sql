-- ============================================================================
-- AYIFIN SUPERADMIN PRO — MIGRATION SQL UNIQUE, AUTONOME ET NON DESTRUCTIVE
-- Projet : AYIFIN — Ayiti Finans
-- Développeur : ING. Worvensky-Wadson PIERRE
-- Fichier : AYIFIN_SUPERADMIN_PRO_MIGRATION.sql
--
-- EXÉCUTION MANUELLE :
--   Supabase -> SQL Editor -> New query -> Coller ce fichier -> Run
--
-- GARANTIES DE SÉCURITÉ ET DE NON-RÉGRESSION :
--   1. Aucune instruction DROP TABLE, DROP COLUMN, DROP SCHEMA, TRUNCATE ou DELETE.
--   2. Aucun ALTER TABLE sur les tables existantes (entreprises, users, clients, etc.).
--   3. Aucun remplacement ni suppression des fonctions RPC existantes
--      (sa_overview, sa_apply_plan, sa_contrats_alertes, sa_suspend_expired, etc.).
--   4. Aucune modification des politiques RLS existantes.
--   5. Toutes les nouvelles structures utilisent le préfixe exclusif sa_pro_.
--   6. Script idempotent (ré-exécutable sans erreur) et transactionnel.
--
-- DÉPENDANCES VÉRIFIÉES DANS schema.sql :
--   - Extension pgcrypto (gen_random_uuid)
--   - Tables : public.entreprises(id), public.users(id), public.clients(id),
--            public.comptes(id), public.prets(id), public.audit_log, auth.users(id)
--   - Fonctions : public.is_superadmin(), public.my_role(),
--                 public.my_entreprise_id(), public._audit(...)
-- ============================================================================

begin;

-- ============================================================================
-- SECTION 1 : FONCTION TRIGGER INDÉPENDANTE (pour tables sa_pro_ uniquement)
-- ============================================================================

create or replace function public.sa_pro_set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end $$;

comment on function public.sa_pro_set_updated_at() is
  'Met à jour automatiquement updated_at sur les nouvelles tables sa_pro_*.';

-- ============================================================================
-- SECTION 2 : CENTRE DE SANTÉ DU SYSTÈME & INCIDENTS
-- ============================================================================

create table if not exists public.sa_pro_system_checks (
  id uuid primary key default gen_random_uuid(),
  check_type text not null default 'MANUEL' check (check_type in ('MANUEL', 'AUTO', 'DIAGNOSTIC_DB')),
  status text not null default 'OK' check (status in ('OK', 'DEGRADE', 'ERREUR')),
  latency_ms int not null default 0 check (latency_ms >= 0),
  details_json jsonb not null default '{}'::jsonb,
  checked_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists idx_sa_pro_checks_created on public.sa_pro_system_checks(created_at desc);

create table if not exists public.sa_pro_incidents (
  id uuid primary key default gen_random_uuid(),
  entreprise_id uuid references public.entreprises(id) on delete set null,
  titre text not null,
  severite text not null default 'MOYENNE' check (severite in ('BASSE', 'MOYENNE', 'HAUTE', 'CRITIQUE')),
  statut text not null default 'OUVERT' check (statut in ('OUVERT', 'EN_COURS', 'RESOLU', 'FERME')),
  description text,
  resolution text,
  opened_by uuid references auth.users(id) on delete set null,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_sa_pro_incidents_statut on public.sa_pro_incidents(statut, created_at desc);

-- ============================================================================
-- SECTION 3 : CENTRE DE SÉCURITÉ
-- ============================================================================

create table if not exists public.sa_pro_security_alerts (
  id uuid primary key default gen_random_uuid(),
  entreprise_id uuid references public.entreprises(id) on delete set null,
  user_id uuid references auth.users(id) on delete set null,
  titre text not null,
  categorie text not null default 'ACCES' check (categorie in ('ACCES', 'ROLE', 'CONTRAT', 'QUOTA', 'INTEGRITE', 'AUTRE')),
  niveau text not null default 'MOYEN' check (niveau in ('FAIBLE', 'MOYEN', 'ELEVE', 'CRITIQUE')),
  statut text not null default 'OUVERTE' check (statut in ('OUVERTE', 'EN_ANALYSE', 'RESOLUE', 'IGNOREE')),
  details text,
  created_by uuid references auth.users(id) on delete set null,
  resolved_by uuid references auth.users(id) on delete set null,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_sa_pro_sec_statut on public.sa_pro_security_alerts(statut, niveau, created_at desc);

-- ============================================================================
-- SECTION 4 : CENTRE DE FACTURATION ET ABONNEMENTS
-- ============================================================================

create table if not exists public.sa_pro_billing_records (
  id uuid primary key default gen_random_uuid(),
  entreprise_id uuid not null references public.entreprises(id) on delete cascade,
  reference text not null,
  plan text not null default 'STANDARD',
  periode_debut date not null default current_date,
  periode_fin date,
  montant numeric(14,2) not null check (montant >= 0),
  devise text not null default 'HTG' check (devise in ('HTG', 'USD', 'EUR')),
  statut text not null default 'EN_ATTENTE' check (statut in ('EN_ATTENTE', 'PAYE', 'EN_RETARD', 'ANNULE')),
  mode_paiement text,
  date_paiement date,
  notes text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique(reference)
);

create index if not exists idx_sa_pro_billing_ent on public.sa_pro_billing_records(entreprise_id, statut, created_at desc);

-- ============================================================================
-- SECTION 5 : CENTRE DE SUPPORT TECHNIQUE (TICKETS & MESSAGES)
-- ============================================================================

create table if not exists public.sa_pro_tickets (
  id uuid primary key default gen_random_uuid(),
  numero_ticket text not null unique,
  entreprise_id uuid references public.entreprises(id) on delete set null,
  created_by uuid references auth.users(id) on delete set null,
  assigned_to uuid references auth.users(id) on delete set null,
  sujet text not null,
  categorie text not null default 'TECHNIQUE' check (categorie in ('TECHNIQUE', 'FACTURATION', 'ACCES', 'DONNEES', 'FORMATION', 'AUTRE')),
  priorite text not null default 'NORMALE' check (priorite in ('BASSE', 'NORMALE', 'HAUTE', 'URGENTE')),
  statut text not null default 'OUVERT' check (statut in ('OUVERT', 'EN_COURS', 'EN_ATTENTE_CLIENT', 'RESOLU', 'FERME')),
  description text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_sa_pro_tickets_ent on public.sa_pro_tickets(entreprise_id, statut, created_at desc);

create table if not exists public.sa_pro_ticket_messages (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references public.sa_pro_tickets(id) on delete cascade,
  entreprise_id uuid references public.entreprises(id) on delete set null,
  sender_id uuid references auth.users(id) on delete set null,
  sender_nom text,
  sender_role text,
  message text not null,
  is_internal boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists idx_sa_pro_tmsg_ticket on public.sa_pro_ticket_messages(ticket_id, created_at asc);

-- ============================================================================
-- SECTION 6 : CENTRE D'INTÉGRATION DES INSTITUTIONS (ONBOARDING)
-- ============================================================================

create table if not exists public.sa_pro_onboarding (
  id uuid primary key default gen_random_uuid(),
  entreprise_id uuid references public.entreprises(id) on delete set null,
  nom_institution text not null,
  slogan text,
  adresse text,
  telephone text,
  email text,
  devise text not null default 'HTG' check (devise in ('HTG', 'USD', 'EUR')),
  responsable_nom text not null,
  responsable_email text not null,
  responsable_tel text,
  plan_cible text not null default 'STANDARD',
  etape text not null default 'COLLECTE' check (etape in ('COLLECTE', 'VERIFICATION', 'CONFIGURATION', 'FORMATION', 'TERMINE')),
  statut text not null default 'BROUILLON' check (statut in ('BROUILLON', 'EN_VERIFICATION', 'VALIDE', 'REJETE')),
  checklist_json jsonb not null default '{"identite_verifiee":false,"admin_prepare":false,"plan_valide":false,"conditions_acceptees":false}'::jsonb,
  notes text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_sa_pro_onb_statut on public.sa_pro_onboarding(statut, created_at desc);

create table if not exists public.sa_pro_onboarding_documents (
  id uuid primary key default gen_random_uuid(),
  onboarding_id uuid not null references public.sa_pro_onboarding(id) on delete cascade,
  type_doc text not null default 'STATUTS' check (type_doc in ('STATUTS', 'PATENTE', 'PIECE_ADMIN', 'CONTRAT', 'AUTRE')),
  titre text not null,
  statut_verif text not null default 'EN_ATTENTE' check (statut_verif in ('EN_ATTENTE', 'VALIDE', 'REFUSE')),
  commentaire text,
  verified_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists idx_sa_pro_onb_docs on public.sa_pro_onboarding_documents(onboarding_id);

-- ============================================================================
-- SECTION 7 : GESTION CENTRALISÉE DES FONCTIONNALITÉS (FEATURE FLAGS)
-- ============================================================================

create table if not exists public.sa_pro_feature_flags (
  id uuid primary key default gen_random_uuid(),
  flag_key text not null unique,
  nom text not null,
  description text,
  scope text not null default 'GLOBAL' check (scope in ('GLOBAL', 'PLAN', 'ENTREPRISE')),
  plan_cible text,
  entreprise_id uuid references public.entreprises(id) on delete cascade,
  enabled boolean not null default false,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_sa_pro_flags_scope on public.sa_pro_feature_flags(scope, enabled);

create table if not exists public.sa_pro_feature_history (
  id uuid primary key default gen_random_uuid(),
  flag_id uuid not null references public.sa_pro_feature_flags(id) on delete cascade,
  flag_key text not null,
  entreprise_id uuid references public.entreprises(id) on delete set null,
  previous_state boolean,
  new_state boolean not null,
  reason text,
  changed_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists idx_sa_pro_fhist_flag on public.sa_pro_feature_history(flag_id, created_at desc);

-- ============================================================================
-- SECTION 8 : CENTRE DE COMMUNICATION GLOBALE
-- ============================================================================

create table if not exists public.sa_pro_announcements (
  id uuid primary key default gen_random_uuid(),
  titre text not null,
  contenu text not null,
  type_message text not null default 'INFO' check (type_message in ('INFO', 'ALERTE', 'MAINTENANCE', 'FACTURATION')),
  target_scope text not null default 'ALL' check (target_scope in ('ALL', 'ACTIVE', 'PLAN', 'SPECIFIC')),
  target_plan text,
  actif boolean not null default true,
  expires_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists idx_sa_pro_ann_actif on public.sa_pro_announcements(actif, created_at desc);

create table if not exists public.sa_pro_announcement_targets (
  id uuid primary key default gen_random_uuid(),
  announcement_id uuid not null references public.sa_pro_announcements(id) on delete cascade,
  entreprise_id uuid not null references public.entreprises(id) on delete cascade,
  lu boolean not null default false,
  lu_at timestamptz,
  unique(announcement_id, entreprise_id)
);

-- ============================================================================
-- SECTION 9 : CENTRE DE CONTINUITÉ ET DE MAINTENANCE
-- ============================================================================

create table if not exists public.sa_pro_maintenance_events (
  id uuid primary key default gen_random_uuid(),
  titre text not null,
  type_event text not null default 'MAINTENANCE' check (type_event in ('MAINTENANCE', 'SAUVEGARDE_DECLAREE', 'TEST_CONTINUITE', 'PLAN_REPRISE')),
  statut text not null default 'PLANIFIE' check (statut in ('PLANIFIE', 'EN_COURS', 'TERMINE', 'ANNULE')),
  maintenance_mode boolean not null default false,
  debut_prevu timestamptz not null default now(),
  fin_prevue timestamptz,
  notes text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_sa_pro_maint_statut on public.sa_pro_maintenance_events(statut, debut_prevu desc);

-- ============================================================================
-- SECTION 10 : TRIGGERS INDÉPENDANTS SUR LES NOUVELLES TABLES
-- ============================================================================

do $$
declare
  t text;
begin
  foreach t in array array[
    'sa_pro_incidents',
    'sa_pro_security_alerts',
    'sa_pro_billing_records',
    'sa_pro_tickets',
    'sa_pro_onboarding',
    'sa_pro_feature_flags',
    'sa_pro_maintenance_events'
  ] loop
    if not exists (
      select 1 from pg_trigger
      where tgname = 'trg_' || t || '_updated_at'
        and tgrelid = ('public.' || t)::regclass
    ) then
      execute format(
        'create trigger %I before update on public.%I for each row execute function public.sa_pro_set_updated_at()',
        'trg_' || t || '_updated_at',
        t
      );
    end if;
  end loop;
end $$;

-- ============================================================================
-- SECTION 11 : NOUVELLES FONCTIONS RPC SÉCURISÉES (PRÉFIXE EXCLUSIF sa_pro_)
-- ============================================================================

-- 11.1 Tableau de bord global avancé (agrégation en lecture seule des vraies données)
create or replace function public.sa_pro_dashboard_metrics()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not is_superadmin() then
    raise exception 'Action réservée au super administrateur autorisé';
  end if;

  return jsonb_build_object(
    'entreprises_total', (select count(*) from entreprises),
    'entreprises_actives', (select count(*) from entreprises where actif = true),
    'entreprises_suspendues', (select count(*) from entreprises where actif = false),
    'entreprises_expirees', (select count(*) from entreprises where date_contrat_fin is not null and date_contrat_fin < current_date),
    'users_total', (select count(*) from users),
    'users_actifs', (select count(*) from users where actif = true),
    'clients_total', (select count(*) from clients),
    'comptes_total', (select count(*) from comptes),
    'epargne_totale', (select coalesce(sum(solde), 0) from comptes),
    'prets_actifs', (select count(*) from prets where statut in ('EN_COURS', 'RETARD')),
    'encours_prets', (select coalesce(sum(solde_restant), 0) from prets where statut in ('EN_COURS', 'RETARD')),
    'audit_total', (select count(*) from audit_log),
    'tickets_ouverts', (select count(*) from sa_pro_tickets where statut in ('OUVERT', 'EN_COURS', 'EN_ATTENTE_CLIENT')),
    'incidents_actifs', (select count(*) from sa_pro_incidents where statut in ('OUVERT', 'EN_COURS')),
    'alertes_securite_ouvertes', (select count(*) from sa_pro_security_alerts where statut in ('OUVERTE', 'EN_ANALYSE')),
    'onboarding_en_cours', (select count(*) from sa_pro_onboarding where statut in ('BROUILLON', 'EN_VERIFICATION')),
    'factures_en_attente', (select count(*) from sa_pro_billing_records where statut in ('EN_ATTENTE', 'EN_RETARD')),
    'montant_factures_impayees', (select coalesce(sum(montant), 0) from sa_pro_billing_records where statut in ('EN_ATTENTE', 'EN_RETARD')),
    'flags_actifs', (select count(*) from sa_pro_feature_flags where enabled = true),
    'annonces_actives', (select count(*) from sa_pro_announcements where actif = true and (expires_at is null or expires_at > now())),
    'maintenance_active', exists(select 1 from sa_pro_maintenance_events where statut = 'EN_COURS' and maintenance_mode = true)
  );
end $$;

-- 11.2 Diagnostic santé base de données & enregistrement d'un check réel
create or replace function public.sa_pro_health_check()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_t0 timestamptz := clock_timestamp();
  v_ms int;
  v_details jsonb;
begin
  if not is_superadmin() then
    raise exception 'Action réservée au super administrateur autorisé';
  end if;

  v_details := jsonb_build_object(
    'entreprises', (select count(*) from entreprises),
    'users', (select count(*) from users),
    'clients', (select count(*) from clients),
    'comptes', (select count(*) from comptes),
    'prets', (select count(*) from prets),
    'audit_log', (select count(*) from audit_log),
    'postgres_version', current_setting('server_version', true),
    'checked_at', now()
  );

  v_ms := greatest(1, extract(milliseconds from (clock_timestamp() - v_t0))::int);

  insert into sa_pro_system_checks(check_type, status, latency_ms, details_json, checked_by)
  values('DIAGNOSTIC_DB', 'OK', v_ms, v_details, auth.uid());

  return jsonb_build_object(
    'status', 'OK',
    'latency_ms', v_ms,
    'details', v_details
  );
end $$;

-- 11.3 Vue sécurité réelle (sans simuler les logs Auth inaccessibles)
create or replace function public.sa_pro_security_snapshot()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not is_superadmin() then
    raise exception 'Action réservée au super administrateur autorisé';
  end if;

  return jsonb_build_object(
    'users_desactives', (select count(*) from users where actif = false),
    'superadmins_actifs', (select count(*) from users where role = 'SUPERADMIN' and actif = true),
    'entreprises_suspendues', (select count(*) from entreprises where actif = false),
    'entreprises_expirees', (select count(*) from entreprises where date_contrat_fin is not null and date_contrat_fin < current_date),
    'rls_tables_sa_pro', (
      select count(*) from pg_tables
      where schemaname = 'public' and tablename like 'sa_pro_%' and rowsecurity = true
    ),
    'changements_roles_recents', coalesce((
      select jsonb_agg(to_jsonb(a) order by a.created_at desc)
      from (
        select id, entreprise_id, username, action, details, created_at
        from audit_log
        where action like 'users.%' or details ilike '%Rôle modifié%'
        order by created_at desc
        limit 25
      ) a
    ), '[]'::jsonb),
    'alertes_ouvertes', (select count(*) from sa_pro_security_alerts where statut in ('OUVERTE', 'EN_ANALYSE'))
  );
end $$;

-- 11.4 Centre d'audit global filtré (multi-entreprise, réservé SUPERADMIN)
create or replace function public.sa_pro_global_audit(
  p_limit int default 250,
  p_entreprise uuid default null,
  p_query text default null,
  p_date_start date default null,
  p_date_end date default null
)
returns setof public.audit_log
language sql
stable
security definer
set search_path = public
as $$
  select a.*
  from audit_log a
  where is_superadmin()
    and (p_entreprise is null or a.entreprise_id = p_entreprise)
    and (p_date_start is null or a.created_at::date >= p_date_start)
    and (p_date_end is null or a.created_at::date <= p_date_end)
    and (
      nullif(btrim(coalesce(p_query, '')), '') is null
      or coalesce(a.username, '') ilike '%' || btrim(p_query) || '%'
      or coalesce(a.action, '') ilike '%' || btrim(p_query) || '%'
      or coalesce(a.details, '') ilike '%' || btrim(p_query) || '%'
      or coalesce(a.table_name, '') ilike '%' || btrim(p_query) || '%'
    )
  order by a.created_at desc
  limit least(greatest(coalesce(p_limit, 250), 1), 1000)
$$;

-- 11.5 Lecture des annonces & maintenance actives pour l'entreprise connectée
create or replace function public.sa_pro_active_notices()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_ent uuid := my_entreprise_id();
  v_plan text;
  v_actif boolean;
begin
  if auth.uid() is null then
    return jsonb_build_object('announcements', '[]'::jsonb, 'maintenance', null);
  end if;

  if v_ent is not null then
    select plan, actif into v_plan, v_actif from entreprises where id = v_ent;
  end if;

  return jsonb_build_object(
    'announcements', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', a.id,
        'titre', a.titre,
        'contenu', a.contenu,
        'type_message', a.type_message,
        'created_at', a.created_at
      ) order by a.created_at desc)
      from sa_pro_announcements a
      where a.actif = true
        and (a.expires_at is null or a.expires_at > now())
        and (
          is_superadmin()
          or a.target_scope = 'ALL'
          or (a.target_scope = 'ACTIVE' and coalesce(v_actif, false) = true)
          or (a.target_scope = 'PLAN' and a.target_plan = v_plan)
          or (a.target_scope = 'SPECIFIC' and exists(
            select 1 from sa_pro_announcement_targets t
            where t.announcement_id = a.id and t.entreprise_id = v_ent
          ))
        )
    ), '[]'::jsonb),
    'maintenance', (
      select jsonb_build_object(
        'id', m.id,
        'titre', m.titre,
        'notes', m.notes,
        'debut_prevu', m.debut_prevu,
        'fin_prevue', m.fin_prevue
      )
      from sa_pro_maintenance_events m
      where m.statut = 'EN_COURS' and m.maintenance_mode = true
      order by m.debut_prevu desc
      limit 1
    )
  );
end $$;

-- ============================================================================
-- SECTION 12 : ROW LEVEL SECURITY STRICT SUR TOUTES LES NOUVELLES TABLES
-- ============================================================================

alter table public.sa_pro_system_checks enable row level security;
alter table public.sa_pro_incidents enable row level security;
alter table public.sa_pro_security_alerts enable row level security;
alter table public.sa_pro_billing_records enable row level security;
alter table public.sa_pro_tickets enable row level security;
alter table public.sa_pro_ticket_messages enable row level security;
alter table public.sa_pro_onboarding enable row level security;
alter table public.sa_pro_onboarding_documents enable row level security;
alter table public.sa_pro_feature_flags enable row level security;
alter table public.sa_pro_feature_history enable row level security;
alter table public.sa_pro_announcements enable row level security;
alter table public.sa_pro_announcement_targets enable row level security;
alter table public.sa_pro_maintenance_events enable row level security;

-- Politiques créées de façon idempotente sans DROP POLICY
do $$
begin
  -- Tables exclusivement SUPERADMIN (aucun accès aux institutions)
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='sa_pro_system_checks' and policyname='sapro_checks_all') then
    create policy sapro_checks_all on public.sa_pro_system_checks for all using (is_superadmin()) with check (is_superadmin());
  end if;

  if not exists (select 1 from pg_policies where schemaname='public' and tablename='sa_pro_incidents' and policyname='sapro_inc_all') then
    create policy sapro_inc_all on public.sa_pro_incidents for all using (is_superadmin()) with check (is_superadmin());
  end if;

  if not exists (select 1 from pg_policies where schemaname='public' and tablename='sa_pro_security_alerts' and policyname='sapro_sec_all') then
    create policy sapro_sec_all on public.sa_pro_security_alerts for all using (is_superadmin()) with check (is_superadmin());
  end if;

  if not exists (select 1 from pg_policies where schemaname='public' and tablename='sa_pro_billing_records' and policyname='sapro_bill_all') then
    create policy sapro_bill_all on public.sa_pro_billing_records for all using (is_superadmin()) with check (is_superadmin());
  end if;

  if not exists (select 1 from pg_policies where schemaname='public' and tablename='sa_pro_onboarding' and policyname='sapro_onb_all') then
    create policy sapro_onb_all on public.sa_pro_onboarding for all using (is_superadmin()) with check (is_superadmin());
  end if;

  if not exists (select 1 from pg_policies where schemaname='public' and tablename='sa_pro_onboarding_documents' and policyname='sapro_onbdoc_all') then
    create policy sapro_onbdoc_all on public.sa_pro_onboarding_documents for all using (is_superadmin()) with check (is_superadmin());
  end if;

  if not exists (select 1 from pg_policies where schemaname='public' and tablename='sa_pro_feature_history' and policyname='sapro_fhist_all') then
    create policy sapro_fhist_all on public.sa_pro_feature_history for all using (is_superadmin()) with check (is_superadmin());
  end if;

  -- Feature flags : écriture SUPERADMIN uniquement ; lecture SUPERADMIN ou portée applicable à l'entreprise
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='sa_pro_feature_flags' and policyname='sapro_flags_sa') then
    create policy sapro_flags_sa on public.sa_pro_feature_flags for all using (is_superadmin()) with check (is_superadmin());
  end if;
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='sa_pro_feature_flags' and policyname='sapro_flags_tenant_sel') then
    create policy sapro_flags_tenant_sel on public.sa_pro_feature_flags for select
      using (scope = 'GLOBAL' or entreprise_id = (select my_entreprise_id()));
  end if;

  -- Tickets support : SUPERADMIN total ; ADMIN d'une entreprise isolé sur sa propre entreprise
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='sa_pro_tickets' and policyname='sapro_tkt_sa') then
    create policy sapro_tkt_sa on public.sa_pro_tickets for all using (is_superadmin()) with check (is_superadmin());
  end if;
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='sa_pro_tickets' and policyname='sapro_tkt_admin_sel') then
    create policy sapro_tkt_admin_sel on public.sa_pro_tickets for select
      using (entreprise_id = (select my_entreprise_id()) and (select my_role()) = 'ADMIN');
  end if;
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='sa_pro_tickets' and policyname='sapro_tkt_admin_ins') then
    create policy sapro_tkt_admin_ins on public.sa_pro_tickets for insert
      with check (entreprise_id = (select my_entreprise_id()) and (select my_role()) = 'ADMIN' and created_by = auth.uid());
  end if;

  -- Messages de tickets : SUPERADMIN total ; ADMIN lecture non interne & insertion sur son entreprise
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='sa_pro_ticket_messages' and policyname='sapro_tmsg_sa') then
    create policy sapro_tmsg_sa on public.sa_pro_ticket_messages for all using (is_superadmin()) with check (is_superadmin());
  end if;
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='sa_pro_ticket_messages' and policyname='sapro_tmsg_admin_sel') then
    create policy sapro_tmsg_admin_sel on public.sa_pro_ticket_messages for select
      using (not is_internal and entreprise_id = (select my_entreprise_id()) and (select my_role()) = 'ADMIN');
  end if;
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='sa_pro_ticket_messages' and policyname='sapro_tmsg_admin_ins') then
    create policy sapro_tmsg_admin_ins on public.sa_pro_ticket_messages for insert
      with check (not is_internal and entreprise_id = (select my_entreprise_id()) and (select my_role()) = 'ADMIN' and sender_id = auth.uid());
  end if;

  -- Annonces & cibles : gestion SUPERADMIN uniquement
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='sa_pro_announcements' and policyname='sapro_ann_sa') then
    create policy sapro_ann_sa on public.sa_pro_announcements for all using (is_superadmin()) with check (is_superadmin());
  end if;
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='sa_pro_announcement_targets' and policyname='sapro_anntgt_sa') then
    create policy sapro_anntgt_sa on public.sa_pro_announcement_targets for all using (is_superadmin()) with check (is_superadmin());
  end if;
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='sa_pro_announcement_targets' and policyname='sapro_anntgt_ent_sel') then
    create policy sapro_anntgt_ent_sel on public.sa_pro_announcement_targets for select
      using (entreprise_id = (select my_entreprise_id()));
  end if;

  -- Maintenance : écriture SUPERADMIN uniquement
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='sa_pro_maintenance_events' and policyname='sapro_maint_sa') then
    create policy sapro_maint_sa on public.sa_pro_maintenance_events for all using (is_superadmin()) with check (is_superadmin());
  end if;
end $$;

-- ============================================================================
-- SECTION 13 : PERMISSIONS EXPLICITES (AUCUN DROIT POUR anon)
-- ============================================================================

revoke all on
  public.sa_pro_system_checks,
  public.sa_pro_incidents,
  public.sa_pro_security_alerts,
  public.sa_pro_billing_records,
  public.sa_pro_tickets,
  public.sa_pro_ticket_messages,
  public.sa_pro_onboarding,
  public.sa_pro_onboarding_documents,
  public.sa_pro_feature_flags,
  public.sa_pro_feature_history,
  public.sa_pro_announcements,
  public.sa_pro_announcement_targets,
  public.sa_pro_maintenance_events
from public, anon;

grant select, insert, update, delete on
  public.sa_pro_system_checks,
  public.sa_pro_incidents,
  public.sa_pro_security_alerts,
  public.sa_pro_billing_records,
  public.sa_pro_tickets,
  public.sa_pro_ticket_messages,
  public.sa_pro_onboarding,
  public.sa_pro_onboarding_documents,
  public.sa_pro_feature_flags,
  public.sa_pro_feature_history,
  public.sa_pro_announcements,
  public.sa_pro_announcement_targets,
  public.sa_pro_maintenance_events
to authenticated;

revoke all on function
  public.sa_pro_set_updated_at(),
  public.sa_pro_dashboard_metrics(),
  public.sa_pro_health_check(),
  public.sa_pro_security_snapshot(),
  public.sa_pro_global_audit(int, uuid, text, date, date),
  public.sa_pro_active_notices()
from public, anon;

grant execute on function
  public.sa_pro_dashboard_metrics(),
  public.sa_pro_health_check(),
  public.sa_pro_security_snapshot(),
  public.sa_pro_global_audit(int, uuid, text, date, date),
  public.sa_pro_active_notices()
to authenticated;

commit;

-- ============================================================================
-- SECTION 14 : VÉRIFICATIONS FINALES (EXÉCUTER APRÈS LE COMMIT CI-DESSUS)
-- ============================================================================
-- 1) Vérifier les 13 nouvelles tables sa_pro_* et l'activation de RLS :
--    select tablename, rowsecurity
--    from pg_tables
--    where schemaname = 'public' and tablename like 'sa_pro_%'
--    order by tablename;
--
-- 2) Vérifier les index créés :
--    select tablename, indexname
--    from pg_indexes
--    where schemaname = 'public' and tablename like 'sa_pro_%'
--    order by tablename, indexname;
--
-- 3) Vérifier les nouvelles fonctions sa_pro_* :
--    select routine_name, security_type
--    from information_schema.routines
--    where routine_schema = 'public' and routine_name like 'sa_pro_%'
--    order by routine_name;
--
-- 4) Vérifier les politiques RLS sur les nouvelles tables :
--    select tablename, policyname, cmd
--    from pg_policies
--    where schemaname = 'public' and tablename like 'sa_pro_%'
--    order by tablename, policyname;
