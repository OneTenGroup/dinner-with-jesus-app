-- Rollback for 20261225000001_circle_safety.sql.
-- Restores the notes policies exactly as they were in production on
-- 2026-12-24 (including the gaps the migration closed) and drops the new
-- objects. Dropping the tables DELETES any reports and blocks recorded since.
begin;
-- Restrictive guards first (they would otherwise block the restored legacy policies' intent).
drop policy if exists dwj_notes_insert_guard on public.notes;
drop policy if exists dwj_notes_update_guard on public.notes;
drop policy if exists dwj_notes_select_guard on public.notes;
drop policy if exists dwj_notes_delete_guard on public.notes;
drop policy if exists notes_select_family_member on public.notes;
create policy notes_select_family_member on public.notes
  for select using (
    family_id is not null
    and family_id = (select p.group_id from public.profiles p where p.id = auth.uid())
  );

drop policy if exists notes_delete_family_author_or_owner on public.notes;
drop policy if exists notes_delete_family_member on public.notes;
create policy notes_delete_family_member on public.notes
  for delete using (
    family_id is not null
    and family_id = (select p.group_id from public.profiles p where p.id = auth.uid())
  );

drop policy if exists notes_insert_family_id_scoped on public.notes;
create policy notes_insert_family_id_scoped on public.notes
  for insert with check (
    family_id is null
    or family_id = (select p.group_id from public.profiles p where p.id = auth.uid())
  );
drop policy if exists "Users can create notes" on public.notes;
create policy "Users can create notes" on public.notes
  for insert with check (auth.uid() = user_id);

drop policy if exists "Users can update own notes" on public.notes;
create policy "Users can update own notes" on public.notes
  for update using (user_id = auth.uid());

drop trigger if exists scrub_reports_with_profile on public.profiles;
drop function if exists public.scrub_reports_for_deleted_profile();
drop function if exists public.admin_resolve_report(uuid, text, text);
drop function if exists public.list_blocked_users();
drop function if exists public.block_user(uuid);
drop function if exists public.report_member(uuid, text, text);
drop function if exists public.report_note(uuid, text, text);
drop table if exists public.content_reports;
drop table if exists public.user_blocks;
commit;
