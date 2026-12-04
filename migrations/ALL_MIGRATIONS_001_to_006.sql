-- ============================================================================
-- AYIFIN 8.0 — MIGRATION CONSOLIDÉE 001 À 006 (NON DESTRUCTIVE & IDEMPOTENTE)
-- Auteur : ING. Worvensky-Wadson PIERRE
-- Exécution : Copier tout ce fichier -> Supabase -> SQL Editor -> New query -> Run
-- ⚠️ Ne supprime aucune table, aucun client, compte, dépôt, retrait ou crédit.
-- ⚠️ Peut être exécuté en une seule fois sur une base AYIFIN v4.2 existante,
--    et peut même être ré-exécuté sans risque.
-- ============================================================================

begin;

-- ============================================================================
-- ÉTAPE 1/6 — Audit, alignement RLS (CAISSIER), garde-fou comptes & RPC sa_*
-- ============================================================================

-- 1.1 Alignement RLS clients : ADMIN, AGENT et CAISSIER peuvent créer/modifier (suppression ADMIN uniquement)
drop policy if exists clients_ins on public.clients;
create policy clients_ins on public.clients for insert
  with check (entreprise_id = (select my_entreprise_id()) and (select my_role()) in ('ADMIN','AGENT','CAISSIER'));

drop policy if exists clients_upd on public.clients;
create policy clients_upd on public.clients for update
  using (entreprise_id = (select my_entreprise_id()) and (select my_role()) in ('ADMIN','AGENT','CAISSIER'))
  with check (entreprise_id = (select my_entreprise_id()));

-- 1.2 Garde-fou sur comptes : ADMIN peut suspendre/réactiver sans jamais modifier solde ni numero_compte_interne
create or replace function public.trg_comptes_guard() returns trigger language plpgsql as $$
begin
  if auth.uid() is null or is_superadmin() then return new; end if;
  new.solde := old.solde;
  new.numero_compte_interne := old.numero_compte_interne;
  new.client_id := old.client_id;
  new.entreprise_id := old.entreprise_id;
  return new;
end $$;

drop trigger if exists comptes_guard on public.comptes;
create trigger comptes_guard before update on public.comptes for each row execute function public.trg_comptes_guard();

drop policy if exists comptes_upd_admin on public.comptes;
create policy comptes_upd_admin on public.comptes for update
  using (entreprise_id = (select my_entreprise_id()) and (select my_role()) = 'ADMIN')
  with check (entreprise_id = (select my_entreprise_id()));

-- 1.3 Colonnes contrat sur entreprises + historique contrats
alter table public.entreprises add column if not exists prix_contrat numeric(14,2) default 0;
alter table public.entreprises add column if not exists duree_mois int default 3;

create table if not exists public.contrats_historique (
  id uuid primary key default gen_random_uuid(),
  entreprise_id uuid not null references public.entreprises(id) on delete cascade,
  plan text not null,
  duree_mois int not null,
  prix numeric(14,2) not null default 0,
  date_debut date not null default current_date,
  date_fin date,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);

alter table public.contrats_historique enable row level security;
drop policy if exists ch_sel on public.contrats_historique;
create policy ch_sel on public.contrats_historique for select using (is_superadmin());

-- 1.4 Fonctions SUPERADMIN (idempotentes)
create or replace function public.sa_delete_entreprise(p_id uuid) returns void
language plpgsql security definer set search_path=public as $$
begin
  if not is_superadmin() then raise exception 'Réservé au super administrateur'; end if;
  delete from entreprises where id = p_id;
end $$;

