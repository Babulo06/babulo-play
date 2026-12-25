-- V10.4.34: persist Owner review decisions and associated artist for DDEX/ERN.
-- Keep legacy IMPORTED rows readable while introducing an explicit PUBLISHED state.
alter table inbound_ddex_messages
  add column if not exists associated_artist_id uuid references artists(id) on delete set null;

alter table inbound_ddex_messages
  drop constraint if exists inbound_ddex_messages_status_check;

alter table inbound_ddex_messages
  add constraint inbound_ddex_messages_status_check
  check (status in ('RECEIVED','NEEDS_REVIEW','APPROVED','REJECTED','PROCESSING','IMPORTED','PUBLISHED','FAILED'));

-- Recover the artist from already-created releases for catalogs published by older code.
update inbound_ddex_messages m
set associated_artist_id = (
  select r.primary_artist_id
  from jsonb_array_elements_text(
    case when jsonb_typeof(m.published_release_ids) = 'array'
      then m.published_release_ids else '[]'::jsonb end
  ) as ids(release_id)
  join releases r on r.id = ids.release_id::uuid
  where r.primary_artist_id is not null
  limit 1
)
where m.associated_artist_id is null
  and jsonb_typeof(m.published_release_ids) = 'array'
  and jsonb_array_length(m.published_release_ids) > 0;

-- IMPORTED was the old code's success state; normalize it to PUBLISHED.
update inbound_ddex_messages
set status = 'PUBLISHED'
where status = 'IMPORTED'
  and jsonb_typeof(published_release_ids) = 'array'
  and jsonb_array_length(published_release_ids) > 0;

create index if not exists idx_inbound_ddex_associated_artist
  on inbound_ddex_messages(associated_artist_id);
