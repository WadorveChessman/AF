-- ============================================================
-- AYIFIN 8.0 — Migration 004 (NON DESTRUCTIVE)
-- Clôture de caisse journalière (théorique vs espèces comptées)
-- ============================================================

create table if not exists clotures_caisse (
  id uuid primary key default gen_random_uuid(),
  entreprise_id uuid not null references entreprises(id) on delete cascade,
  user_id uuid not null references users(id),
  agent_nom text not null,
  date_cloture date not null default current_date,
  solde_theorique numeric(14,2) not null,
  montant_physique numeric(14,2) not null check (montant_physique >= 0),
  ecart numeric(14,2) not null,
  notes text,
  created_at timestamptz not null default now()
);

create index if not exists idx_clotures_ent_date on clotures_caisse(entreprise_id, date_cloture desc);

alter table clotures_caisse enable row level security;

drop policy if exists clo_sel on clotures_caisse;
create policy clo_sel on clotures_caisse for select
  using (entreprise_id = (select my_entreprise_id()) or is_superadmin());

drop policy if exists clo_ins on clotures_caisse;
create policy clo_ins on clotures_caisse for insert
  with check (entreprise_id = (select my_entreprise_id()) and user_id = auth.uid() and (select my_role()) in ('ADMIN','AGENT','CAISSIER'));

-- Aucune policy UPDATE/DELETE : les clôtures validées sont immuables.
grant select, insert on clotures_caisse to authenticated;
