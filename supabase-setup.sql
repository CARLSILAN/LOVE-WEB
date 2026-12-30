-- =====================================================================
-- L O V E — Shared Couple Scrapbook (Supabase Setup Script)
-- =====================================================================
-- Run this entire script ONCE in your Supabase Dashboard:
--   SQL Editor -> New query -> Paste this file -> Click "Run"
-- Safe to re-run (idempotent).
--
-- Also enable ONE setting in your Supabase Dashboard:
--   Authentication -> Providers (or Sign In / Providers) -> Anonymous Sign-Ins -> ON
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------

create table if not exists public.vaults (
    id uuid primary key default gen_random_uuid(),
    name text not null default 'Our Scrapbook',
    passcode_hash text not null,
    created_by uuid not null,
    created_at timestamptz not null default now()
);

create table if not exists public.vault_members (
    vault_id uuid not null references public.vaults(id) on delete cascade,
    user_id uuid not null,
    display_name text not null default 'Me',
    partner_slot text not null default 'A' check (partner_slot in ('A', 'B')),
    joined_at timestamptz not null default now(),
    primary key (vault_id, user_id)
);

create index if not exists idx_vault_members_user_id on public.vault_members(user_id);

create table if not exists public.vault_join_attempts (
    id bigserial primary key,
    user_id uuid not null,
    attempted_at timestamptz not null default now()
);

create index if not exists idx_vault_join_attempts_user_time
    on public.vault_join_attempts(user_id, attempted_at desc);

create table if not exists public.vault_settings (
    vault_id uuid primary key references public.vaults(id) on delete cascade,
    partner_a text not null default 'Me',
    partner_b text not null default 'My Love',
    start_date text not null default '',
    message text not null default 'A private keepsake for our favorite photos, videos, voice notes, and quiet moments together.',
    updated_at timestamptz not null default now(),
    updated_by text not null default ''
);

create table if not exists public.memories (
    id text primary key,
    vault_id uuid not null references public.vaults(id) on delete cascade,
    title text not null,
    caption text not null default '',
    date text not null,
    location text not null default '',
    lat double precision,
    lng double precision,
    category text not null default 'Special',
    file_type text not null default 'note' check (file_type in ('photo', 'video', 'audio', 'note', 'file')),
    mime_type text not null default 'text/plain',
    file_name text not null default '',
    file_size bigint not null default 0,
    storage_path text,
    favorite boolean not null default false,
    added_by text not null default '',
    created_at bigint not null default (floor(extract(epoch from now()) * 1000))::bigint,
    updated_at timestamptz not null default now()
);

create index if not exists idx_memories_vault_date on public.memories(vault_id, date desc, created_at desc);

-- Needed so Realtime DELETE events carry vault_id for filtered subscriptions
alter table public.memories replica identity full;
alter table public.vault_settings replica identity full;

-- ---------------------------------------------------------------------
-- 2. Row Level Security (RLS)
-- ---------------------------------------------------------------------

alter table public.vaults enable row level security;
alter table public.vault_members enable row level security;
alter table public.vault_join_attempts enable row level security;
alter table public.vault_settings enable row level security;
alter table public.memories enable row level security;

