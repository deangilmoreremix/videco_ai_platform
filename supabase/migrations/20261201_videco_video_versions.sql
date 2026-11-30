-- =============================================================================
-- Videco: video versions (browser video editor)
--
-- When the "Edit video" editor exports a new file it replaces videos.url and
-- videos.final_url. The replaced values are pushed onto previous_urls, a
-- stack (newest last) of {url, final_url, show_captions, replaced_at}, so the
-- user can revert. The app works without this column (no revert offered).
--
-- SHARED PROJECT: apply this file on its own (SQL editor / psql); do not run
-- `supabase db push`. Idempotent.
-- =============================================================================

alter table public.videos
  add column if not exists previous_urls jsonb not null default '[]'::jsonb;

comment on column public.videos.previous_urls is
  'Versions replaced by the video editor, newest last: [{url, final_url, show_captions, replaced_at}]';
