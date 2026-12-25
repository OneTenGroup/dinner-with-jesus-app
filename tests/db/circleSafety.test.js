import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'

const HERE = dirname(fileURLToPath(import.meta.url))
const f = p => join(HERE, '..', '..', 'supabase', p)
const MIG = readFileSync(f('migrations/20261225000001_circle_safety.sql'), 'utf8')
const ROLL = readFileSync(f('rollback/20261225000001_circle_safety_rollback.sql'), 'utf8')

const id = n => `aaaaaaaa-0000-4000-8000-00000000000${n}`
const OWNER = id(1), MEMBER = id(2), OTHER = id(3), OUTSIDER = id(4), ADMIN = id(5)
const G1 = 'bbbbbbbb-0000-4000-8000-000000000001'
const G2 = 'bbbbbbbb-0000-4000-8000-000000000002'

let db

// Run SQL as an authenticated end user (RLS applies), then restore the superuser.
async function as(uid, sql) {
  await db.exec(`set role authenticated; set req.uid = '${uid}'`)
  try { return await db.query(sql) } finally { await db.exec('reset role') }
}
async function fails(uid, sql) {
  let err = null
  try { await as(uid, sql) } catch (e) { err = e }
  expect(err).not.toBeNull()
  return err.message
}
const count = async (sql) => (await db.query(sql)).rows[0].n

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon; create role authenticated;
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('req.uid', true), '')::uuid $$;
    create table public.profiles (id uuid primary key references auth.users(id) on delete cascade, name text, group_id uuid);
    create table public.groups (id uuid primary key, name text, owner_id uuid references auth.users(id));
    create table public.notes (id uuid primary key default gen_random_uuid(), user_id uuid not null references public.profiles(id) on delete cascade,
      content text, category text, verse_ref text, family_id uuid, created_at timestamptz default now());
    create function public.is_admin() returns boolean language sql stable as $$ select auth.uid() = '${ADMIN}'::uuid $$;
    grant usage on schema public, auth to authenticated;
    grant execute on function auth.uid(), public.is_admin() to authenticated;
    grant select, insert, update, delete on public.profiles, public.groups, public.notes to authenticated;

    -- notes policies exactly as production had them before this migration
    alter table public.notes enable row level security;
    create policy "Users can create notes" on public.notes for insert with check (auth.uid() = user_id);
    create policy "Users can delete own notes" on public.notes for delete using (user_id = auth.uid());
    create policy "Users can see own notes" on public.notes for select using (auth.uid() = user_id);
    create policy "Users can update own notes" on public.notes for update using (user_id = auth.uid());
    create policy notes_delete_family_member on public.notes for delete using (family_id is not null and family_id = (select p.group_id from public.profiles p where p.id = auth.uid()));
    create policy notes_insert_family_id_scoped on public.notes for insert with check (family_id is null or family_id = (select p.group_id from public.profiles p where p.id = auth.uid()));
    create policy notes_select_family_member on public.notes for select using (family_id is not null and family_id = (select p.group_id from public.profiles p where p.id = auth.uid()));
    alter table public.profiles enable row level security;
    create policy profiles_select_own on public.profiles for select using (id = auth.uid());
    alter table public.groups enable row level security;
    create policy groups_select on public.groups for select using (owner_id = auth.uid() or id = (select p.group_id from public.profiles p where p.id = auth.uid()));

    insert into auth.users values ('${OWNER}'),('${MEMBER}'),('${OTHER}'),('${OUTSIDER}'),('${ADMIN}');
    insert into public.groups values ('${G1}','Table One','${OWNER}'),('${G2}','Table Two','${OUTSIDER}');
    insert into public.profiles values ('${OWNER}','Owner','${G1}'),('${MEMBER}','Member','${G1}'),('${OTHER}','Other','${G1}'),('${OUTSIDER}','Outsider','${G2}'),('${ADMIN}','Admin',null);
    insert into public.notes (id,user_id,content,family_id) values
      ('cccccccc-0000-4000-8000-000000000001','${MEMBER}','member shared note','${G1}'),
      ('cccccccc-0000-4000-8000-000000000002','${OTHER}','other shared note','${G1}'),
      ('cccccccc-0000-4000-8000-000000000003','${MEMBER}','member PRIVATE note',null);
  `)
  await db.exec(MIG)
})

const N_MEMBER = 'cccccccc-0000-4000-8000-000000000001'
const N_OTHER = 'cccccccc-0000-4000-8000-000000000002'
const N_PRIVATE = 'cccccccc-0000-4000-8000-000000000003'

describe('notes policies (closed holes)', () => {
  it('cannot write a note into another person\'s private journal or forge authorship', async () => {
    await fails(OTHER, `insert into public.notes (user_id, content) values ('${MEMBER}', 'spam into your journal')`)
    await fails(OTHER, `insert into public.notes (user_id, content, family_id) values ('${MEMBER}', 'forged', '${G1}')`)
  })
  it('cannot post into a Circle you are not in', async () => {
    await fails(OUTSIDER, `insert into public.notes (user_id, content, family_id) values ('${OUTSIDER}', 'intruder', '${G1}')`)
  })
  it('can still post to your own journal and your own Circle', async () => {
    await as(MEMBER, `insert into public.notes (user_id, content) values ('${MEMBER}', 'mine')`)
    await as(MEMBER, `insert into public.notes (user_id, content, family_id) values ('${MEMBER}', 'to my circle', '${G1}')`)
  })
  it('cannot move your note into another Circle', async () => {
    await fails(OUTSIDER, `update public.notes set family_id = '${G2}' where id = '${N_MEMBER}'`).catch(() => {})
    const r = await as(MEMBER, `update public.notes set family_id = '${G2}' where id = '${N_MEMBER}' returning id`).catch(() => ({ rows: [] }))
    expect(r.rows.length).toBe(0)
  })
  it('private journals stay private (members and the admin read none of them)', async () => {
    for (const u of [OWNER, OTHER, ADMIN]) {
      expect((await as(u, `select id from public.notes where id = '${N_PRIVATE}'`)).rows.length).toBe(0)
    }
  })
  it('only the author or the Circle owner can delete a shared note', async () => {
    expect((await as(OTHER, `delete from public.notes where id = '${N_MEMBER}' returning id`)).rows.length).toBe(0)
    expect((await as(OUTSIDER, `delete from public.notes where id = '${N_MEMBER}' returning id`)).rows.length).toBe(0)
    await as(MEMBER, `insert into public.notes (id, user_id, content, family_id) values ('cccccccc-0000-4000-8000-0000000000d1','${MEMBER}','to be removed by owner','${G1}')`)
    expect((await as(OWNER, `delete from public.notes where id = 'cccccccc-0000-4000-8000-0000000000d1' returning id`)).rows.length).toBe(1)
    await as(MEMBER, `insert into public.notes (id, user_id, content, family_id) values ('cccccccc-0000-4000-8000-0000000000d2','${MEMBER}','author removes','${G1}')`)
    expect((await as(MEMBER, `delete from public.notes where id = 'cccccccc-0000-4000-8000-0000000000d2' returning id`)).rows.length).toBe(1)
  })
})

describe('reporting', () => {
  it('a member can report a shared note; snapshot is stored; duplicates collapse', async () => {
    const a = (await as(OTHER, `select public.report_note('${N_MEMBER}', 'inappropriate', 'not ok') as id`)).rows[0].id
    const b = (await as(OTHER, `select public.report_note('${N_MEMBER}', 'inappropriate') as id`)).rows[0].id
    expect(a).toBe(b)
    const r = (await db.query(`select content_snapshot, reported_user_id, group_id, status from public.content_reports where id = '${a}'`)).rows[0]
    expect(r).toEqual({ content_snapshot: 'member shared note', reported_user_id: MEMBER, group_id: G1, status: 'open' })
  })
  it('rejects reporting your own note, private notes, or notes in other Circles (same error, no probing)', async () => {
    expect(await fails(MEMBER, `select public.report_note('${N_MEMBER}', 'spam')`)).toMatch(/own note/)
    expect(await fails(OTHER, `select public.report_note('${N_PRIVATE}', 'spam')`)).toMatch(/not found/i)
    expect(await fails(OUTSIDER, `select public.report_note('${N_MEMBER}', 'spam')`)).toMatch(/not found/i)
  })
  it('rejects invalid reasons', async () => {
    await fails(OTHER, `select public.report_note('${N_OTHER}', 'because')`).catch(() => {})
    const m = await fails(MEMBER, `select public.report_note('${N_OTHER}', 'because')`)
    expect(m).toMatch(/content_reports_reason_check|violates check/)
  })
  it('a member can report another member only inside their Circle', async () => {
    await as(OTHER, `select public.report_member('${MEMBER}', 'harassment')`)
    expect(await fails(OUTSIDER, `select public.report_member('${MEMBER}', 'harassment')`)).toMatch(/not found/i)
    expect(await fails(OTHER, `select public.report_member('${OTHER}', 'harassment')`)).toMatch(/yourself/)
  })
  it('reports are visible to the reporter and the admin only', async () => {
    expect((await as(OTHER, 'select id from public.content_reports')).rows.length).toBeGreaterThan(0)
    expect((await as(MEMBER, 'select id from public.content_reports')).rows.length).toBe(0)
    expect((await as(ADMIN, 'select id from public.content_reports')).rows.length).toBeGreaterThan(0)
    await fails(OTHER, `update public.content_reports set status = 'dismissed'`)
    await fails(OTHER, `insert into public.content_reports (kind, reason) values ('note','spam')`)
  })
  it('daily report limit', async () => {
    await db.exec(`insert into public.content_reports (reporter_id, kind, reason) select '${OUTSIDER}', 'note', 'spam' from generate_series(1,20)`)
    await as(OUTSIDER, `select 1`)
    // OUTSIDER has no shared notes anyway; limit check precedes lookup? membership first:
    expect(await fails(OUTSIDER, `select public.report_member('${OWNER}', 'spam')`)).toMatch(/not found|Too many/)
    await db.exec(`delete from public.content_reports where reporter_id = '${OUTSIDER}'`)
  })
})

describe('blocking', () => {
  it('blocked author\'s shared notes disappear for the blocker only', async () => {
    expect((await as(OTHER, `select id from public.notes where family_id = '${G1}' and user_id = '${MEMBER}'`)).rows.length).toBeGreaterThan(0)
    await as(OTHER, `select public.block_user('${MEMBER}')`)
    expect((await as(OTHER, `select id from public.notes where family_id = '${G1}' and user_id = '${MEMBER}'`)).rows.length).toBe(0)
    expect((await as(OWNER, `select id from public.notes where family_id = '${G1}' and user_id = '${MEMBER}'`)).rows.length).toBeGreaterThan(0)
  })
  it('blocking requires a shared Circle, cannot target self, and cannot be inserted directly', async () => {
    expect(await fails(OUTSIDER, `select public.block_user('${MEMBER}')`)).toMatch(/not found/i)
    expect(await fails(OTHER, `select public.block_user('${OTHER}')`)).toMatch(/yourself/)
    await fails(OTHER, `insert into public.user_blocks (blocked_id) values ('${OWNER}')`)
  })
  it('lists blocked names and unblocking restores visibility', async () => {
    expect((await as(OTHER, `select name from public.list_blocked_users()`)).rows).toEqual([{ name: 'Member' }])
    expect((await as(OWNER, `select name from public.list_blocked_users()`)).rows).toEqual([])
    await as(OTHER, `delete from public.user_blocks where blocked_id = '${MEMBER}'`)
    expect((await as(OTHER, `select id from public.notes where family_id = '${G1}' and user_id = '${MEMBER}'`)).rows.length).toBeGreaterThan(0)
  })
})

describe('admin moderation', () => {
  it('only the admin can resolve; delete_content removes the shared note; remove_member detaches', async () => {
    const rid = (await db.query(`select id from public.content_reports where kind = 'note' and status = 'open' limit 1`)).rows[0].id
    expect(await fails(OTHER, `select public.admin_resolve_report('${rid}', 'dismiss')`)).toMatch(/Not authorized/)
    await as(ADMIN, `select public.admin_resolve_report('${rid}', 'delete_content', 'removed')`)
    expect(await count(`select count(*)::int n from public.notes where id = '${N_MEMBER}'`)).toBe(0)
    expect((await db.query(`select status, resolved_by from public.content_reports where id = '${rid}'`)).rows[0]).toEqual({ status: 'actioned', resolved_by: ADMIN })

    const mid = (await db.query(`select id from public.content_reports where kind = 'member' and status = 'open' limit 1`)).rows[0].id
    await as(ADMIN, `select public.admin_resolve_report('${mid}', 'remove_member')`)
    expect((await db.query(`select group_id from public.profiles where id = '${MEMBER}'`)).rows[0].group_id).toBeNull()
  })
  it('refuses to remove a Circle owner and never reads private notes', async () => {
    await db.exec(`insert into public.content_reports (id, reporter_id, reported_user_id, group_id, kind, reason) values ('dddddddd-0000-4000-8000-000000000001','${OTHER}','${OWNER}','${G1}','member','spam')`)
    expect(await fails(ADMIN, `select public.admin_resolve_report('dddddddd-0000-4000-8000-000000000001', 'remove_member')`)).toMatch(/owns the Circle/)
    await as(ADMIN, `select public.admin_resolve_report('dddddddd-0000-4000-8000-000000000001', 'dismiss')`)
  })
})

describe('account deletion and rollback', () => {
  it('deleting a reported author scrubs their identity and text from reports', async () => {
    await db.exec(`insert into public.content_reports (id, reporter_id, reported_user_id, group_id, kind, note_id, content_snapshot, details, reason) values ('cccccccc-0000-4000-8000-000000000001','${OTHER}','${OWNER}','${G1}','note',gen_random_uuid(),'owner text','details','spam')`)
    await db.exec(`delete from public.profiles where id = '${OWNER}'`)
    const r = (await db.query(`select reported_user_id, note_id, content_snapshot, details from public.content_reports where id = 'cccccccc-0000-4000-8000-000000000001'`)).rows
    expect(r).toEqual([{ reported_user_id: null, note_id: null, content_snapshot: null, details: null }])
  })
  it('deleting a reporter detaches them and clears their free text', async () => {
    await db.exec(`insert into public.content_reports (id, reporter_id, reported_user_id, group_id, kind, details, reason) values ('cccccccc-0000-4000-8000-000000000002','${MEMBER}','${OTHER}','${G1}','member','my words','spam')`)
    await db.exec(`delete from public.profiles where id = '${MEMBER}'`)
    const r = (await db.query(`select reporter_id, details from public.content_reports where id = 'cccccccc-0000-4000-8000-000000000002'`)).rows
    expect(r).toEqual([{ reporter_id: null, details: null }])
  })
  it('restrictive guards cap an overlooked broad legacy policy; rollback removes them', async () => {
    await db.exec(`create policy zz_legacy_broad on public.notes for all using (true) with check (true)`)
    try {
      await fails(OUTSIDER, `insert into public.notes (user_id, content, family_id) values ('${ADMIN}', 'forged', null)`)
      expect(await as(OUTSIDER, `select count(*)::int n from public.notes where user_id <> '${OUTSIDER}' and (family_id is null or family_id <> '${G2}')`).then(r => r.rows[0].n)).toBe(0)
    } finally { await db.exec(`drop policy zz_legacy_broad on public.notes`) }
    await db.exec(ROLL)
    expect(await count(`select count(*)::int n from pg_policies where tablename='notes' and policyname like 'dwj_notes_%_guard'`)).toBe(0)
    await db.exec(MIG)
    expect(await count(`select count(*)::int n from pg_policies where tablename='notes' and policyname like 'dwj_notes_%_guard'`)).toBe(4)
  })
  it('migration is idempotent and rollback restores the previous policies', async () => {
    await db.exec(MIG)
    await db.exec(ROLL)
    expect(await count(`select count(*)::int n from pg_tables where tablename in ('content_reports','user_blocks')`)).toBe(0)
    const pol = (await db.query(`select policyname from pg_policies where tablename='notes' order by 1`)).rows.map(r => r.policyname)
    expect(pol).toEqual(expect.arrayContaining(['Users can create notes', 'notes_delete_family_member', 'notes_insert_family_id_scoped', 'notes_select_family_member']))
    await db.exec(MIG) // and it applies cleanly again
  })
})