create or replace function public.sa_apply_plan(p_entreprise uuid, p_plan text, p_duree_mois int default null, p_prix numeric default null, p_max_users int default null)
returns void language plpgsql security definer set search_path=public as $$
declare v_d int; v_p numeric; v_m int; v_start date := current_date; v_end date;
begin
  if not is_superadmin() then raise exception 'Réservé au super administrateur'; end if;
  if p_plan = 'STANDARD' then v_d := 3; v_p := 4500; v_m := 3;
  elsif p_plan = 'PRO' then v_d := 6; v_p := 15000; v_m := 8;
  elsif p_plan = 'PREMIUM' then v_d := 12; v_p := 48000; v_m := 20;
  else v_d := greatest(1, coalesce(p_duree_mois, 3)); v_p := greatest(0, coalesce(p_prix, 0)); v_m := greatest(1, coalesce(p_max_users, 10));
  end if;
  v_end := (v_start + (v_d::text || ' month')::interval)::date;
  update entreprises set plan = p_plan, duree_mois = v_d, prix_contrat = v_p, max_users = v_m,
    date_contrat_debut = v_start, date_contrat_fin = v_end, actif = true where id = p_entreprise;
  insert into contrats_historique(entreprise_id, plan, duree_mois, prix, date_debut, date_fin, created_by)
  values(p_entreprise, p_plan, v_d, v_p, v_start, v_end, auth.uid());
  perform _audit(p_entreprise, 'entreprises.PLAN', 'entreprises', p_entreprise, 'Plan appliqué : ' || p_plan || ' (' || v_d || ' mois)');
end $$;

create or replace function public.sa_contrats_alertes() returns table(entreprise_id uuid, nom text, plan text, date_fin date, jours_restants int, niveau_alerte text)
language sql stable security definer set search_path=public as $$
  select e.id, e.nom, e.plan, e.date_contrat_fin,
    (e.date_contrat_fin - current_date)::int as jours_restants,
    case when e.date_contrat_fin < current_date then 'EXPIRE'
         when e.date_contrat_fin <= current_date + 7 then 'URGENT'
         when e.date_contrat_fin <= current_date + 30 then 'BIENTOT'
         else 'OK' end
  from entreprises e where is_superadmin() and e.date_contrat_fin is not null order by e.date_contrat_fin asc $$;

create or replace function public.sa_suspend_expired() returns int
language plpgsql security definer set search_path=public as $$
declare n int;
begin
  if not is_superadmin() then raise exception 'Réservé au super administrateur'; end if;
  update entreprises set actif = false where actif = true and date_contrat_fin is not null and date_contrat_fin < current_date;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function public.sa_contrat_historique(p_entreprise uuid) returns setof public.contrats_historique
language sql stable security definer set search_path=public as $$
  select * from contrats_historique where is_superadmin() and entreprise_id = p_entreprise order by created_at desc $$;

grant execute on function public.sa_delete_entreprise(uuid), public.sa_apply_plan(uuid,text,int,numeric,int), public.sa_contrats_alertes(), public.sa_suspend_expired(), public.sa_contrat_historique(uuid) to authenticated;

-- ============================================================================
-- ÉTAPE 2/6 — Enrichissement clients, épargne programmée, crédits & entreprise
-- ============================================================================

alter table public.clients add column if not exists numero_client text;
alter table public.clients add column if not exists employeur text;
alter table public.clients add column if not exists personne_reference text;
alter table public.clients add column if not exists contact_urgence text;
alter table public.clients add column if not exists photo_url text;
alter table public.clients add column if not exists updated_at timestamptz default now();

create index if not exists idx_clients_numero on public.clients(entreprise_id, numero_client);

alter table public.comptes add column if not exists categorie text not null default 'ORDINAIRE';
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'comptes_categorie_chk' and conrelid = 'public.comptes'::regclass
  ) then
    alter table public.comptes
      add constraint comptes_categorie_chk
      check (categorie in ('ORDINAIRE','PROGRAMMEE','OBJECTIF','TERME'));
  end if;
end $$;
alter table public.comptes add column if not exists objectif_montant numeric(14,2);
alter table public.comptes add column if not exists objectif_date date;
alter table public.comptes add column if not exists frequence text;

alter table public.prets add column if not exists revenus_mensuels numeric(14,2);
alter table public.prets add column if not exists charges_mensuelles numeric(14,2);
alter table public.prets add column if not exists motif_credit text;
alter table public.prets add column if not exists commentaire_agent text;

