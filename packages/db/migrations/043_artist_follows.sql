-- Seguimento de artistas por ouvintes da BaBuLo Play
create table if not exists artist_follows (
  artist_id uuid not null references artists(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (artist_id, user_id)
);
create index if not exists idx_artist_follows_user on artist_follows(user_id, created_at desc);
create index if not exists idx_artist_follows_artist on artist_follows(artist_id, created_at desc);
