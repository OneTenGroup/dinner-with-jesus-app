-- Circle safety: report, block, owner moderation, admin review queue.
--
-- WHY
-- Dinner Circles are private, invitation-only groups, but members share a
-- family journal (public.notes rows with family_id set). Stores ask what a
-- person can do about content or a member that is unwelcome there. This adds
-- the smallest set of controls that answers that, with no new accounts, no
-- paid service and no automated content analysis:
--   * a member can REPORT a shared note or another member of their Circle
--   * a member can BLOCK another member (their shared notes disappear for the
--     blocker -- enforced by the database, not just hidden in the UI)
--   * a Circle OWNER can delete any shared note in their Circle (members could
--     already be removed with remove_group_member())
--   * the admin can review reports and act on them through ONE function
--
-- ALSO FIXED (found while auditing notes policies, live pg_policies):
--   "Users can create notes" only checked user_id = auth.uid(), and policies are
--   OR-ed, so any signed-in person could insert a note into ANY Circle's shared
--   journal by supplying its family_id. notes_insert_family_id_scoped did not
--   check user_id at all, so it also allowed writing a note into ANOTHER
--   person's private journal (user_id = victim, family_id null) or forging a
--   shared note under another member's name. One policy now covers inserts:
--   own user_id only, and family_id only for the caller's own Circle.
--   Likewise notes_delete_family_member let ANY member delete ANY shared note;
--   now only the author or the Circle owner can.
--
-- PRIVATE JOURNALS: nothing here widens read access to them. Reports carry a
-- snapshot of the reported SHARED note only; admin review never reads
-- private notes.
--
-- HARDENING (reviewed and tested): RESTRICTIVE guard policies on notes (bottom of
-- file) cap what any legacy permissive policy can allow; the rollback drops them first.
-- SAFE TO RE-RUN. Rollback: supabase/rollback/20261225000001_circle_safety_rollback.sql
-- (restores the previous notes policies verbatim).

begin;
set local lock_timeout = '5s';
set local statement_timeout = '120s';

-- Fail before changes if expected production table security is missing.
do $preflight$
begin
  if not exists (
    select 1 from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = 'notes'
      and c.relkind in ('r', 'p') and c.relrowsecurity
  ) then
    raise exception 'Preflight: public.notes missing or RLS disabled';
  end if;
end;
$preflight$;

-- ---------------------------------------------------------------- blocks
create table if not exists public.user_blocks (
  blocker_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  blocked_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);
alter table public.user_blocks enable row level security;

drop policy if exists user_blocks_select_own on public.user_blocks;
create policy user_blocks_select_own on public.user_blocks
  for select using (blocker_id = auth.uid());
drop policy if exists user_blocks_delete_own on public.user_blocks;
create policy user_blocks_delete_own on public.user_blocks
  for delete using (blocker_id = auth.uid());
-- No direct insert policy: block_user() checks the two people share a Circle.

revoke all on public.user_blocks from anon, authenticated;
grant select, delete on public.user_blocks to authenticated;

-- --------------------------------------------------------------- reports
create table if not exists public.content_reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid,                       -- nulled when the reporter deletes their account
  reported_user_id uuid,
  group_id uuid,
  kind text not null check (kind in ('note', 'member')),
  note_id uuid,                           -- no FK: the note may be deleted by moderation
  content_snapshot text,                  -- the shared note text at report time; scrubbed if the author deletes their account
  reason text not null check (reason in ('inappropriate', 'harassment', 'unsafe', 'spam', 'other')),
  details text check (details is null or char_length(details) <= 500),
  status text not null default 'open' check (status in ('open', 'actioned', 'dismissed')),
  resolution_note text,
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid
);
create index if not exists content_reports_status_idx on public.content_reports (status, created_at desc);
alter table public.content_reports enable row level security;

drop policy if exists content_reports_select_own on public.content_reports;
create policy content_reports_select_own on public.content_reports
  for select using (reporter_id = auth.uid());
drop policy if exists content_reports_admin_select on public.content_reports;
create policy content_reports_admin_select on public.content_reports
  for select using (public.is_admin());
-- All writes go through the functions below.

revoke all on public.content_reports from anon, authenticated;
grant select on public.content_reports to authenticated;

-- A reported author's text must not outlive their account, and a deleted
-- reporter should not stay attached to the report.
create or replace function public.scrub_reports_for_deleted_profile()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- Retain moderation metadata, not deleted accounts' identifiers or free text.
  update public.content_reports
     set reported_user_id = null, note_id = null,
         content_snapshot = null, details = null, resolution_note = null
   where reported_user_id = old.id;
  update public.content_reports
     set reporter_id = null, details = null, resolution_note = null
   where reporter_id = old.id;
  update public.content_reports
     set resolved_by = null, resolution_note = null
   where resolved_by = old.id;
  return old;