alter table public.entreprises add column if not exists settings_json jsonb not null default '{}'::jsonb;
alter table public.entreprises add column if not exists signature_url text;
alter table public.entreprises add column if not exists cachet_url text;

-- ============================================================================
-- ÉTAPE 3/6 — Stockage privé sécurisé des pièces clients (client-docs)
-- ============================================================================

insert into storage.buckets(id, name, public)
values('client-docs', 'client-docs', false)
on conflict (id) do update set public = false;

drop policy if exists client_docs_read on storage.objects;
create policy client_docs_read on storage.objects for select to authenticated
  using (bucket_id = 'client-docs' and ((storage.foldername(name))[1] = (select my_entreprise_id())::text or is_superadmin()));

drop policy if exists client_docs_ins on storage.objects;
create policy client_docs_ins on storage.objects for insert to authenticated
  with check (bucket_id = 'client-docs' and (storage.foldername(name))[1] = (select my_entreprise_id())::text and (select my_role()) in ('ADMIN','AGENT','CAISSIER'));

drop policy if exists client_docs_del on storage.objects;
create policy client_docs_del on storage.objects for delete to authenticated
  using (bucket_id = 'client-docs' and (storage.foldername(name))[1] = (select my_entreprise_id())::text and (select my_role()) = 'ADMIN');

