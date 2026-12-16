-- =============================================================================
-- Videco: API keys for integrations (Zapier, scripts)
--
-- SHARED PROJECT: touches only public.apikey (Videco's table). Apply on its
-- own; do not `db push`. Idempotent.
--
-- Keys used to be stored in plain text and written from the browser. Now:
--   * only a SHA-256 hash and a short display prefix are stored;
--   * keys are created and revoked by the `api` Edge Function (service role),
--     which shows the full key once;
--   * the browser can only read its own rows (prefix and dates).
-- =============================================================================

alter table public.apikey alter column key drop not null;
alter table public.apikey add column if not exists key_hash text;
alter table public.apikey add column if not exists key_prefix text;
alter table public.apikey add column if not exists last_used_at timestamptz;
alter table public.apikey add column if not exists revoked_at timestamptz;
-- Present on databases built from 20260804; 20260720 created the table
-- without it, and `create table if not exists` never adds columns.
alter table public.apikey add column if not exists tenant_id uuid references public.tenants(id) on delete cascade;

-- Existing plain-text keys (if any) keep working: hash them, then forget them.
update public.apikey
set key_hash = encode(extensions.digest(key, 'sha256'), 'hex'),
    key_prefix = left(key, 12),
    key = null
where key is not null and key_hash is null;

create unique index if not exists apikey_key_hash_key on public.apikey (key_hash);
-- At most one active key per user (regenerating revokes the old one).
-- Older duplicates are revoked first so the index can be built.
update public.apikey a
set revoked_at = now()
where a.revoked_at is null
  and exists (
    select 1 from public.apikey b
    where b.user_id = a.user_id and b.revoked_at is null
      and (b.created_at, b.id) > (a.created_at, a.id)
  );
create unique index if not exists apikey_one_active_per_user
  on public.apikey (user_id) where revoked_at is null;

comment on column public.apikey.key is 'Deprecated: keys are no longer stored in plain text';
comment on column public.apikey.key_hash is 'SHA-256 (hex) of the full key';
comment on column public.apikey.key_prefix is 'First 12 characters, for display';

-- Browser: read own rows only. All writes come from the api Edge Function,
-- which uses the service role (it bypasses RLS and these grants).
alter table public.apikey enable row level security;
drop policy if exists "apikey_own" on public.apikey;
drop policy if exists "videco_apikey_owner" on public.apikey;
drop policy if exists "videco_apikey_owner_read" on public.apikey;
create policy "videco_apikey_owner_read" on public.apikey
  for select to authenticated
  using (user_id = auth.uid());

revoke insert, update, delete on public.apikey from anon, authenticated;
revoke select on public.apikey from anon;
grant select on public.apikey to authenticated;

-- Replace a user's key in one transaction: revoke the active key and insert
-- the new one. If the insert fails, the revoke rolls back and the old key
-- keeps working. A per-user lock orders concurrent replacements.
create or replace function public.videco_replace_api_key(
  p_user uuid,
  p_tenant uuid,
  p_hash text,
  p_prefix text
)
returns table (key_prefix text, created_at timestamptz)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_user is null or p_hash is null or p_prefix is null then
    raise exception 'videco_replace_api_key: missing argument' using errcode = '22004';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('videco_apikey:' || p_user::text, 0));
  update public.apikey a
     set revoked_at = now()
   where a.user_id = p_user and a.revoked_at is null;
  return query
    insert into public.apikey as a (user_id, tenant_id, key_hash, key_prefix)
    values (p_user, p_tenant, p_hash, p_prefix)
    returning a.key_prefix, a.created_at;
end;
$$;

revoke all on function public.videco_replace_api_key(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.videco_replace_api_key(uuid, uuid, text, text) to service_role;

-- The /api/v1 list endpoints read a user's newest rows.
-- (id is the tiebreak in their ORDER BY.)
create index if not exists leads_user_created_idx on public.leads (user_id, created_at desc, id desc);
create index if not exists videos_user_created_idx on public.videos (user_id, created_at desc, id desc);