end;
$$;
drop trigger if exists scrub_reports_with_profile on public.profiles;
create trigger scrub_reports_with_profile
after delete on public.profiles
for each row execute function public.scrub_reports_for_deleted_profile();

-- ------------------------------------------------------------ functions
create or replace function public.report_note(note_id_input uuid, reason_input text, details_input text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_note public.notes%rowtype;
  v_group uuid;
  v_id uuid;
begin
  if v_uid is null then raise exception 'Not authenticated'; end if;
  select group_id into v_group from public.profiles where id = v_uid;
  select * into v_note from public.notes where id = note_id_input;
  -- Same answer for "no such note" and "not yours to see": no probing.
  if v_note.id is null or v_note.family_id is null or v_note.family_id is distinct from v_group then
    raise exception 'Note not found';
  end if;
  if v_note.user_id = v_uid then raise exception 'You cannot report your own note'; end if;
  if (select count(*) from public.content_reports where reporter_id = v_uid and created_at > now() - interval '1 day') >= 20 then
    raise exception 'Too many reports today';
  end if;
  select id into v_id from public.content_reports
   where reporter_id = v_uid and note_id = v_note.id and status = 'open';
  if v_id is not null then return v_id; end if;
  insert into public.content_reports (reporter_id, reported_user_id, group_id, kind, note_id, content_snapshot, reason, details)
  values (v_uid, v_note.user_id, v_group, 'note', v_note.id, left(v_note.content, 2000), reason_input, left(details_input, 500))
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.report_member(member_id_input uuid, reason_input text, details_input text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_group uuid;
  v_id uuid;
begin
  if v_uid is null then raise exception 'Not authenticated'; end if;
  if member_id_input = v_uid then raise exception 'You cannot report yourself'; end if;
  select group_id into v_group from public.profiles where id = v_uid;
  if v_group is null or not exists (select 1 from public.profiles where id = member_id_input and group_id = v_group) then
    raise exception 'Member not found';
  end if;
  if (select count(*) from public.content_reports where reporter_id = v_uid and created_at > now() - interval '1 day') >= 20 then
    raise exception 'Too many reports today';
  end if;
  select id into v_id from public.content_reports
   where reporter_id = v_uid and reported_user_id = member_id_input and kind = 'member' and status = 'open';
  if v_id is not null then return v_id; end if;
  insert into public.content_reports (reporter_id, reported_user_id, group_id, kind, reason, details)
  values (v_uid, member_id_input, v_group, 'member', reason_input, left(details_input, 500))
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.block_user(member_id_input uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_group uuid;
begin
  if v_uid is null then raise exception 'Not authenticated'; end if;
  if member_id_input = v_uid then raise exception 'You cannot block yourself'; end if;
  select group_id into v_group from public.profiles where id = v_uid;
  if v_group is null or not exists (select 1 from public.profiles where id = member_id_input and group_id = v_group) then
    raise exception 'Member not found';
  end if;
  insert into public.user_blocks (blocker_id, blocked_id) values (v_uid, member_id_input)
  on conflict do nothing;
  return true;
end;
$$;

-- Names of the people the caller blocked (profiles are otherwise readable only
-- by their owner), so Settings can offer "Unblock".
create or replace function public.list_blocked_users()
returns table (id uuid, name text) language sql stable security definer set search_path = '' as $$
  select p.id, p.name
    from public.user_blocks b join public.profiles p on p.id = b.blocked_id
   where b.blocker_id = auth.uid();
$$;

create or replace function public.admin_resolve_report(report_id_input uuid, action_input text, note_input text default null)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  r public.content_reports%rowtype;
begin
  if auth.uid() is null or public.is_admin() is not true then
    raise exception 'Not authorized';
  end if;
  if action_input is null or action_input not in ('dismiss', 'delete_content', 'remove_member') then
    raise exception 'Unknown action';
  end if;
  select * into r from public.content_reports where id = report_id_input for update;
  if r.id is null then raise exception 'Report not found'; end if;
  if r.status <> 'open' then raise exception 'Report already resolved'; end if;

  if action_input = 'delete_content' then
    if r.kind <> 'note' or r.note_id is null then
      raise exception 'Report has no shared note';
    end if;
    delete from public.notes
     where id = r.note_id and family_id = r.group_id
       and user_id = r.reported_user_id;
  elsif action_input = 'remove_member' then
    if r.reported_user_id is null or r.group_id is null then
      raise exception 'Report has no Circle member';
    end if;
    if exists (select 1 from public.groups g where g.id = r.group_id and g.owner_id = r.reported_user_id) then
      raise exception 'That person owns the Circle; contact them directly';
    end if;
    update public.profiles set group_id = null
     where id = r.reported_user_id and group_id = r.group_id;
  end if;

  update public.content_reports
     set status = case when action_input = 'dismiss' then 'dismissed' else 'actioned' end,
         resolution_note = left(note_input, 500), resolved_at = now(), resolved_by = auth.uid()
   where id = r.id;
  return true;
end;
$$;

revoke all on function public.report_note(uuid, text, text) from public, anon;
revoke all on function public.report_member(uuid, text, text) from public, anon;
revoke all on function public.block_user(uuid) from public, anon;
revoke all on function public.list_blocked_users() from public, anon;
revoke all on function public.admin_resolve_report(uuid, text, text) from public, anon;
grant execute on function public.report_note(uuid, text, text) to authenticated;
grant execute on function public.report_member(uuid, text, text) to authenticated;
grant execute on function public.block_user(uuid) to authenticated;
grant execute on function public.list_blocked_users() to authenticated;
grant execute on function public.admin_resolve_report(uuid, text, text) to authenticated;

-- ---------------------------------------------------------- notes policies
drop policy if exists "Users can create notes" on public.notes;
drop policy if exists notes_insert_family_id_scoped on public.notes;
create policy notes_insert_family_id_scoped on public.notes
  for insert with check (
    user_id = auth.uid()
    and (family_id is null
         or family_id = (select p.group_id from public.profiles p where p.id = auth.uid()))
  );

drop policy if exists notes_delete_family_member on public.notes;
drop policy if exists notes_delete_family_author_or_owner on public.notes;
create policy notes_delete_family_author_or_owner on public.notes
  for delete using (
    family_id is not null
    and family_id = (select p.group_id from public.profiles p where p.id = auth.uid())
    and (user_id = auth.uid()
         or exists (select 1 from public.groups g where g.id = notes.family_id and g.owner_id = auth.uid()))
  );

drop policy if exists notes_select_family_member on public.notes;
create policy notes_select_family_member on public.notes
  for select using (
    family_id is not null
    and family_id = (select p.group_id from public.profiles p where p.id = auth.uid())
    and not exists (select 1 from public.user_blocks b
                     where b.blocker_id = auth.uid() and b.blocked_id = notes.user_id)
  );

-- A note's author could previously re-point their own note at any Circle via
-- UPDATE (no WITH CHECK). Keep updates inside the same rule as inserts.
drop policy if exists "Users can update own notes" on public.notes;
create policy "Users can update own notes" on public.notes
  for update using (user_id = auth.uid())
  with check (
    user_id = auth.uid()
    and (family_id is null
         or family_id = (select p.group_id from public.profiles p where p.id = auth.uid()))
  );

-- Defense in depth: restrictive policies are AND-ed with the result of
-- permissive policies. Preserve legacy permissive access only within these
-- explicit boundaries, including if a broader legacy policy was overlooked.
-- Applies to PUBLIC (including anon/authenticated); service roles that bypass
-- RLS are unaffected. Review any intentional custom-authenticated access.
drop policy if exists dwj_notes_insert_guard on public.notes;
create policy dwj_notes_insert_guard on public.notes
  as restrictive for insert to public
  with check (
    auth.uid() is not null and user_id = auth.uid()
    and (family_id is null
         or family_id = (select p.group_id from public.profiles p where p.id = auth.uid()))
  );

drop policy if exists dwj_notes_update_guard on public.notes;
create policy dwj_notes_update_guard on public.notes
  as restrictive for update to public
  using (
    auth.uid() is not null and user_id = auth.uid()
    and (family_id is null
         or family_id = (select p.group_id from public.profiles p where p.id = auth.uid()))
  )
  with check (
    auth.uid() is not null and user_id = auth.uid()
    and (family_id is null
         or family_id = (select p.group_id from public.profiles p where p.id = auth.uid()))
  );

drop policy if exists dwj_notes_select_guard on public.notes;
create policy dwj_notes_select_guard on public.notes
  as restrictive for select to public
  using (
    auth.uid() is not null
    and (user_id = auth.uid()
      or (family_id is not null
          and family_id = (select p.group_id from public.profiles p where p.id = auth.uid())
          and not exists (select 1 from public.user_blocks b
                          where b.blocker_id = auth.uid() and b.blocked_id = notes.user_id)))
  );

drop policy if exists dwj_notes_delete_guard on public.notes;
create policy dwj_notes_delete_guard on public.notes
  as restrictive for delete to public
  using (
    auth.uid() is not null
    and (
      user_id = auth.uid()  -- authors may always delete their own note
      or (family_id is not null
          and family_id = (select p.group_id from public.profiles p where p.id = auth.uid())
          and (user_id = auth.uid()
               or exists (select 1 from public.groups g
                          where g.id = notes.family_id and g.owner_id = auth.uid())))
    )
  );

-- Confirm all three tables have RLS before committing.
do $postflight$
begin
  if (select count(*) from pg_catalog.pg_class c
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public'
        and c.relname in ('notes', 'user_blocks', 'content_reports')
        and c.relkind in ('r', 'p')
        and c.relrowsecurity) <> 3 then
    raise exception 'Postflight: expected RLS on all three tables';
  end if;
end;
$postflight$;

commit;
