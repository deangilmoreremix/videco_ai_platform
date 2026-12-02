-- =============================================================================
-- Videco: owner player colours for the public viewer
--
-- videco_public_video redefined (copied from 20261203_videco_playback.sql,
-- unchanged apart from the new 'player' field) to return only the owner's
-- player colours from videos.meta_data, never the whole meta_data.
-- Apply 20261203 first.
-- SHARED PROJECT: touches only Videco objects; apply on its own, do not
-- `db push`. Idempotent (create or replace, revoke/grant).
-- =============================================================================

create or replace function public.videco_public_video(p_id uuid, p_password text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v public.videos;
  has_password boolean;
begin
  select * into v from public.videos
  where id = p_id and coalesce(status, '') <> 'deleted';
  if not found then
    return null;
  end if;

  has_password := coalesce(nullif(v.password_protection, ''), 'false') <> 'false';
  if has_password and p_password is distinct from v.password_protection then
    -- Never send the password to the browser; only enough to show the gate.
    return jsonb_build_object(
      'locked', true,
      'wrong_password', p_password is not null,
      'name', v.name,
      'preview', v.preview
    );
  end if;

  return jsonb_build_object(
    'locked', false,
    'id', v.id,
    'url', v.url,
    'name', v.name,
    'desc', v."desc",
    'elements', v.elements,
    'brand', v.brand,
    'remove_logo', v.remove_logo,
    'endCTAlink', v."endCTAlink",
    'endCTAtitle', v."endCTAtitle",
    'endCTAtext', v."endCTAtext",
    'preview', v.preview,
    'primary_link', v.primary_link,
    'primary_text', v.primary_text,
    'secondary_text', v.secondary_text,
    'secondary_link', v.secondary_link,
    'platform', v.platform,
    'user_id', v.user_id,
    -- Owner's brand colours (brand_kit is owner-only under RLS).
    -- AI captions (word timings), unless the owner turned them off.
    'captions', case when coalesce(v.show_captions, true) then v.captions else null end,
    -- Viewer playback (20261203). Size-limited so a huge row can't be
    -- served to every viewer: at most 50 chapters, and chapters / overlay
    -- under 20 000 bytes of JSON text (the table CHECKs enforce the same).
    'caption_style', coalesce(v.caption_style, 'line'),
    -- (CASE branches run in order, so jsonb_array_length never sees a
    -- non-array.)
    'chapters', case
      when jsonb_typeof(v.chapters) is distinct from 'array' then null
      when jsonb_array_length(v.chapters) <= 50
        and octet_length(v.chapters::text) < 20000 then v.chapters
      else null
    end,
    'overlay', case
      when jsonb_typeof(v.overlay) is distinct from 'object' then null
      when octet_length(v.overlay::text) < 20000 then v.overlay
      else null
    end,
    'even_volume', coalesce(v.even_volume, true),
    'player', jsonb_build_object('bg', v.meta_data->'player'->>'bg', 'color', v.meta_data->'player'->>'color'),
    'brand_kit', (
      select jsonb_build_object(
        'primary_color', b.primary_color,
        'secondary_color', b.secondary_color,
        'primary_text_color', b.primary_text_color,
        'secondary_text_color', b.secondary_text_color
      )
      from public.brand_kit b
      where b.user_id = v.user_id
      order by b.updated_at desc nulls last
      limit 1
    )
  );
end;
$$;


revoke all on function public.videco_public_video(uuid, text) from public;
grant execute on function public.videco_public_video(uuid, text) to anon, authenticated;
