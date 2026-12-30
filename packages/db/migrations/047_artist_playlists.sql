create table if not exists artist_playlists (
  id uuid primary key default gen_random_uuid(),
  artist_id uuid not null references artists(id) on delete cascade,
  title varchar(120) not null,
  description varchar(1000),
  cover_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_artist_playlists_artist on artist_playlists(artist_id, created_at desc);
create table if not exists artist_playlist_tracks (
  playlist_id uuid not null references artist_playlists(id) on delete cascade,
  track_id uuid not null references tracks(id) on delete cascade,
  position integer not null default 0,
  added_at timestamptz not null default now(),
  primary key (playlist_id, track_id)
);
create index if not exists idx_artist_playlist_tracks_order on artist_playlist_tracks(playlist_id, position);
