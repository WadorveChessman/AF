-- ============================================================================
-- AYIFIN 8.0 — CORRECTION D'INTÉGRITÉ FINANCIÈRE, RAPPROCHEMENT & ANNONCE 24H
-- Projet : AYIFIN — Ayiti Finans
-- Développeur : ING. Worvensky-Wadson PIERRE
--
-- SCRIPT UNIQUE, NON DESTRUCTIF, IDEMPOTENT ET COMPATIBLE AVEC LES DONNÉES EXISTANTES.
--
-- CE SCRIPT NE CONTIENT AUCUN :
--   - DROP TABLE / DROP SCHEMA / DROP COLUMN
--   - TRUNCATE
--   - DELETE sur les clients, comptes, dépôts, retraits, transactions, prêts ou utilisateurs
--   - Réinitialisation ou écrasement silencieux de soldes historiques
--
-- CORRECTION PRINCIPALE :
--   Dans `migrations/001_audit_and_rls_fix.sql`, le trigger `trg_comptes_guard()`
--   réinitialisait systématiquement `NEW.solde := OLD.solde` pour tout utilisateur
--   autre que SUPERADMIN, y compris à l'intérieur des RPC `SECURITY DEFINER`
--   (`rpc_depot`, `rpc_retrait`, `rpc_cloturer_compte`), car `auth.uid()` reste
--   non nul pendant l'exécution d'une fonction `SECURITY DEFINER`.
--   Résultat : `rpc_retrait` enregistrait la ligne dans `retraits` et `transactions`
--   mais le solde du compte client restait inchangé.
--
-- EXÉCUTION : Copier-coller ce fichier complet dans Supabase → SQL Editor → Run.
-- ============================================================================

begin;

-- ============================================================================
-- SECTION 1 : TABLE D'IDEMPOTENCE SERVEUR (ANTI DOUBLE-CLIC & REJEU RÉSEAU)
-- ============================================================================

create table if not exists public.idempotency_operations (
  id uuid primary key default gen_random_uuid(),
  entreprise_id uuid not null references public.entreprises(id) on delete cascade,
  user_id uuid not null references public.users(id),
  client_op_uuid uuid not null,
  op_type text not null,
  server_ref text,
  created_at timestamptz not null default now(),
  unique (entreprise_id, client_op_uuid)
);

alter table public.idempotency_operations add column if not exists status text not null default 'COMPLETED';
alter table public.idempotency_operations add column if not exists response_data jsonb;

create index if not exists idx_idempotency_ent_created
  on public.idempotency_operations (entreprise_id, created_at desc);

alter table public.idempotency_operations enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'idempotency_operations' and policyname = 'idem_rw'
  ) then
    create policy idem_rw on public.idempotency_operations for all
      using (entreprise_id = (select my_entreprise_id()))
      with check (entreprise_id = (select my_entreprise_id()) and user_id = auth.uid());
  end if;
end $$;

revoke all on public.idempotency_operations from public, anon;
grant select, insert on public.idempotency_operations to authenticated;

-- ============================================================================
-- SECTION 2 : CORRECTION DU GARDE-FOU `trg_comptes_guard()` SUR `public.comptes`
-- ============================================================================
-- Autorise les mises à jour de `solde` UNIQUEMENT :
--   1. Si auth.uid() is null (session maintenance SQL Editor)
--   2. Si is_superadmin()
--   3. Si le contexte transactionnel `ayifin.allow_balance_update = '1'` est posé
--      par une RPC `SECURITY DEFINER` exécutée hors rôle client (`authenticated`/`anon`).
-- Toute requête REST directe `UPDATE comptes SET solde = ...` par un client ou ADMIN
-- continue d'être neutralisée (le solde reste immuable via REST).

create or replace function public.trg_comptes_guard() returns trigger
language plpgsql set search_path = public as $$
declare
  v_allow boolean;
begin
  v_allow := current_setting('ayifin.allow_balance_update', true) = '1'
             and current_user not in ('authenticated', 'anon');
  if auth.uid() is null or is_superadmin() or v_allow then
    return new;
  end if;
  new.solde := old.solde;
  new.numero_compte_interne := old.numero_compte_interne;
  new.client_id := old.client_id;
  new.entreprise_id := old.entreprise_id;
  return new;
end $$;

drop trigger if exists comptes_guard on public.comptes;
create trigger comptes_guard
  before update on public.comptes
  for each row execute function public.trg_comptes_guard();

-- ============================================================================
-- SECTION 3 : FONCTIONS MÉTIER ATOMIQUES, VERROUILLÉES ET IDEMPOTENTES
-- ============================================================================
-- Pour éviter l'ambiguïté de surcharge PostgREST (PGRST203) lors de l'ajout du
-- paramètre optionnel `p_op_uuid uuid default null`, les anciennes signatures
-- sont remplacées dans la même transaction tout en conservant 100 % de compatibilité
-- pour les appels existants sans `p_op_uuid`.

-- 3.1. Caisse théorique consolidée (arrondi à 2 décimales)
create or replace function public._caisse(p_e uuid) returns numeric
language sql stable security definer set search_path = public as $$
  select round(
    coalesce((select sum(montant) from public.depots where entreprise_id = p_e), 0)
   - coalesce((select sum(montant) from public.retraits where entreprise_id = p_e), 0)
   - coalesce((select sum(montant - frais_dossier) from public.prets where entreprise_id = p_e and statut in ('EN_COURS', 'RETARD', 'REMBOURSE')), 0)
   + coalesce((select sum(montant) from public.paiements_pret where entreprise_id = p_e), 0),
  2)
$$;

-- 3.2. Ouverture de compte épargne (avec idempotence + horodatage cohérent)
drop function if exists public.rpc_ouvrir_compte(uuid, int, numeric, date);
drop function if exists public.rpc_ouvrir_compte(uuid, int, numeric, date, uuid);

