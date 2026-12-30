-- V10.4.48: links oficiais das redes sociais no perfil do artista
alter table artists add column if not exists facebook_url text;
alter table artists add column if not exists tiktok_url text;
alter table artists add column if not exists twitter_url text;
alter table artists add column if not exists youtube_url text;
alter table artists add column if not exists instagram_url text;
