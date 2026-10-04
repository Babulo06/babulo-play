-- V10.4.32: DDEX/ERN inbound gateway (catalog inbox)
create table if not exists inbound_ddex_messages (
  id uuid primary key default gen_random_uuid(),
  partner_code text not null,
  message_id text not null,
  message_type text,
  sender_name text,
  sender_party_id text,
  status text not null default 'RECEIVED'
    check (status in ('RECEIVED','NEEDS_REVIEW','APPROVED','REJECTED','PROCESSING','IMPORTED','FAILED')),
  release_count integer not null default 0,
  parsed_catalog jsonb not null default '{}'::jsonb,
  xml_payload text not null,
  payload_sha256 text not null,
  received_at timestamptz not null default now(),
  reviewed_by uuid references users(id) on delete set null,
  reviewed_at timestamptz,
  review_note text,
  unique(partner_code, message_id)
);
create index if not exists idx_inbound_ddex_status_received on inbound_ddex_messages(status, received_at desc);
create index if not exists idx_inbound_ddex_partner on inbound_ddex_messages(partner_code, received_at desc);
