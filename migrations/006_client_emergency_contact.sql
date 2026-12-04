-- ============================================================
-- AYIFIN — Migration 006 (NON DESTRUCTIVE & IDEMPOTENTE)
-- Correction complète du dossier client et du Contact d'Urgence
-- Auteur : ING. Worvensky-Wadson PIERRE
-- Exécution : Supabase -> SQL Editor -> New query -> Run
-- ⚠️ Ne supprime aucune table ni donnée existante.
-- ============================================================

-- 1. Garantir la présence des colonnes d'enrichissement v8 sur clients (si 002 n'a pas été exécutée)
alter table public.clients add column if not exists numero_client text;
alter table public.clients add column if not exists employeur text;
alter table public.clients add column if not exists personne_reference text;
alter table public.clients add column if not exists contact_urgence text;
alter table public.clients add column if not exists photo_url text;
alter table public.clients add column if not exists updated_at timestamptz default now();

-- 2. Ajouter les colonnes structurées du CONTACT D'URGENCE + statut du client
alter table public.clients add column if not exists statut text not null default 'ACTIF';
alter table public.clients add column if not exists contact_urgence_nom text;
alter table public.clients add column if not exists contact_urgence_lien text;
alter table public.clients add column if not exists contact_urgence_telephone text;
alter table public.clients add column if not exists contact_urgence_telephone_secondaire text;
alter table public.clients add column if not exists contact_urgence_adresse text;
alter table public.clients add column if not exists contact_urgence_note text;
alter table public.clients add column if not exists contact_urgence_consentement boolean not null default false;

-- 3. Contraintes de cohérence non destructives (ajoutées uniquement si absentes)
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

-- 4. Migration douce des éventuelles anciennes saisies contact_urgence (sans jamais écraser les nouvelles)
update public.clients
set contact_urgence_nom = btrim(contact_urgence),
    contact_urgence_lien = coalesce(contact_urgence_lien, 'autre')
where contact_urgence_nom is null
  and contact_urgence is not null
  and btrim(contact_urgence) <> '';

-- 5. Trigger de normalisation, mise à jour de updated_at et garde-fou téléphone personnel != téléphone d'urgence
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

  -- Vérifier qu'on ne confond pas le téléphone personnel du client avec son contact d'urgence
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

  -- Synchroniser un résumé lisible dans contact_urgence pour rétrocompatibilité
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

-- 6. Index de recherche multi-entreprise
create index if not exists idx_clients_numero on public.clients(entreprise_id, numero_client);
create index if not exists idx_clients_urgence on public.clients(entreprise_id, contact_urgence_nom, contact_urgence_telephone);

-- 7. Confirmation des politiques RLS multi-entreprise (ADMIN, AGENT, CAISSIER en écriture ; ADMIN seul en suppression)
drop policy if exists clients_sel on public.clients;
create policy clients_sel on public.clients for select
  using (entreprise_id = (select my_entreprise_id()) or is_superadmin());

drop policy if exists clients_ins on public.clients;
create policy clients_ins on public.clients for insert
  with check (entreprise_id = (select my_entreprise_id()) and (select my_role()) in ('ADMIN', 'AGENT', 'CAISSIER'));

drop policy if exists clients_upd on public.clients;
create policy clients_upd on public.clients for update
  using (entreprise_id = (select my_entreprise_id()) and (select my_role()) in ('ADMIN', 'AGENT', 'CAISSIER'))
  with check (entreprise_id = (select my_entreprise_id()));

drop policy if exists clients_del on public.clients;
create policy clients_del on public.clients for delete
  using (entreprise_id = (select my_entreprise_id()) and (select my_role()) = 'ADMIN');

-- 8. S'assurer que la réplication temps réel conserve les anciennes valeurs
alter table public.clients replica identity full;

-- ============================================================
-- VÉRIFICATIONS SQL À EXÉCUTER APRÈS LA MIGRATION :
-- ============================================================
-- 1) Vérifier les colonnes de public.clients :
--    select column_name, data_type, is_nullable, column_default
--    from information_schema.columns
--    where table_schema = 'public' and table_name = 'clients'
--    order by ordinal_position;
--
-- 2) Vérifier les politiques RLS de public.clients :
--    select policyname, cmd, roles, qual, with_check
--    from pg_policies
--    where schemaname = 'public' and tablename = 'clients';
--
-- 3) Vérifier les triggers et contraintes :
--    select tgname from pg_trigger where tgrelid = 'public.clients'::regclass and not tgisinternal;
--    select conname, pg_get_constraintdef(oid) from pg_constraint where conrelid = 'public.clients'::regclass;
--
-- 4) Vérifier qu'aucun client existant n'a été perdu :
--    select entreprise_id, count(*) as total_clients,
--           count(contact_urgence_nom) as avec_contact_urgence
--    from public.clients group by entreprise_id;
