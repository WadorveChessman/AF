-- ============================================================
-- AYIFIN 8.0 — Migration 003 (NON DESTRUCTIVE)
-- Pièces justificatives clients en stockage PRIVÉ (signed URLs) + métadonnées
-- ============================================================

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

create table if not exists client_documents (
  id uuid primary key default gen_random_uuid(),
  entreprise_id uuid not null references entreprises(id) on delete cascade,
  client_id uuid not null references clients(id) on delete cascade,
  titre text not null,
  nom_fichier text not null,
  storage_path text not null,
  uploaded_by uuid references users(id),
  created_at timestamptz not null default now()
);

create index if not exists idx_client_docs_ent on client_documents(entreprise_id, client_id);

alter table client_documents enable row level security;

drop policy if exists cdoc_sel on client_documents;
create policy cdoc_sel on client_documents for select
  using (entreprise_id = (select my_entreprise_id()) or is_superadmin());

drop policy if exists cdoc_ins on client_documents;
create policy cdoc_ins on client_documents for insert
  with check (entreprise_id = (select my_entreprise_id()) and (select my_role()) in ('ADMIN','AGENT','CAISSIER'));

drop policy if exists cdoc_del on client_documents;
create policy cdoc_del on client_documents for delete
  using (entreprise_id = (select my_entreprise_id()) and (select my_role()) = 'ADMIN');

grant select, insert, delete on client_documents to authenticated;
