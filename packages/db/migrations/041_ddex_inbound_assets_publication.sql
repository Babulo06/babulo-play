-- V10.4.33: assets DDEX/ERN, linkage and publication tracking.
create table if not exists inbound_ddex_assets (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references inbound_ddex_messages(id) on delete cascade,
  resource_reference text not null,
  asset_type text not null check (asset_type in ('AUDIO','ARTWORK')),
  original_name text not null,
  storage_key text not null unique,
  mime_type text not null,
  size_bytes bigint not null check (size_bytes > 0),
  sha256 text not null,
  status text not null default 'STORED' check (status in ('STORED','LINKED','FAILED')),
  created_at timestamptz not null default now(),
  unique(message_id, resource_reference, asset_type)
);
create index if not exists idx_inbound_ddex_assets_message on inbound_ddex_assets(message_id, asset_type);

alter table inbound_ddex_messages
  add column if not exists published_release_ids jsonb not null default '[]'::jsonb;

create index if not exists idx_inbound_ddex_published_ids on inbound_ddex_messages using gin(published_release_ids);
