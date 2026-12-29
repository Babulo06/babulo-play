-- V10.4.40: bloqueios de artistas por ouvinte e denúncias para moderação
create table if not exists artist_blocks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  artist_id uuid not null references artists(id) on delete cascade,
  created_at timestamptz not null default now(),
  unique(user_id, artist_id)
);
create index if not exists idx_artist_blocks_user on artist_blocks(user_id, created_at desc);
create table if not exists artist_reports (
  id uuid primary key default gen_random_uuid(),
  reporter_user_id uuid references users(id) on delete set null,
  artist_id uuid not null references artists(id) on delete cascade,
  reason text not null,
  description text,
  status text not null default 'PENDING' check(status in ('PENDING','IN_REVIEW','RESOLVED','DISMISSED','ACTION_TAKEN')),
  decision_reason text,
  reviewed_by uuid references users(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_artist_reports_status on artist_reports(status, created_at desc);
create index if not exists idx_artist_reports_artist on artist_reports(artist_id, created_at desc);