create or replace function public.rpc_ouvrir_compte(
  p_client uuid,
  p_type int,
  p_depot numeric,
  p_date date,
  p_op_uuid uuid default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  e uuid;
  tc public.types_compte%rowtype;
  v_id uuid;
  v_num text;
  v_dep numeric;
  v_d date;
  v_tx_ts timestamptz;
  v_prev_ref text;
begin
  e := _need(array['ADMIN', 'AGENT', 'CAISSIER']);
  perform pg_advisory_xact_lock(hashtext('ayifin_caisse_' || e::text));

  if p_op_uuid is not null then
    select server_ref into v_prev_ref
    from public.idempotency_operations
    where entreprise_id = e and client_op_uuid = p_op_uuid;
    if found and v_prev_ref is not null then
      return v_prev_ref::uuid;
    end if;
  end if;

  if not exists (select 1 from public.clients where id = p_client and entreprise_id = e) then
    raise exception 'Client introuvable';
  end if;

  select * into tc from public.types_compte where id = p_type and entreprise_id = e and actif;
  if tc.id is null then
    raise exception 'Type de compte invalide';
  end if;

  v_dep := round(coalesce(p_depot, 0), 2);
  v_d := coalesce(p_date, current_date);
  v_tx_ts := case when v_d = current_date then now() else (v_d::timestamp + time '12:00:00') end;

  if v_dep < tc.depot_min then
    raise exception 'Dépôt initial minimum : % G', tc.depot_min;
  end if;
  if v_dep < tc.frais_ouv then
    raise exception 'Le dépôt doit couvrir les frais d''ouverture (% G)', tc.frais_ouv;
  end if;

  v_num := 'AYF-' || to_char(now(), 'YYYY') || '-' || lpad(nextval('public.seq_compte')::text, 6, '0');

  insert into public.comptes(entreprise_id, client_id, type_compte_id, numero_compte_interne, solde, date_ouverture, statut)
  values(e, p_client, tc.id, v_num, round(v_dep - tc.frais_ouv, 2), v_d, 'ACTIF')
  returning id into v_id;

  if v_dep > 0 then
    insert into public.depots(entreprise_id, compte_id, montant, date_operation, description, created_by)
    values(e, v_id, v_dep, v_d, 'Dépôt initial', auth.uid());

    insert into public.transactions(entreprise_id, compte_id, type_transaction, montant, date_transaction, description, created_by)
    values(e, v_id, 'DEPOT', v_dep, v_tx_ts, 'Dépôt initial', auth.uid());
  end if;

  if tc.frais_ouv > 0 then
    insert into public.transactions(entreprise_id, compte_id, type_transaction, montant, date_transaction, description, created_by)
    values(e, v_id, 'FRAIS', -tc.frais_ouv, v_tx_ts, 'Frais d''ouverture', auth.uid());
  end if;

  if p_op_uuid is not null then
    insert into public.idempotency_operations(entreprise_id, user_id, client_op_uuid, op_type, server_ref, response_data)
    values(e, auth.uid(), p_op_uuid, 'COMPTE_OPEN', v_id::text, jsonb_build_object('compte_id', v_id, 'solde', round(v_dep - tc.frais_ouv, 2)))
    on conflict (entreprise_id, client_op_uuid) do nothing;
  end if;

  return v_id;
end $$;

-- 3.3. Dépôt sur compte (atomique + garde-fou autorisé + idempotence)
drop function if exists public.rpc_depot(uuid, numeric, date, text);
drop function if exists public.rpc_depot(uuid, numeric, date, text, uuid);

create or replace function public.rpc_depot(
  p_compte uuid,
  p_montant numeric,
  p_date date,
  p_desc text,
  p_op_uuid uuid default null
) returns void
language plpgsql security definer set search_path = public as $$
declare
  e uuid;
  c public.comptes%rowtype;
  m numeric := round(coalesce(p_montant, 0), 2);
  v_d date := coalesce(p_date, current_date);
  v_tx_ts timestamptz := case when v_d = current_date then now() else (v_d::timestamp + time '12:00:00') end;
  v_dep_id uuid;
  v_new_solde numeric;
begin
  e := _need(array['ADMIN', 'AGENT', 'CAISSIER']);
  perform pg_advisory_xact_lock(hashtext('ayifin_caisse_' || e::text));

  if p_op_uuid is not null and exists (
    select 1 from public.idempotency_operations
    where entreprise_id = e and client_op_uuid = p_op_uuid
  ) then
    return;
  end if;

  if m <= 0 then
    raise exception 'Montant invalide';
  end if;

  select * into c from public.comptes where id = p_compte and entreprise_id = e for update;
  if c.id is null then
    raise exception 'Compte introuvable';
  end if;
  if c.statut <> 'ACTIF' then
    raise exception 'Ce compte n''est pas actif';
  end if;

  perform set_config('ayifin.allow_balance_update', '1', true);
  update public.comptes
    set solde = round(solde + m, 2)
    where id = c.id
    returning solde into v_new_solde;
  perform set_config('ayifin.allow_balance_update', '0', true);

  insert into public.depots(entreprise_id, compte_id, montant, date_operation, description, created_by)
  values(e, c.id, m, v_d, nullif(trim(p_desc), ''), auth.uid())
  returning id into v_dep_id;

  insert into public.transactions(entreprise_id, compte_id, type_transaction, montant, date_transaction, description, created_by)
  values(e, c.id, 'DEPOT', m, v_tx_ts, nullif(trim(p_desc), ''), auth.uid());

  if p_op_uuid is not null then
    insert into public.idempotency_operations(entreprise_id, user_id, client_op_uuid, op_type, server_ref, response_data)
    values(e, auth.uid(), p_op_uuid, 'DEPOT', v_dep_id::text, jsonb_build_object('compte_id', c.id, 'solde', v_new_solde))
    on conflict (entreprise_id, client_op_uuid) do nothing;
  end if;
end $$;

-- 3.4. Retrait sur compte (atomique + vérification stricte solde & caisse + garde-fou autorisé + idempotence)
drop function if exists public.rpc_retrait(uuid, numeric, date, text);
drop function if exists public.rpc_retrait(uuid, numeric, date, text, uuid);

create or replace function public.rpc_retrait(
  p_compte uuid,
  p_montant numeric,
  p_date date,
  p_desc text,
  p_op_uuid uuid default null
) returns void
language plpgsql security definer set search_path = public as $$
declare
  e uuid;
  c public.comptes%rowtype;
  m numeric := round(coalesce(p_montant, 0), 2);
  v_d date := coalesce(p_date, current_date);
  v_tx_ts timestamptz := case when v_d = current_date then now() else (v_d::timestamp + time '12:00:00') end;
  v_ret_id uuid;
  v_new_solde numeric;
begin
  e := _need(array['ADMIN', 'AGENT', 'CAISSIER']);
  perform pg_advisory_xact_lock(hashtext('ayifin_caisse_' || e::text));

  if p_op_uuid is not null and exists (
    select 1 from public.idempotency_operations
    where entreprise_id = e and client_op_uuid = p_op_uuid
  ) then
    return;
  end if;

  if m <= 0 then
    raise exception 'Montant invalide';
  end if;

  select * into c from public.comptes where id = p_compte and entreprise_id = e for update;
  if c.id is null then
    raise exception 'Compte introuvable';
  end if;
  if c.statut <> 'ACTIF' then
    raise exception 'Ce compte n''est pas actif';
  end if;
  if m > c.solde or round(c.solde - m, 2) < 0 then
    raise exception 'Solde insuffisant (% G disponible)', c.solde;
  end if;
  if m > public._caisse(e) then
    raise exception 'Caisse insuffisante pour ce retrait';
  end if;

  perform set_config('ayifin.allow_balance_update', '1', true);
  update public.comptes
    set solde = round(solde - m, 2)
    where id = c.id
    returning solde into v_new_solde;
  perform set_config('ayifin.allow_balance_update', '0', true);

  if v_new_solde < 0 then
    raise exception 'Solde négatif interdit sur un compte épargne';
  end if;

  insert into public.retraits(entreprise_id, compte_id, montant, date_operation, description, created_by)
  values(e, c.id, m, v_d, nullif(trim(p_desc), ''), auth.uid())
  returning id into v_ret_id;

  insert into public.transactions(entreprise_id, compte_id, type_transaction, montant, date_transaction, description, created_by)
  values(e, c.id, 'RETRAIT', -m, v_tx_ts, nullif(trim(p_desc), ''), auth.uid());

  if p_op_uuid is not null then
    insert into public.idempotency_operations(entreprise_id, user_id, client_op_uuid, op_type, server_ref, response_data)
    values(e, auth.uid(), p_op_uuid, 'RETRAIT', v_ret_id::text, jsonb_build_object('compte_id', c.id, 'solde', v_new_solde))
    on conflict (entreprise_id, client_op_uuid) do nothing;
  end if;
end $$;

-- 3.5. Clôture de compte (atomique + garde-fou autorisé + idempotence)
drop function if exists public.rpc_cloturer_compte(uuid);
drop function if exists public.rpc_cloturer_compte(uuid, uuid);

create or replace function public.rpc_cloturer_compte(
  p_compte uuid,
  p_op_uuid uuid default null
) returns void
language plpgsql security definer set search_path = public as $$
declare
  e uuid;
  c public.comptes%rowtype;
begin
  e := _need(array['ADMIN', 'AGENT']);
  perform pg_advisory_xact_lock(hashtext('ayifin_caisse_' || e::text));

  if p_op_uuid is not null and exists (
    select 1 from public.idempotency_operations
    where entreprise_id = e and client_op_uuid = p_op_uuid
  ) then
    return;
  end if;

  select * into c from public.comptes where id = p_compte and entreprise_id = e for update;
  if c.id is null then
    raise exception 'Compte introuvable';
  end if;
  if c.statut = 'FERME' then
    raise exception 'Compte déjà clôturé';
  end if;
  if exists (select 1 from public.prets where compte_id = c.id and entreprise_id = e and statut in ('DEMANDE', 'EN_COURS', 'RETARD')) then
    raise exception 'Clôture impossible : un prêt est lié à ce compte';
  end if;
  if c.solde < 0 then
    raise exception 'Clôture impossible : solde négatif à régulariser (% G)', c.solde;
  end if;
  if c.solde > public._caisse(e) then
    raise exception 'Caisse insuffisante pour rembourser le solde du compte';
  end if;

  if c.solde > 0 then
    insert into public.retraits(entreprise_id, compte_id, montant, date_operation, description, created_by)
    values(e, c.id, c.solde, current_date, 'Clôture de compte', auth.uid());

    insert into public.transactions(entreprise_id, compte_id, type_transaction, montant, date_transaction, description, created_by)
    values(e, c.id, 'RETRAIT', -c.solde, now(), 'Clôture de compte', auth.uid());
  end if;

  perform set_config('ayifin.allow_balance_update', '1', true);
  update public.comptes set solde = 0, statut = 'FERME' where id = c.id;
  perform set_config('ayifin.allow_balance_update', '0', true);

  if p_op_uuid is not null then
    insert into public.idempotency_operations(entreprise_id, user_id, client_op_uuid, op_type, server_ref, response_data)
    values(e, auth.uid(), p_op_uuid, 'COMPTE_CLOSE', c.id::text, jsonb_build_object('compte_id', c.id, 'solde', 0))
    on conflict (entreprise_id, client_op_uuid) do nothing;
  end if;
end $$;

-- 3.6. Demande de prêt (isolation entreprise stricte sur le contrôle retard + idempotence)
drop function if exists public.rpc_creer_pret(uuid, uuid, int, numeric, int, date);
drop function if exists public.rpc_creer_pret(uuid, uuid, int, numeric, int, date, uuid);

create or replace function public.rpc_creer_pret(
  p_client uuid,
  p_compte uuid,
  p_type int,
  p_montant numeric,
  p_duree int,
  p_date date,
  p_op_uuid uuid default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  e uuid;
  tp public.types_pret%rowtype;
  cp public.comptes%rowtype;
  v_c numeric;
  v_t numeric;
  v_int numeric;
  v_tot numeric;
  v_mens numeric;
  v_id uuid;
  v_num text;
  v_d date;
  i int;
  v_capi numeric;
  v_inti numeric;
  v_sc numeric := 0;
  v_si numeric := 0;
  v_cum numeric := 0;
  v_mi numeric;
  v_prev_ref text;
begin
  e := _need(array['ADMIN', 'AGENT']);
  perform pg_advisory_xact_lock(hashtext('ayifin_caisse_' || e::text));

  if p_op_uuid is not null then
    select server_ref into v_prev_ref
    from public.idempotency_operations
    where entreprise_id = e and client_op_uuid = p_op_uuid;
    if found and v_prev_ref is not null then
      return v_prev_ref::uuid;
    end if;
  end if;

  select * into tp from public.types_pret where id = p_type and entreprise_id = e and actif;
  if tp.id is null then
    raise exception 'Type de prêt invalide';
  end if;

  select * into cp from public.comptes where id = p_compte and entreprise_id = e and client_id = p_client and statut = 'ACTIF';
  if cp.id is null then
    raise exception 'Le compte épargne doit appartenir au client et être actif';
  end if;

  v_c := round(coalesce(p_montant, 0), 2);
  if v_c < tp.montant_min or v_c > tp.montant_max then
    raise exception 'Montant autorisé : % à % G', tp.montant_min, tp.montant_max;
  end if;
  if p_duree is null or p_duree < 1 or p_duree > tp.duree_max then
    raise exception 'Durée autorisée : 1 à % mois', tp.duree_max;
  end if;
  if exists (select 1 from public.prets where client_id = p_client and entreprise_id = e and statut = 'RETARD') then
    raise exception 'Ce client a un prêt en retard : nouvelle demande refusée';
  end if;

  v_t := tp.taux_mensuel / 100;
  v_int := round(v_c * v_t * p_duree, 2);
  v_tot := round(v_c + v_int, 2);
  v_mens := round(v_tot / p_duree, 2);
  v_d := coalesce(p_date, current_date);
  v_num := 'PR' || to_char(now(), 'YYYY') || lpad(nextval('public.seq_pret')::text, 6, '0');

  insert into public.prets(
    entreprise_id, client_id, compte_id, type_pret_id, numero_pret, montant,
    taux_interet_mensuel, duree_mois, date_debut, date_fin,
    montant_interet, montant_total, mensualite, frais_dossier, solde_restant, statut, created_by
  )
  values(
    e, p_client, p_compte, tp.id, v_num, v_c,
    tp.taux_mensuel, p_duree, v_d, (v_d + (p_duree::text || ' month')::interval)::date,
    v_int, v_tot, v_mens, tp.frais, v_tot, 'DEMANDE', auth.uid()
  )
  returning id into v_id;

  for i in 1..p_duree loop
    if i = p_duree then
      v_capi := round(v_c - v_sc, 2);
      v_inti := round(v_int - v_si, 2);
    else
      v_capi := round(v_c / p_duree, 2);
      v_inti := round(v_int / p_duree, 2);
    end if;
    v_sc := round(v_sc + v_capi, 2);
    v_si := round(v_si + v_inti, 2);
    v_mi := round(v_capi + v_inti, 2);
    v_cum := round(v_cum + v_mi, 2);
    insert into public.echeances(entreprise_id, pret_id, numero_echeance, date_echeance, montant_echeance, capital, interet, solde_restant, statut)
    values(e, v_id, i, (v_d + (i::text || ' month')::interval)::date, v_mi, v_capi, v_inti, greatest(0, round(v_tot - v_cum, 2)), 'EN_ATTENTE');
  end loop;

  if p_op_uuid is not null then
    insert into public.idempotency_operations(entreprise_id, user_id, client_op_uuid, op_type, server_ref)
    values(e, auth.uid(), p_op_uuid, 'PRET_DEMANDE', v_id::text)
    on conflict (entreprise_id, client_op_uuid) do nothing;
  end if;

  return v_id;
end $$;

-- 3.7. Approbation de prêt (verrou caisse + idempotence)
drop function if exists public.rpc_approuver_pret(uuid);
drop function if exists public.rpc_approuver_pret(uuid, uuid);

create or replace function public.rpc_approuver_pret(
  p_pret uuid,
  p_op_uuid uuid default null
) returns void
language plpgsql security definer set search_path = public as $$
declare
  e uuid;
  p public.prets%rowtype;
  v_net numeric;
  v_d date := current_date;
begin
  e := _need(array['ADMIN']);
  perform pg_advisory_xact_lock(hashtext('ayifin_caisse_' || e::text));

  if p_op_uuid is not null and exists (
    select 1 from public.idempotency_operations
    where entreprise_id = e and client_op_uuid = p_op_uuid
  ) then
    return;
  end if;

  select * into p from public.prets where id = p_pret and entreprise_id = e for update;
  if p.id is null then
    raise exception 'Prêt introuvable';
  end if;
  if p.statut <> 'DEMANDE' then
    raise exception 'Ce prêt n''est plus en attente';
  end if;

  v_net := round(p.montant - p.frais_dossier, 2);
  if public._caisse(e) < v_net then
    raise exception 'Caisse insuffisante (% G) pour décaisser % G', public._caisse(e), v_net;
  end if;

  update public.prets
    set statut = 'EN_COURS',
        date_approbation = now(),
        date_decaissement = v_d,
        date_debut = v_d,
        date_fin = (v_d + (duree_mois::text || ' month')::interval)::date,
        approved_by = auth.uid()
    where id = p.id;

  update public.echeances
    set date_echeance = (v_d + (numero_echeance::text || ' month')::interval)::date
    where pret_id = p.id;

  insert into public.transactions(entreprise_id, pret_id, type_transaction, montant, date_transaction, description, created_by)
  values(e, p.id, 'PRET_DEBLOCAGE', -v_net, now(), 'Décaissement ' || p.numero_pret || ' (frais de dossier retenus : ' || p.frais_dossier || ')', auth.uid());

  if p_op_uuid is not null then
    insert into public.idempotency_operations(entreprise_id, user_id, client_op_uuid, op_type, server_ref)
    values(e, auth.uid(), p_op_uuid, 'PRET_APPROVE', p.id::text)
    on conflict (entreprise_id, client_op_uuid) do nothing;
  end if;
end $$;

-- 3.8. Paiement de prêt (atomique + imputation intérêts d'abord + idempotence)
drop function if exists public.rpc_payer_pret(uuid, numeric, date, text);
drop function if exists public.rpc_payer_pret(uuid, numeric, date, text, uuid);

create or replace function public.rpc_payer_pret(
  p_pret uuid,
  p_montant numeric,
  p_date date,
  p_desc text,
  p_op_uuid uuid default null
) returns void
language plpgsql security definer set search_path = public as $$
declare
  e uuid;
  p public.prets%rowtype;
  m numeric := round(coalesce(p_montant, 0), 2);
  v_d date := coalesce(p_date, current_date);
  v_tx_ts timestamptz := case when v_d = current_date then now() else (v_d::timestamp + time '12:00:00') end;
  v_ip numeric;
  v_cp numeric;
  v_ir numeric;
  v_cr numeric;
  v_ipaid numeric;
  v_cpaid numeric;
  v_solde numeric;
  v_tp numeric;
  v_stat text;
  v_pay_id uuid;
begin
  e := _need(array['ADMIN', 'AGENT', 'CAISSIER']);
  perform pg_advisory_xact_lock(hashtext('ayifin_caisse_' || e::text));

  if p_op_uuid is not null and exists (
    select 1 from public.idempotency_operations
    where entreprise_id = e and client_op_uuid = p_op_uuid
  ) then
    return;
  end if;

  if m <= 0 then
    raise exception 'Montant invalide';
  end if;

  select * into p from public.prets where id = p_pret and entreprise_id = e for update;
  if p.id is null then
    raise exception 'Prêt introuvable';
  end if;
  if p.statut not in ('EN_COURS', 'RETARD') then
    raise exception 'Ce prêt n''accepte pas de paiement (statut %)', p.statut;
  end if;
  if m > p.solde_restant then
    raise exception 'Le montant dépasse le solde restant (% G)', p.solde_restant;
  end if;

  select coalesce(sum(interet_paye), 0), coalesce(sum(capital_rembourse), 0)
    into v_ipaid, v_cpaid
    from public.paiements_pret where pret_id = p.id;

  v_ir := greatest(0, round(p.montant_interet - v_ipaid, 2));
  v_cr := greatest(0, round(p.montant - v_cpaid, 2));
  v_ip := round(least(m, v_ir), 2);
  v_cp := round(least(round(m - v_ip, 2), v_cr), 2);

  insert into public.paiements_pret(entreprise_id, pret_id, date_paiement, montant, capital_rembourse, interet_paye, description, created_by)
  values(e, p.id, v_d, m, v_cp, v_ip, nullif(trim(p_desc), ''), auth.uid())
  returning id into v_pay_id;

  v_solde := round(greatest(0, p.solde_restant - m), 2);
  v_tp := round(p.montant_total - v_solde, 2);

  update public.echeances x
    set statut = 'PAYE', date_paiement = v_d
    from (
      select id, sum(montant_echeance) over (order by numero_echeance) cum
      from public.echeances where pret_id = p.id
    ) c
    where x.id = c.id and x.statut <> 'PAYE' and c.cum <= v_tp + 0.004;

  if v_solde <= 0 then
    v_stat := 'REMBOURSE';
  elsif exists (select 1 from public.echeances where pret_id = p.id and statut <> 'PAYE' and date_echeance < current_date) then
    v_stat := 'RETARD';
  else
    v_stat := 'EN_COURS';
  end if;

  update public.prets set solde_restant = v_solde, statut = v_stat where id = p.id;

  insert into public.transactions(entreprise_id, pret_id, type_transaction, montant, date_transaction, description, created_by)
  values(e, p.id, 'REMBOURSEMENT_PRET', m, v_tx_ts, 'Remboursement prêt ' || p.numero_pret || coalesce(' · ' || nullif(trim(p_desc), ''), ''), auth.uid());

  if p_op_uuid is not null then
    insert into public.idempotency_operations(entreprise_id, user_id, client_op_uuid, op_type, server_ref, response_data)
    values(e, auth.uid(), p_op_uuid, 'PRET_PAIEMENT', v_pay_id::text, jsonb_build_object('pret_id', p.id, 'solde_restant', v_solde))
    on conflict (entreprise_id, client_op_uuid) do nothing;
  end if;
end $$;

-- ============================================================================
-- SECTION 4 : VÉRIFICATION DE DÉPLOIEMENT & RAPPROCHEMENT COMPTABLE
-- ============================================================================

-- 4.1. Statut vérifié côté serveur du correctif d'intégrité financière
create or replace function public.fin_integrity_status() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_role text := my_role();
  v_guard_src text;
  v_ret_args text;
  v_guard_ok boolean := false;
  v_trigger_ok boolean := false;
  v_ret_ok boolean := false;
  v_idem_ok boolean := false;
begin
  if v_role is null or v_role not in ('SUPERADMIN', 'ADMIN') then
    raise exception 'Accès réservé aux administrateurs';
  end if;

  select prosrc into v_guard_src
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'trg_comptes_guard'
  limit 1;

  v_guard_ok := coalesce(v_guard_src, '') like '%ayifin.allow_balance_update%'
                and coalesce(v_guard_src, '') like '%not in%';

  select exists (
    select 1 from pg_trigger t
    join pg_class c on c.oid = t.tgrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'comptes'
      and t.tgname = 'comptes_guard' and t.tgenabled <> 'D'
  ) into v_trigger_ok;

  select pg_get_function_identity_arguments(p.oid) into v_ret_args
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'rpc_retrait'
  limit 1;

  v_ret_ok := coalesce(v_ret_args, '') like '%p_op_uuid%';

  select to_regclass('public.idempotency_operations') is not null into v_idem_ok;

  return jsonb_build_object(
    'fix_deployed', (v_guard_ok and v_trigger_ok and v_ret_ok and v_idem_ok),
    'guard_fixed', v_guard_ok,
    'guard_trigger_active', v_trigger_ok,
    'retrait_atomic', v_ret_ok,
    'idempotency_ready', v_idem_ok,
    'checked_at', now()
  );
end $$;

-- 4.2. Rapprochement comptable sans modification automatique des soldes historiques
create or replace function public.fin_reconcile_accounts(p_entreprise uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_ent uuid;
  v_rows jsonb;
  v_total int := 0;
  v_conf int := 0;
  v_ecart int := 0;
  v_verif int := 0;
  v_insuf int := 0;
  v_sum_abs numeric := 0;
begin
  if is_superadmin() then
    v_ent := p_entreprise;
  elsif coalesce(my_role(), '') = 'ADMIN' then
    v_ent := my_entreprise_id();
    if v_ent is null then raise exception 'Entreprise suspendue ou introuvable'; end if;
  else
    raise exception 'Action réservée à l''administrateur ou au SuperAdmin';
  end if;

  with calc as (
    select
      c.id as compte_id,
      c.entreprise_id,
      e.nom as entreprise_nom,
      c.client_id,
      cl.nom_complet as client_nom,
      c.numero_compte_interne,
      c.statut as statut_compte,
      round(c.solde, 2) as solde_enregistre,
      coalesce((select round(sum(d.montant), 2) from public.depots d where d.compte_id = c.id), 0) as total_depots,
      coalesce((select round(sum(r.montant), 2) from public.retraits r where r.compte_id = c.id), 0) as total_retraits,
      coalesce((select round(sum(t.montant), 2) from public.transactions t where t.compte_id = c.id and t.type_transaction = 'FRAIS'), 0) as total_frais,
      coalesce((select round(sum(t.montant), 2) from public.transactions t where t.compte_id = c.id and t.type_transaction not in ('DEPOT', 'RETRAIT', 'FRAIS')), 0) as total_ajustements,
      coalesce((select round(sum(t.montant), 2) from public.transactions t where t.compte_id = c.id), 0) as solde_transactions,
      (select count(*) from public.depots d where d.compte_id = c.id)
      + (select count(*) from public.retraits r where r.compte_id = c.id)
      + (select count(*) from public.transactions t where t.compte_id = c.id) as ops_examinees
    from public.comptes c
    join public.entreprises e on e.id = c.entreprise_id
    left join public.clients cl on cl.id = c.client_id
    where (v_ent is null or c.entreprise_id = v_ent)
  ),
  evaluated as (
    select
      *,
      round(total_depots - total_retraits + total_frais + total_ajustements, 2) as solde_attendu_mouvements,
      round(solde_enregistre - round(total_depots - total_retraits + total_frais + total_ajustements, 2), 2) as ecart,
      case
        when ops_examinees = 0 and solde_enregistre <> 0 then 'DONNEES_INSUFFISANTES'
        when solde_enregistre <> round(total_depots - total_retraits + total_frais + total_ajustements, 2) then 'ECART_DETECTE'
        when round(total_depots - total_retraits + total_frais + total_ajustements, 2) <> solde_transactions
          or solde_enregistre < 0
          or (statut_compte = 'FERME' and solde_enregistre <> 0) then 'VERIFICATION_NECESSAIRE'
        else 'CONFORME'
      end as statut_rapprochement
    from calc
  )
  select
    count(*),
    count(*) filter (where statut_rapprochement = 'CONFORME'),
    count(*) filter (where statut_rapprochement = 'ECART_DETECTE'),
    count(*) filter (where statut_rapprochement = 'VERIFICATION_NECESSAIRE'),
    count(*) filter (where statut_rapprochement = 'DONNEES_INSUFFISANTES'),
    coalesce(round(sum(abs(ecart)), 2), 0),
    coalesce(jsonb_agg(to_jsonb(evaluated) order by abs(ecart) desc, entreprise_nom asc, numero_compte_interne asc), '[]'::jsonb)
  into v_total, v_conf, v_ecart, v_verif, v_insuf, v_sum_abs, v_rows
  from evaluated;

  return jsonb_build_object(
    'checked_at', now(),
    'total_comptes', v_total,
    'conformes', v_conf,
    'ecarts', v_ecart,
    'verifications', v_verif,
    'insuffisants', v_insuf,
    'total_ecart_absolu', v_sum_abs,
    'comptes', v_rows
  );
end $$;

-- 4.3. Audit d'anomalies financières en lecture seule (prêts, caisses, doublons, soldes négatifs)
create or replace function public.fin_audit_anomalies(p_entreprise uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_ent uuid;
  v_anomalies jsonb := '[]'::jsonb;
  v_rec jsonb;
begin
  if is_superadmin() then
    v_ent := p_entreprise;
  elsif coalesce(my_role(), '') = 'ADMIN' then
    v_ent := my_entreprise_id();
    if v_ent is null then raise exception 'Entreprise suspendue ou introuvable'; end if;
  else
    raise exception 'Action réservée à l''administrateur ou au SuperAdmin';
  end if;

  -- Anomalies sur comptes (solde négatif, fermé non nul)
  select coalesce(jsonb_agg(jsonb_build_object(
    'categorie', case when c.solde < 0 then 'SOLDE_NEGATIF' else 'COMPTE_FERME_NON_NUL' end,
    'severite', 'CRITIQUE',
    'entreprise_id', c.entreprise_id,
    'ref_id', c.id,
    'reference', c.numero_compte_interne,
    'montant_ecart', round(c.solde, 2),
    'message', case when c.solde < 0
      then 'Solde négatif détecté (' || round(c.solde, 2) || ') sur ' || c.numero_compte_interne
      else 'Compte clôturé avec solde non nul (' || round(c.solde, 2) || ') sur ' || c.numero_compte_interne
    end
  )), '[]'::jsonb) into v_rec
  from public.comptes c
  where (v_ent is null or c.entreprise_id = v_ent)
    and (c.solde < 0 or (c.statut = 'FERME' and c.solde <> 0));
  v_anomalies := v_anomalies || v_rec;

  -- Anomalies sur prêts (solde_restant != montant_total - sum(paiements))
  select coalesce(jsonb_agg(jsonb_build_object(
    'categorie', 'INCOHERENCE_PRET',
    'severite', 'ELEVE',
    'entreprise_id', p.entreprise_id,
    'ref_id', p.id,
    'reference', p.numero_pret,
    'montant_ecart', round(p.solde_restant - greatest(0, p.montant_total - coalesce(pp.tot, 0)), 2),
    'message', 'Prêt ' || p.numero_pret || ' : solde enregistré ' || round(p.solde_restant, 2)
      || ' vs attendu ' || round(greatest(0, p.montant_total - coalesce(pp.tot, 0)), 2)
  )), '[]'::jsonb) into v_rec
  from public.prets p
  left join (
    select pret_id, sum(montant) as tot from public.paiements_pret group by pret_id
  ) pp on pp.pret_id = p.id
  where (v_ent is null or p.entreprise_id = v_ent)
    and p.statut in ('EN_COURS', 'RETARD', 'REMBOURSE')
    and (
      abs(round(p.solde_restant - greatest(0, p.montant_total - coalesce(pp.tot, 0)), 2)) > 0.02
      or (p.statut = 'REMBOURSE' and p.solde_restant > 0)
    );
  v_anomalies := v_anomalies || v_rec;

  -- Doublons potentiels rapprochés (< 60s sur le même compte et montant identique)
  select coalesce(jsonb_agg(jsonb_build_object(
    'categorie', 'DOUBLON_POTENTIEL',
    'severite', 'MOYEN',
    'entreprise_id', t1.entreprise_id,
    'ref_id', t1.compte_id,
    'reference', coalesce(c.numero_compte_interne, t1.compte_id::text),
    'montant_ecart', abs(round(t1.montant, 2)),
    'message', 'Deux écritures ' || t1.type_transaction || ' identiques (' || round(abs(t1.montant), 2) || ') en moins de 60 s le ' || to_char(t1.date_transaction, 'YYYY-MM-DD HH24:MI')
  )), '[]'::jsonb) into v_rec
  from public.transactions t1
  join public.transactions t2
    on t1.id < t2.id
    and t1.entreprise_id = t2.entreprise_id
    and t1.compte_id is not distinct from t2.compte_id
    and t1.type_transaction = t2.type_transaction
    and t1.montant = t2.montant
    and abs(extract(epoch from (t2.created_at - t1.created_at))) <= 60
  left join public.comptes c on c.id = t1.compte_id
  where (v_ent is null or t1.entreprise_id = v_ent)
    and t1.compte_id is not null;
  v_anomalies := v_anomalies || v_rec;

  return jsonb_build_object(
    'checked_at', now(),
    'count', jsonb_array_length(v_anomalies),
    'anomalies', v_anomalies
  );
end $$;

-- 4.4. Application humaine tracée d'un ajustement après validation explicite ADMIN/SUPERADMIN
-- Ne s'exécute JAMAIS automatiquement : exige un motif, vérifie le solde attendu calculé
-- à partir du grand livre réel et trace l'avant/après dans `audit_log`.
create or replace function public.fin_apply_validated_adjustment(
  p_compte uuid,
  p_motif text,
  p_expected_solde numeric default null,
  p_op_uuid uuid default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_role text := my_role();
  v_my_ent uuid := my_entreprise_id();
  c public.comptes%rowtype;
  v_dep numeric;
  v_ret numeric;
  v_frais numeric;
  v_aj numeric;
  v_expected numeric;
  v_old numeric;
  v_delta numeric;
  v_motif text := nullif(trim(p_motif), '');
begin
  if v_role is null or v_role not in ('SUPERADMIN', 'ADMIN') then
    raise exception 'Seul un ADMIN ou SUPERADMIN peut valider un ajustement de rapprochement';
  end if;
  if v_motif is null or length(v_motif) < 5 then
    raise exception 'Un motif détaillé (5 caractères minimum) est obligatoire pour tracer l''ajustement';
  end if;

  select * into c from public.comptes where id = p_compte for update;
  if c.id is null then
    raise exception 'Compte introuvable';
  end if;
  if v_role = 'ADMIN' and c.entreprise_id is distinct from v_my_ent then
    raise exception 'Accès refusé : compte hors de votre institution';
  end if;

  perform pg_advisory_xact_lock(hashtext('ayifin_caisse_' || c.entreprise_id::text));

  if p_op_uuid is not null and exists (
    select 1 from public.idempotency_operations
    where entreprise_id = c.entreprise_id and client_op_uuid = p_op_uuid
  ) then
    return jsonb_build_object('adjusted', false, 'already_processed', true, 'compte_id', c.id, 'solde', c.solde);
  end if;

  select coalesce(round(sum(montant), 2), 0) into v_dep from public.depots where compte_id = c.id;
  select coalesce(round(sum(montant), 2), 0) into v_ret from public.retraits where compte_id = c.id;
  select coalesce(round(sum(montant), 2), 0) into v_frais from public.transactions where compte_id = c.id and type_transaction = 'FRAIS';
  select coalesce(round(sum(montant), 2), 0) into v_aj from public.transactions where compte_id = c.id and type_transaction not in ('DEPOT', 'RETRAIT', 'FRAIS');

  v_expected := round(v_dep - v_ret + v_frais + v_aj, 2);
  if p_expected_solde is not null and round(p_expected_solde, 2) <> v_expected then
    raise exception 'Le solde attendu a évolué (%) depuis le dernier contrôle (%). Actualisez le rapprochement.', v_expected, round(p_expected_solde, 2);
  end if;

  v_old := round(c.solde, 2);
  if v_old = v_expected then
    return jsonb_build_object('adjusted', false, 'compte_id', c.id, 'solde', v_old, 'message', 'Compte déjà conforme');
  end if;

  v_delta := round(v_expected - v_old, 2);

  perform set_config('ayifin.allow_balance_update', '1', true);
  update public.comptes set solde = v_expected where id = c.id;
  perform set_config('ayifin.allow_balance_update', '0', true);

  perform _audit(
    c.entreprise_id,
    'comptes.RECONCILIATION',
    'comptes',
    c.id,
    'Rapprochement validé sur ' || c.numero_compte_interne || ' : ' || v_old || ' → ' || v_expected || ' (écart ' || v_delta || ') | Motif : ' || v_motif
  );

  if p_op_uuid is not null then
    insert into public.idempotency_operations(entreprise_id, user_id, client_op_uuid, op_type, server_ref, response_data)
    values(c.entreprise_id, auth.uid(), p_op_uuid, 'RECONCILIATION', c.id::text, jsonb_build_object('old_solde', v_old, 'new_solde', v_expected, 'delta', v_delta))
    on conflict (entreprise_id, client_op_uuid) do nothing;
  end if;

  return jsonb_build_object(
    'adjusted', true,
    'compte_id', c.id,
    'numero_compte', c.numero_compte_interne,
    'old_solde', v_old,
    'new_solde', v_expected,
    'delta', v_delta
  );
end $$;

-- ============================================================================
-- SECTION 5 : ANNONCE OFFICIELLE 24H AUX INSTITUTIONS (SUPERADMIN)
-- ============================================================================
-- Garantit l'existence idempotente de `sa_pro_announcements`,
-- `sa_pro_announcement_targets` et `sa_pro_maintenance_events` si
-- AYIFIN_SUPERADMIN_PRO_MIGRATION.sql n'avait pas encore été appliqué,
-- et ajoute le ciblage par rôles (`ADMIN`, `AGENT`) ainsi que l'expiration
-- exacte de 24 heures calculée côté serveur.

create table if not exists public.sa_pro_announcements (
  id uuid primary key default gen_random_uuid(),
  titre text not null,
  contenu text not null,
  type_message text not null default 'INFO' check (type_message in ('INFO', 'ALERTE', 'MAINTENANCE', 'FACTURATION')),
  target_scope text not null default 'ALL' check (target_scope in ('ALL', 'ACTIVE', 'PLAN', 'SPECIFIC')),
  target_plan text,
  actif boolean not null default true,
  expires_at timestamptz,
  created_by uuid references public.users(id),
  created_at timestamptz not null default now()
);

alter table public.sa_pro_announcements
  add column if not exists target_roles text[] not null default array['ADMIN', 'AGENT', 'CAISSIER'];
alter table public.sa_pro_announcements
  add column if not exists is_important boolean not null default false;

create table if not exists public.sa_pro_announcement_targets (
  announcement_id uuid not null references public.sa_pro_announcements(id) on delete cascade,
  entreprise_id uuid not null references public.entreprises(id) on delete cascade,
  primary key (announcement_id, entreprise_id)
);

create table if not exists public.sa_pro_maintenance_events (
  id uuid primary key default gen_random_uuid(),
  titre text not null,
  type_event text not null default 'MAINTENANCE' check (type_event in ('MAINTENANCE', 'SAUVEGARDE_DECLAREE', 'TEST_CONTINUITE', 'PLAN_REPRISE')),
  statut text not null default 'PLANIFIE' check (statut in ('PLANIFIE', 'EN_COURS', 'TERMINE', 'ANNULE')),
  maintenance_mode boolean not null default false,
  debut_prevu timestamptz not null default now(),
  fin_prevue timestamptz,
  notes text,
  created_by uuid references public.users(id),
  created_at timestamptz not null default now()
);

alter table public.sa_pro_announcements enable row level security;
alter table public.sa_pro_announcement_targets enable row level security;
alter table public.sa_pro_maintenance_events enable row level security;

do $$
begin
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
  if not exists (select 1 from pg_policies where schemaname='public' and tablename='sa_pro_maintenance_events' and policyname='sapro_maint_sa') then
    create policy sapro_maint_sa on public.sa_pro_maintenance_events for all using (is_superadmin()) with check (is_superadmin());
  end if;
end $$;

revoke all on public.sa_pro_announcements, public.sa_pro_announcement_targets, public.sa_pro_maintenance_events from public, anon;
grant select, insert, update, delete on public.sa_pro_announcements, public.sa_pro_announcement_targets, public.sa_pro_maintenance_events to authenticated;

-- Retourne les annonces non expirées selon l'horloge serveur Supabase et le rôle connecté
create or replace function public.sa_pro_active_notices() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_ent uuid := my_entreprise_id();
  v_role text := my_role();
  v_plan text;
  v_actif boolean;
begin
  if auth.uid() is null then
    return jsonb_build_object('announcements', '[]'::jsonb, 'maintenance', null, 'server_now', now());
  end if;

  if v_ent is not null then
    select plan, actif into v_plan, v_actif from public.entreprises where id = v_ent;
  end if;

  return jsonb_build_object(
    'server_now', now(),
    'announcements', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', a.id,
        'titre', a.titre,
        'contenu', a.contenu,
        'type_message', a.type_message,
        'is_important', coalesce(a.is_important, false),
        'target_roles', coalesce(a.target_roles, array['ADMIN', 'AGENT', 'CAISSIER']),
        'created_at', a.created_at,
        'expires_at', a.expires_at
      ) order by coalesce(a.is_important, false) desc, a.created_at desc)
      from public.sa_pro_announcements a
      where a.actif = true
        and (a.expires_at is null or a.expires_at > now())
        and (
          is_superadmin()
          or (
            coalesce(v_role, '') = any(coalesce(a.target_roles, array['ADMIN', 'AGENT', 'CAISSIER']))
            and (
              a.target_scope = 'ALL'
              or (a.target_scope = 'ACTIVE' and coalesce(v_actif, false) = true)
              or (a.target_scope = 'PLAN' and a.target_plan = v_plan)
              or (a.target_scope = 'SPECIFIC' and exists (
                select 1 from public.sa_pro_announcement_targets t
                where t.announcement_id = a.id and t.entreprise_id = v_ent
              ))
            )
          )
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
      from public.sa_pro_maintenance_events m
      where m.statut = 'EN_COURS' and m.maintenance_mode = true
      order by m.debut_prevu desc
      limit 1
    )
  );
end $$;

-- Publication contrôlée par le SUPERADMIN uniquement après vérification serveur du correctif
create or replace function public.fin_publish_24h_incident_notice(
  p_titre text,
  p_contenu text,
  p_target_roles text[] default array['ADMIN', 'AGENT']
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_status jsonb;
  v_id uuid;
  v_created timestamptz;
  v_expires timestamptz;
  v_roles text[] := coalesce(p_target_roles, array['ADMIN', 'AGENT']);
begin
  if not is_superadmin() then
    raise exception 'Action réservée au SuperAdmin';
  end if;

  v_status := public.fin_integrity_status();
  if not coalesce((v_status->>'fix_deployed')::boolean, false) then
    raise exception 'Publication bloquée : le correctif financier n''est pas encore vérifié comme déployé.';
  end if;

  if nullif(trim(p_titre), '') is null or nullif(trim(p_contenu), '') is null then
    raise exception 'Titre et contenu obligatoires';
  end if;

  insert into public.sa_pro_announcements(
    titre, contenu, type_message, target_scope, target_roles, is_important, actif, expires_at, created_by
  )
  values(
    trim(p_titre),
    trim(p_contenu),
    'ALERTE',
    'ALL',
    v_roles,
    true,
    true,
    now() + interval '24 hours',
    auth.uid()
  )
  returning id, created_at, expires_at into v_id, v_created, v_expires;

  perform _audit(
    null,
    'sa_pro_announcements.PUBLISH_24H',
    'sa_pro_announcements',
    v_id,
    'Avis officiel 24h publié aux espaces ' || array_to_string(v_roles, ', ') || ' (expire le ' || to_char(v_expires, 'YYYY-MM-DD HH24:MI TZ') || ')'
  );

  return jsonb_build_object(
    'id', v_id,
    'created_at', v_created,
    'expires_at', v_expires,
    'target_roles', v_roles
  );
end $$;

-- ============================================================================
-- SECTION 6 : PERMISSIONS D'EXÉCUTION STRICTES
-- ============================================================================

revoke all on function
  public._caisse(uuid),
  public.rpc_ouvrir_compte(uuid, int, numeric, date, uuid),
  public.rpc_depot(uuid, numeric, date, text, uuid),
  public.rpc_retrait(uuid, numeric, date, text, uuid),
  public.rpc_cloturer_compte(uuid, uuid),
  public.rpc_creer_pret(uuid, uuid, int, numeric, int, date, uuid),
  public.rpc_approuver_pret(uuid, uuid),
  public.rpc_payer_pret(uuid, numeric, date, text, uuid),
  public.fin_integrity_status(),
  public.fin_reconcile_accounts(uuid),
  public.fin_audit_anomalies(uuid),
  public.fin_apply_validated_adjustment(uuid, text, numeric, uuid),
  public.sa_pro_active_notices(),
  public.fin_publish_24h_incident_notice(text, text, text[])
from public, anon;

grant execute on function
  public.rpc_ouvrir_compte(uuid, int, numeric, date, uuid),
  public.rpc_depot(uuid, numeric, date, text, uuid),
  public.rpc_retrait(uuid, numeric, date, text, uuid),
  public.rpc_cloturer_compte(uuid, uuid),
  public.rpc_creer_pret(uuid, uuid, int, numeric, int, date, uuid),
  public.rpc_approuver_pret(uuid, uuid),
  public.rpc_payer_pret(uuid, numeric, date, text, uuid),
  public.fin_integrity_status(),
  public.fin_reconcile_accounts(uuid),
  public.fin_audit_anomalies(uuid),
  public.fin_apply_validated_adjustment(uuid, text, numeric, uuid),
  public.sa_pro_active_notices(),
  public.fin_publish_24h_incident_notice(text, text, text[])
to authenticated;

commit;

-- ============================================================================
-- SECTION 7 : REQUÊTES DE CONTRÔLE APRÈS EXÉCUTION (À LANCER MANUELLEMENT)
-- ============================================================================
-- 1) Vérifier que la correction du trigger et des RPC est active :
--    select public.fin_integrity_status();
--
-- 2) Lancer un rapprochement global en lecture seule (aucune écriture) :
--    select public.fin_reconcile_accounts(null);
--
-- 3) Lancer l'audit d'anomalies financières :
--    select public.fin_audit_anomalies(null);
