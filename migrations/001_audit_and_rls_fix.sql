-- ============================================================
-- AYIFIN 8.0 — Migration 001 (NON DESTRUCTIVE)
-- Objectifs :
--   1. Aligner les politiques RLS sur la matrice des rôles (CAISSIER client insert/update)
--   2. Permettre à l'ADMIN de suspendre/réactiver un compte (sans toucher au solde)
--   3. Garantir l'existence de la table contrats_historique et des RPC sa_*
-- ============================================================

-- 1. Alignement RLS clients : ADMIN, AGENT et CAISSIER peuvent créer/modifier (suppression ADMIN uniquement)
drop policy if exists clients_ins on clients;
create policy clients_ins on clients for insert
  with check (entreprise_id = (select my_entreprise_id()) and (select my_role()) in ('ADMIN','AGENT','CAISSIER'));

drop policy if exists clients_upd on clients;
create policy clients_upd on clients for update
  using (entreprise_id = (select my_entreprise_id()) and (select my_role()) in ('ADMIN','AGENT','CAISSIER'))
  with check (entreprise_id = (select my_entreprise_id()));

-- 2. Garde-fou sur comptes : ADMIN peut suspendre/réactiver un compte sans jamais modifier solde ni numero_compte_interne
create or replace function trg_comptes_guard() returns trigger language plpgsql as $$
begin
  if auth.uid() is null or is_superadmin() then return new; end if;
  new.solde := old.solde;
  new.numero_compte_interne := old.numero_compte_interne;
  new.client_id := old.client_id;
  new.entreprise_id := old.entreprise_id;
  return new;
end $$;

drop trigger if exists comptes_guard on comptes;
create trigger comptes_guard before update on comptes for each row execute function trg_comptes_guard();

drop policy if exists comptes_upd_admin on comptes;
create policy comptes_upd_admin on comptes for update
  using (entreprise_id = (select my_entreprise_id()) and (select my_role()) = 'ADMIN')
  with check (entreprise_id = (select my_entreprise_id()));

-- 3. Colonnes contrat sur entreprises + historique contrats (idempotent)
alter table entreprises add column if not exists prix_contrat numeric(14,2) default 0;
alter table entreprises add column if not exists duree_mois int default 3;

create table if not exists contrats_historique (
  id uuid primary key default gen_random_uuid(),
  entreprise_id uuid not null references entreprises(id) on delete cascade,
  plan text not null,
  duree_mois int not null,
  prix numeric(14,2) not null default 0,
  date_debut date not null default current_date,
  date_fin date,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);

alter table contrats_historique enable row level security;
drop policy if exists ch_sel on contrats_historique;
create policy ch_sel on contrats_historique for select using (is_superadmin());

-- 4. Fonctions SUPERADMIN (idempotentes)
create or replace function sa_delete_entreprise(p_id uuid) returns void
language plpgsql security definer set search_path=public as $$
begin
  if not is_superadmin() then raise exception 'Réservé au super administrateur'; end if;
  delete from entreprises where id = p_id;
end $$;

create or replace function sa_apply_plan(p_entreprise uuid, p_plan text, p_duree_mois int default null, p_prix numeric default null, p_max_users int default null)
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

create or replace function sa_contrats_alertes() returns table(entreprise_id uuid, nom text, plan text, date_fin date, jours_restants int, niveau_alerte text)
language sql stable security definer set search_path=public as $$
  select e.id, e.nom, e.plan, e.date_contrat_fin,
    (e.date_contrat_fin - current_date)::int as jours_restants,
    case when e.date_contrat_fin < current_date then 'EXPIRE'
         when e.date_contrat_fin <= current_date + 7 then 'URGENT'
         when e.date_contrat_fin <= current_date + 30 then 'BIENTOT'
         else 'OK' end
  from entreprises e where is_superadmin() and e.date_contrat_fin is not null order by e.date_contrat_fin asc $$;

create or replace function sa_suspend_expired() returns int
language plpgsql security definer set search_path=public as $$
declare n int;
begin
  if not is_superadmin() then raise exception 'Réservé au super administrateur'; end if;
  update entreprises set actif = false where actif = true and date_contrat_fin is not null and date_contrat_fin < current_date;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function sa_contrat_historique(p_entreprise uuid) returns setof contrats_historique
language sql stable security definer set search_path=public as $$
  select * from contrats_historique where is_superadmin() and entreprise_id = p_entreprise order by created_at desc $$;

grant execute on function sa_delete_entreprise(uuid), sa_apply_plan(uuid,text,int,numeric,int), sa_contrats_alertes(), sa_suspend_expired(), sa_contrat_historique(uuid) to authenticated;
