-- ============================================================
-- AYIFIN 8.0 — Migration 005 (NON DESTRUCTIVE)
-- Idempotence synchronisation hors ligne + Module optionnel Agences
-- ============================================================

create table if not exists idempotency_operations (
  id uuid primary key default gen_random_uuid(),
  entreprise_id uuid not null references entreprises(id) on delete cascade,
  user_id uuid not null references users(id),
  client_op_uuid uuid not null,
  op_type text not null,
  server_ref text,
  created_at timestamptz not null default now(),
  unique(entreprise_id, client_op_uuid)
);

alter table idempotency_operations enable row level security;

drop policy if exists idem_rw on idempotency_operations;
create policy idem_rw on idempotency_operations for all
  using (entreprise_id = (select my_entreprise_id()))
  with check (entreprise_id = (select my_entreprise_id()) and user_id = auth.uid());

grant select, insert on idempotency_operations to authenticated;

-- Module optionnel Agences (aucun impact sur les entreprises mono-agence)
create table if not exists agences (
  id uuid primary key default gen_random_uuid(),
  entreprise_id uuid not null references entreprises(id) on delete cascade,
  nom text not null,
  adresse text,
  telephone text,
  actif boolean not null default true,
  created_at timestamptz not null default now()
);

alter table agences enable row level security;

drop policy if exists ag_sel on agences;
create policy ag_sel on agences for select
  using (entreprise_id = (select my_entreprise_id()) or is_superadmin());

drop policy if exists ag_w on agences;
create policy ag_w on agences for all
  using (entreprise_id = (select my_entreprise_id()) and (select my_role()) = 'ADMIN')
  with check (entreprise_id = (select my_entreprise_id()));

alter table comptes add column if not exists agence_id uuid references agences(id);
alter table prets add column if not exists agence_id uuid references agences(id);
alter table clotures_caisse add column if not exists agence_id uuid references agences(id);

grant select, insert, update on agences to authenticated;