create table if not exists public.client_documents (
  id uuid primary key default gen_random_uuid(),
  entreprise_id uuid not null references public.entreprises(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  titre text not null,
  nom_fichier text not null,
  storage_path text not null,
  uploaded_by uuid references public.users(id),
  created_at timestamptz not null default now()
);

create index if not exists idx_client_docs_ent on public.client_documents(entreprise_id, client_id);

alter table public.client_documents enable row level security;

drop policy if exists cdoc_sel on public.client_documents;
create policy cdoc_sel on public.client_documents for select
  using (entreprise_id = (select my_entreprise_id()) or is_superadmin());

drop policy if exists cdoc_ins on public.client_documents;
create policy cdoc_ins on public.client_documents for insert
  with check (entreprise_id = (select my_entreprise_id()) and (select my_role()) in ('ADMIN','AGENT','CAISSIER'));

drop policy if exists cdoc_del on public.client_documents;
create policy cdoc_del on public.client_documents for delete
  using (entreprise_id = (select my_entreprise_id()) and (select my_role()) = 'ADMIN');

grant select, insert, delete on public.client_documents to authenticated;

-- ============================================================================
-- ÉTAPE 4/6 — Clôture de caisse journalière (immuable)
-- ============================================================================

create table if not exists public.clotures_caisse (
  id uuid primary key default gen_random_uuid(),
  entreprise_id uuid not null references public.entreprises(id) on delete cascade,
  user_id uuid not null references public.users(id),
  agent_nom text not null,
  date_cloture date not null default current_date,
  solde_theorique numeric(14,2) not null,
  montant_physique numeric(14,2) not null check (montant_physique >= 0),
  ecart numeric(14,2) not null,
  notes text,
  created_at timestamptz not null default now()
);

create index if not exists idx_clotures_ent_date on public.clotures_caisse(entreprise_id, date_cloture desc);

alter table public.clotures_caisse enable row level security;

drop policy if exists clo_sel on public.clotures_caisse;
create policy clo_sel on public.clotures_caisse for select
  using (entreprise_id = (select my_entreprise_id()) or is_superadmin());

drop policy if exists clo_ins on public.clotures_caisse;
create policy clo_ins on public.clotures_caisse for insert
  with check (entreprise_id = (select my_entreprise_id()) and user_id = auth.uid() and (select my_role()) in ('ADMIN','AGENT','CAISSIER'));

grant select, insert on public.clotures_caisse to authenticated;

-- ============================================================================
-- ÉTAPE 5/6 — Idempotence hors ligne & module optionnel Agences
-- ============================================================================

create table if not exists public.idempotency_operations (
  id uuid primary key default gen_random_uuid(),
  entreprise_id uuid not null references public.entreprises(id) on delete cascade,
  user_id uuid not null references public.users(id),
  client_op_uuid uuid not null,
  op_type text not null,
  server_ref text,
  created_at timestamptz not null default now(),
  unique(entreprise_id, client_op_uuid)
);

alter table public.idempotency_operations enable row level security;

drop policy if exists idem_rw on public.idempotency_operations;
create policy idem_rw on public.idempotency_operations for all
  using (entreprise_id = (select my_entreprise_id()))
  with check (entreprise_id = (select my_entreprise_id()) and user_id = auth.uid());

grant select, insert on public.idempotency_operations to authenticated;

create table if not exists public.agences (
  id uuid primary key default gen_random_uuid(),
  entreprise_id uuid not null references public.entreprises(id) on delete cascade,
  nom text not null,
  adresse text,
  telephone text,
  actif boolean not null default true,
  created_at timestamptz not null default now()
);

alter table public.agences enable row level security;

drop policy if exists ag_sel on public.agences;
create policy ag_sel on public.agences for select
  using (entreprise_id = (select my_entreprise_id()) or is_superadmin());

drop policy if exists ag_w on public.agences;
create policy ag_w on public.agences for all
  using (entreprise_id = (select my_entreprise_id()) and (select my_role()) = 'ADMIN')
  with check (entreprise_id = (select my_entreprise_id()));

alter table public.comptes add column if not exists agence_id uuid references public.agences(id);
alter table public.prets add column if not exists agence_id uuid references public.agences(id);
alter table public.clotures_caisse add column if not exists agence_id uuid references public.agences(id);

grant select, insert, update on public.agences to authenticated;

-- ============================================================================
-- ÉTAPE 6/6 — Contact d'urgence structuré & statut client + trigger & RLS
-- ============================================================================

alter table public.clients add column if not exists statut text not null default 'ACTIF';
alter table public.clients add column if not exists contact_urgence_nom text;
alter table public.clients add column if not exists contact_urgence_lien text;
alter table public.clients add column if not exists contact_urgence_telephone text;
alter table public.clients add column if not exists contact_urgence_telephone_secondaire text;
alter table public.clients add column if not exists contact_urgence_adresse text;
alter table public.clients add column if not exists contact_urgence_note text;
alter table public.clients add column if not exists contact_urgence_consentement boolean not null default false;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'clients_statut_chk' and conrelid = 'public.clients'::regclass
  ) then
    alter table public.clients
      add constraint clients_statut_chk
      check (statut in ('ACTIF', 'INACTIF', 'SUSPENDU'));
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'clients_urgence_lien_chk' and conrelid = 'public.clients'::regclass
  ) then
    alter table public.clients
      add constraint clients_urgence_lien_chk
      check (
        contact_urgence_lien is null
        or contact_urgence_lien in ('père', 'mère', 'conjoint(e)', 'frère', 'sœur', 'enfant', 'ami(e)', 'autre')
      );
  end if;
end $$;

-- Migration douce des éventuelles anciennes saisies contact_urgence sans jamais écraser
update public.clients
set contact_urgence_nom = btrim(contact_urgence),
    contact_urgence_lien = coalesce(contact_urgence_lien, 'autre')
where contact_urgence_nom is null
  and contact_urgence is not null
  and btrim(contact_urgence) <> '';

-- Trigger de normalisation, updated_at et protection téléphone client != téléphone d'urgence
create or replace function public.trg_clients_sanitize()
returns trigger
language plpgsql
as $$
declare
  v_tel_client text;
  v_tel_urg text;
  v_tel_urg2 text;