-- Helper function (checks if current JWT user belongs to a vault)
create or replace function public.is_vault_member(p_vault_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
    select exists (
        select 1
        from public.vault_members vm
        where vm.vault_id = p_vault_id
          and vm.user_id = auth.uid()
    );
$$;

revoke execute on function public.is_vault_member(uuid) from public, anon;
grant execute on function public.is_vault_member(uuid) to authenticated;

-- No direct policies on public.vaults or public.vault_join_attempts
-- (strictly locked down; only accessed via SECURITY DEFINER RPCs below)

-- vault_members: members can read members of their own vault and leave it
drop policy if exists "vault_members_select" on public.vault_members;
create policy "vault_members_select"
on public.vault_members for select
to authenticated
using (public.is_vault_member(vault_id));

drop policy if exists "vault_members_delete_self" on public.vault_members;
create policy "vault_members_delete_self"
on public.vault_members for delete
to authenticated
using (user_id = auth.uid());

-- vault_settings: full read/write for members of the vault
drop policy if exists "vault_settings_select" on public.vault_settings;
create policy "vault_settings_select"
on public.vault_settings for select
to authenticated
using (public.is_vault_member(vault_id));

drop policy if exists "vault_settings_insert" on public.vault_settings;
create policy "vault_settings_insert"
on public.vault_settings for insert
to authenticated
with check (public.is_vault_member(vault_id));

drop policy if exists "vault_settings_update" on public.vault_settings;
create policy "vault_settings_update"
on public.vault_settings for update
to authenticated
using (public.is_vault_member(vault_id))
with check (public.is_vault_member(vault_id));

-- memories: full CRUD strictly scoped to members of the vault
drop policy if exists "memories_select" on public.memories;
create policy "memories_select"
on public.memories for select
to authenticated
using (public.is_vault_member(vault_id));

drop policy if exists "memories_insert" on public.memories;
create policy "memories_insert"
on public.memories for insert
to authenticated
with check (public.is_vault_member(vault_id));

drop policy if exists "memories_update" on public.memories;
create policy "memories_update"
on public.memories for update
to authenticated
using (public.is_vault_member(vault_id))
with check (public.is_vault_member(vault_id));

drop policy if exists "memories_delete" on public.memories;
create policy "memories_delete"
on public.memories for delete
to authenticated
using (public.is_vault_member(vault_id));

-- ---------------------------------------------------------------------
-- 3. Secure RPC Functions (Create / Unlock / Manage Shared Vault)
-- ---------------------------------------------------------------------

create or replace function public.create_vault(
    p_passcode text,
    p_display_name text default 'Me',
    p_partner_slot text default 'A',
    p_vault_name text default 'Our Scrapbook'
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
    v_uid uuid := auth.uid();
    v_code text := trim(coalesce(p_passcode, ''));
    v_name text := left(trim(coalesce(p_display_name, '')), 60);
    v_slot text := case when upper(coalesce(p_partner_slot, 'A')) = 'B' then 'B' else 'A' end;
    v_vault_name text := left(coalesce(nullif(trim(p_vault_name), ''), 'Our Scrapbook'), 80);
    v_vault_id uuid;
    v_existing record;
begin
    if v_uid is null then
        raise exception 'Not authenticated. Please enable Anonymous Sign-Ins in Supabase Auth.';
    end if;

    if length(v_code) < 6 then
        raise exception 'Secret code must be at least 6 characters.';
    end if;

    if v_name = '' then
        v_name := case when v_slot = 'B' then 'My Love' else 'Me' end;
    end if;

    for v_existing in select id, passcode_hash from public.vaults loop
        if extensions.crypt(v_code, v_existing.passcode_hash) = v_existing.passcode_hash then
            raise exception 'That secret code already exists. Use "Unlock Vault" instead.';
        end if;
    end loop;

    insert into public.vaults (name, passcode_hash, created_by)
    values (v_vault_name, extensions.crypt(v_code, extensions.gen_salt('bf', 10)), v_uid)
    returning id into v_vault_id;

    insert into public.vault_members (vault_id, user_id, display_name, partner_slot)
    values (v_vault_id, v_uid, v_name, v_slot);

    insert into public.vault_settings (vault_id, partner_a, partner_b, updated_by)
    values (
        v_vault_id,
        case when v_slot = 'A' then v_name else 'Me' end,
        case when v_slot = 'B' then v_name else 'My Love' end,
        v_name
    );

    return jsonb_build_object(
        'vault_id', v_vault_id,
        'vault_name', v_vault_name,
        'display_name', v_name,
        'partner_slot', v_slot
    );
end;
$$;

create or replace function public.join_vault(
    p_passcode text,
    p_display_name text default 'My Love',
    p_partner_slot text default 'B'
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
    v_uid uuid := auth.uid();
    v_code text := trim(coalesce(p_passcode, ''));
    v_name text := left(trim(coalesce(p_display_name, '')), 60);
    v_slot text := case when upper(coalesce(p_partner_slot, 'B')) = 'A' then 'A' else 'B' end;
    v_recent_fails integer;
    v_row record;
    v_found_id uuid := null;
    v_found_name text := null;
begin
    if v_uid is null then
        raise exception 'Not authenticated. Please enable Anonymous Sign-Ins in Supabase Auth.';
    end if;

    if length(v_code) < 6 then
        raise exception 'Secret code must be at least 6 characters.';
    end if;

    -- Rate-limit failed attempts per session (10 tries per 10 minutes)
    select count(*) into v_recent_fails
    from public.vault_join_attempts
    where user_id = v_uid
      and attempted_at > now() - interval '10 minutes';

    if v_recent_fails >= 10 then
        raise exception 'Too many incorrect attempts. Please wait 10 minutes and try again.';
    end if;

    for v_row in select id, name, passcode_hash from public.vaults loop
        if extensions.crypt(v_code, v_row.passcode_hash) = v_row.passcode_hash then
            v_found_id := v_row.id;
            v_found_name := v_row.name;
            exit;
        end if;
    end loop;

    if v_found_id is null then
        insert into public.vault_join_attempts (user_id) values (v_uid);
        raise exception 'Wrong secret code. Double-check with your partner or create a new vault.';
    end if;

    delete from public.vault_join_attempts where user_id = v_uid;

    if v_name = '' then
        v_name := case when v_slot = 'A' then 'Me' else 'My Love' end;
    end if;

    insert into public.vault_members (vault_id, user_id, display_name, partner_slot)
    values (v_found_id, v_uid, v_name, v_slot)
    on conflict (vault_id, user_id) do update
        set display_name = excluded.display_name,
            partner_slot = excluded.partner_slot;

    return jsonb_build_object(
        'vault_id', v_found_id,
        'vault_name', v_found_name,
        'display_name', v_name,
        'partner_slot', v_slot
    );
end;
$$;

create or replace function public.get_my_vault()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_uid uuid := auth.uid();
    v_row record;
begin
    if v_uid is null then
        return null;
    end if;

    select v.id as vault_id, v.name as vault_name, vm.display_name, vm.partner_slot
    into v_row
    from public.vault_members vm
    join public.vaults v on v.id = vm.vault_id
    where vm.user_id = v_uid
    order by vm.joined_at desc
    limit 1;

    if v_row.vault_id is null then
        return null;
    end if;

    return jsonb_build_object(
        'vault_id', v_row.vault_id,
        'vault_name', v_row.vault_name,
        'display_name', v_row.display_name,
        'partner_slot', v_row.partner_slot
    );
end;
$$;

create or replace function public.update_my_identity(
    p_vault_id uuid,
    p_display_name text,
    p_partner_slot text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_uid uuid := auth.uid();
    v_name text := left(trim(coalesce(p_display_name, '')), 60);
    v_slot text := case when upper(coalesce(p_partner_slot, 'A')) = 'B' then 'B' else 'A' end;
begin
    if v_uid is null then
        raise exception 'Not authenticated.';
    end if;

    if v_name = '' then
        v_name := case when v_slot = 'B' then 'My Love' else 'Me' end;
    end if;

    update public.vault_members
    set display_name = v_name,
        partner_slot = v_slot
    where vault_id = p_vault_id
      and user_id = v_uid;

    if not found then
        raise exception 'You are not a member of this vault.';
    end if;

    return jsonb_build_object(
        'vault_id', p_vault_id,
        'display_name', v_name,
        'partner_slot', v_slot
    );
end;
$$;

create or replace function public.change_vault_passcode(
    p_vault_id uuid,
    p_current_passcode text,
    p_new_passcode text
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
    v_uid uuid := auth.uid();
    v_hash text;
    v_new text := trim(coalesce(p_new_passcode, ''));
begin
    if v_uid is null or not public.is_vault_member(p_vault_id) then
        raise exception 'Not authorized.';
    end if;

    if length(v_new) < 6 then
        raise exception 'New secret code must be at least 6 characters.';
    end if;

    select passcode_hash into v_hash from public.vaults where id = p_vault_id;
    if v_hash is null or extensions.crypt(trim(coalesce(p_current_passcode, '')), v_hash) <> v_hash then
        raise exception 'Current secret code is incorrect.';
    end if;

    update public.vaults
    set passcode_hash = extensions.crypt(v_new, extensions.gen_salt('bf', 10))
    where id = p_vault_id;

    return true;
end;
$$;

revoke execute on function public.create_vault(text, text, text, text) from public, anon;
revoke execute on function public.join_vault(text, text, text) from public, anon;
revoke execute on function public.get_my_vault() from public, anon;
revoke execute on function public.update_my_identity(uuid, text, text) from public, anon;
revoke execute on function public.change_vault_passcode(uuid, text, text) from public, anon;

grant execute on function public.create_vault(text, text, text, text) to authenticated;
grant execute on function public.join_vault(text, text, text) to authenticated;
grant execute on function public.get_my_vault() to authenticated;
grant execute on function public.update_my_identity(uuid, text, text) to authenticated;
grant execute on function public.change_vault_passcode(uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------
-- 4. Private Storage Bucket for Photos, Videos, Audio & Files
-- ---------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit)
values ('memory-media', 'memory-media', false, 52428800)
on conflict (id) do update
    set public = false,
        file_size_limit = 52428800;

drop policy if exists "memory_media_select" on storage.objects;
create policy "memory_media_select"
on storage.objects for select
to authenticated
using (
    bucket_id = 'memory-media'
    and exists (
        select 1
        from public.vault_members vm
        where vm.user_id = auth.uid()
          and vm.vault_id::text = (storage.foldername(name))[1]
    )
);

drop policy if exists "memory_media_insert" on storage.objects;
create policy "memory_media_insert"
on storage.objects for insert
to authenticated
with check (
    bucket_id = 'memory-media'
    and exists (
        select 1
        from public.vault_members vm
        where vm.user_id = auth.uid()
          and vm.vault_id::text = (storage.foldername(name))[1]
    )
);

drop policy if exists "memory_media_update" on storage.objects;
create policy "memory_media_update"
on storage.objects for update
to authenticated
using (
    bucket_id = 'memory-media'
    and exists (
        select 1
        from public.vault_members vm
        where vm.user_id = auth.uid()
          and vm.vault_id::text = (storage.foldername(name))[1]
    )
);

drop policy if exists "memory_media_delete" on storage.objects;
create policy "memory_media_delete"
on storage.objects for delete
to authenticated
using (
    bucket_id = 'memory-media'
    and exists (
        select 1
        from public.vault_members vm
        where vm.user_id = auth.uid()
          and vm.vault_id::text = (storage.foldername(name))[1]
    )
);

-- ---------------------------------------------------------------------
-- 5. Enable Live Realtime Updates
-- ---------------------------------------------------------------------

do $$
begin
    alter publication supabase_realtime add table public.memories;
exception when duplicate_object then
    null;
end $$;

do $$
begin
    alter publication supabase_realtime add table public.vault_settings;
exception when duplicate_object then
    null;
end $$;
