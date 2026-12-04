-- ============================================================
-- AYIFIN 8.0 — Migration 002 (NON DESTRUCTIVE)
-- Enrichissement clients, épargne programmée, dossiers crédit & modèles entreprise
-- ============================================================

alter table clients add column if not exists numero_client text;
alter table clients add column if not exists employeur text;
alter table clients add column if not exists personne_reference text;
alter table clients add column if not exists contact_urgence text;
alter table clients add column if not exists photo_url text;
alter table clients add column if not exists updated_at timestamptz default now();

create index if not exists idx_clients_numero on clients(entreprise_id, numero_client);

alter table comptes add column if not exists categorie text not null default 'ORDINAIRE'
  check (categorie in ('ORDINAIRE','PROGRAMMEE','OBJECTIF','TERME'));
alter table comptes add column if not exists objectif_montant numeric(14,2);
alter table comptes add column if not exists objectif_date date;
alter table comptes add column if not exists frequence text;

alter table prets add column if not exists revenus_mensuels numeric(14,2);
alter table prets add column if not exists charges_mensuelles numeric(14,2);
alter table prets add column if not exists motif_credit text;
alter table prets add column if not exists commentaire_agent text;

alter table entreprises add column if not exists settings_json jsonb not null default '{}'::jsonb;
alter table entreprises add column if not exists signature_url text;
alter table entreprises add column if not exists cachet_url text;