begin
  new.nom_complet := btrim(coalesce(new.nom_complet, ''));
  new.nif_cin := btrim(coalesce(new.nif_cin, ''));
  new.telephone := btrim(coalesce(new.telephone, ''));
  new.email := nullif(btrim(coalesce(new.email, '')), '');
  new.adresse := nullif(btrim(coalesce(new.adresse, '')), '');
  new.ville := nullif(btrim(coalesce(new.ville, '')), '');
  new.profession := nullif(btrim(coalesce(new.profession, '')), '');
  new.numero_client := nullif(btrim(coalesce(new.numero_client, '')), '');
  new.employeur := nullif(btrim(coalesce(new.employeur, '')), '');
  new.personne_reference := nullif(btrim(coalesce(new.personne_reference, '')), '');

  new.contact_urgence_nom := nullif(btrim(coalesce(new.contact_urgence_nom, '')), '');
  new.contact_urgence_lien := nullif(btrim(coalesce(new.contact_urgence_lien, '')), '');
  new.contact_urgence_telephone := nullif(btrim(coalesce(new.contact_urgence_telephone, '')), '');
  new.contact_urgence_telephone_secondaire := nullif(btrim(coalesce(new.contact_urgence_telephone_secondaire, '')), '');
  new.contact_urgence_adresse := nullif(btrim(coalesce(new.contact_urgence_adresse, '')), '');
  new.contact_urgence_note := nullif(btrim(coalesce(new.contact_urgence_note, '')), '');
  new.contact_urgence_consentement := coalesce(new.contact_urgence_consentement, false);
  new.statut := coalesce(nullif(btrim(coalesce(new.statut, '')), ''), 'ACTIF');

  v_tel_client := regexp_replace(coalesce(new.telephone, ''), '\D', '', 'g');
  v_tel_urg := regexp_replace(coalesce(new.contact_urgence_telephone, ''), '\D', '', 'g');
  v_tel_urg2 := regexp_replace(coalesce(new.contact_urgence_telephone_secondaire, ''), '\D', '', 'g');

  if v_tel_urg <> '' and v_tel_client <> '' and v_tel_urg = v_tel_client then
    raise exception 'Le téléphone principal du contact d''urgence ne peut pas être identique au téléphone personnel du client.';
  end if;

  if v_tel_urg2 <> '' and v_tel_client <> '' and v_tel_urg2 = v_tel_client then
    raise exception 'Le téléphone secondaire du contact d''urgence ne peut pas être identique au téléphone personnel du client.';
  end if;

  if v_tel_urg2 <> '' and v_tel_urg <> '' and v_tel_urg2 = v_tel_urg then
    raise exception 'Le téléphone secondaire du contact d''urgence doit être différent du téléphone principal du contact.';
  end if;

  if new.contact_urgence_nom is not null then
    new.contact_urgence := trim(both ' ·' from concat_ws(' · ',
      new.contact_urgence_nom || coalesce(' (' || new.contact_urgence_lien || ')', ''),
      new.contact_urgence_telephone
    ));
  end if;

  new.updated_at := now();
  return new;
end $$;

drop trigger if exists clients_sanitize on public.clients;
create trigger clients_sanitize
  before insert or update on public.clients
  for each row execute function public.trg_clients_sanitize();

create index if not exists idx_clients_urgence on public.clients(entreprise_id, contact_urgence_nom, contact_urgence_telephone);

drop policy if exists clients_sel on public.clients;
create policy clients_sel on public.clients for select
  using (entreprise_id = (select my_entreprise_id()) or is_superadmin());

drop policy if exists clients_del on public.clients;
create policy clients_del on public.clients for delete
  using (entreprise_id = (select my_entreprise_id()) and (select my_role()) = 'ADMIN');

alter table public.clients replica identity full;

commit;

-- ============================================================================
-- VÉRIFICATIONS SQL APRÈS EXÉCUTION (exécuter séparément pour contrôler) :
-- ============================================================================
-- select column_name, data_type, is_nullable, column_default
-- from information_schema.columns
-- where table_schema = 'public' and table_name = 'clients'
-- order by ordinal_position;
--
-- select tablename, policyname, cmd
-- from pg_policies
-- where schemaname = 'public'
--   and tablename in ('clients', 'comptes', 'contrats_historique', 'client_documents', 'clotures_caisse', 'idempotency_operations', 'agences')
-- order by tablename, policyname;
--
-- select entreprise_id, count(*) as total_clients, count(contact_urgence_nom) as avec_contact_urgence
-- from public.clients group by entreprise_id;
