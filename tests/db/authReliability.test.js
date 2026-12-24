// Real-Postgres (PGlite) tests for 20261222000001_auth_reliability_and_admin_stats.sql.
// The migration is applied VERBATIM. Roles and grants are exercised with
// `set role`, which is what makes the "anon cannot call admin functions"
// and "funnel table is unreachable directly" assertions meaningful.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'

const HERE = dirname(fileURLToPath(import.meta.url))
const MIGRATION = join(HERE, '..', '..', 'supabase', 'migrations', '20261222000001_auth_reliability_and_admin_stats.sql')
const ROLLBACK = join(HERE, '..', '..', 'supabase', 'rollback', '20261222000001_auth_reliability_and_admin_stats_rollback.sql')

const ADMIN = 'aaaaaaaa-0000-4000-8000-000000000001'
const ALICE = 'aaaaaaaa-0000-4000-8000-000000000002'
const BOB = 'aaaaaaaa-0000-4000-8000-000000000003'
const CAROL = 'aaaaaaaa-0000-4000-8000-000000000004' // confirmed, NO profile
const DAN = 'aaaaaaaa-0000-4000-8000-000000000005'   // unconfirmed, profile exists

const FIXTURE = `
create role anon; create role authenticated;
create schema auth;
create table auth.users (
  id uuid primary key, email text, email_confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  raw_user_meta_data jsonb default '{}'::jsonb
);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('req.uid', true), '')::uuid $$;
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text, email text, group_id uuid,
  onboarding_complete boolean default false, is_admin_flag boolean default false,
  created_at timestamptz not null default now()
);
create table public.groups (id uuid primary key, name text, owner_id uuid, created_at timestamptz default now());
create table public.analytics (id bigserial primary key, user_id uuid, event text, created_at timestamptz default now());
create function public.is_admin() returns boolean language sql stable security definer set search_path = '' as $$
  select auth.uid() = '${ADMIN}'::uuid $$;
grant usage on schema public to anon, authenticated;
grant usage on schema auth to anon, authenticated;
`

let db
async function as(uid, role, fn) {
  await db.exec(`reset role; select set_config('req.uid', '${uid ?? ''}', false); set role ${role};`)
  try { return await fn() } finally { await db.exec('reset role;') }
}
const q = (sql, params) => db.query(sql, params)

beforeAll(async () => {
  db = new PGlite()
  await db.exec(FIXTURE)
  await db.exec(readFileSync(MIGRATION, 'utf8'))
})

beforeEach(async () => {
  await db.exec(`
    reset role;
    truncate public.analytics, public.groups, public.profiles, auth.users restart identity cascade;
    truncate public.funnel_events restart identity;
    insert into auth.users (id, email, email_confirmed_at, created_at, raw_user_meta_data) values
      ('${ADMIN}','admin@t.test', now(), now() - interval '100 days', '{"name":"Admin"}'),
      ('${ALICE}','alice@t.test', now(), now() - interval '2 days',  '{"name":"Alice"}'),
      ('${BOB}','bob@t.test',     now(), now() - interval '20 days', '{"name":"Bob"}'),
      ('${CAROL}','carol@t.test', now(), now() - interval '1 day',   '{"name":"  Carol  "}'),
      ('${DAN}','dan@t.test',     null,  now() - interval '1 hour',  '{}');
    insert into public.profiles (id, name, email, onboarding_complete) values
      ('${ADMIN}','Admin','admin@t.test', true),
      ('${ALICE}','Alice','alice@t.test', true),
      ('${BOB}','Bob','bob@t.test', false),
      ('${DAN}','Dan','dan@t.test', false);
    insert into public.groups (id, name, owner_id) values ('bbbbbbbb-0000-4000-8000-000000000001','Circle',  '${ALICE}');
    update public.profiles set group_id = 'bbbbbbbb-0000-4000-8000-000000000001' where id in ('${ALICE}','${BOB}');
    insert into public.analytics (user_id, event) values
      ('${ALICE}','prayer_completed'), ('${ALICE}','prayer_completed'),
      ('${BOB}','discussion_marked'), ('${ALICE}','app_opened');
  `)
})

describe('ensure_my_profile', () => {
  it('creates the caller\'s OWN missing profile from auth metadata', async () => {
    const r = await as(CAROL, 'authenticated', () => q('select public.ensure_my_profile() as made'))
    expect(r.rows[0].made).toBe(true)
    const p = await q(`select id, name, email, group_id, onboarding_complete, is_admin_flag from public.profiles where id = '${CAROL}'`)
    expect(p.rows).toHaveLength(1)
    expect(p.rows[0]).toMatchObject({ name: 'Carol', email: 'carol@t.test', group_id: null, onboarding_complete: false, is_admin_flag: false })
  })

  it('is idempotent and never overwrites an existing profile', async () => {
    const r = await as(ALICE, 'authenticated', () => q('select public.ensure_my_profile() as made'))
    expect(r.rows[0].made).toBe(false)
    const p = await q(`select name, onboarding_complete, group_id from public.profiles where id = '${ALICE}'`)
    expect(p.rows[0]).toMatchObject({ name: 'Alice', onboarding_complete: true })
    expect(p.rows[0].group_id).not.toBeNull()
  })

  it('cannot create or touch anyone else\'s profile (identity comes only from auth.uid())', async () => {
    const before = (await q('select count(*)::int as n from public.profiles')).rows[0].n
    // Bob calls it; Carol (no profile) must remain without one.
    await as(BOB, 'authenticated', () => q('select public.ensure_my_profile()'))
    const carol = await q(`select 1 from public.profiles where id = '${CAROL}'`)
    expect(carol.rows).toHaveLength(0)
    expect((await q('select count(*)::int as n from public.profiles')).rows[0].n).toBe(before)
  })

  it('takes no arguments, so no caller can name a target', async () => {
    await expect(as(BOB, 'authenticated', () => q(`select public.ensure_my_profile('${CAROL}'::uuid)`))).rejects.toThrow()
  })

  it('grants no elevated privilege: admin check still false for the recovered user', async () => {
    await as(CAROL, 'authenticated', () => q('select public.ensure_my_profile()'))
    const r = await as(CAROL, 'authenticated', () => q('select public.is_admin() as a'))
    expect(r.rows[0].a).toBe(false)
  })

  it('rejects anonymous callers (no EXECUTE grant)', async () => {
    await expect(as(null, 'anon', () => q('select public.ensure_my_profile()'))).rejects.toThrow(/permission denied/i)
  })
})

describe('admin_account_stats', () => {
  it('counts auth accounts, not just profiles', async () => {
    const r = await as(ADMIN, 'authenticated', () => q('select public.admin_account_stats() as s'))
    const s = r.rows[0].s
    expect(s.registered).toBe(5)
    expect(s.profiles).toBe(4)
    expect(s.confirmed).toBe(4)
    expect(s.pending).toBe(1)
    expect(s.missing_profiles).toBe(1)
    expect(s.onboarded).toBe(2)
    expect(s.new_7d).toBe(3)   // alice, carol, dan
    expect(s.new_30d).toBe(4)  // + bob
    expect(s.new_90d).toBe(4)  // admin is 100 days old
    expect(s.circles).toBe(1)
    expect(s.completed_dinners).toBe(2)
    expect(s.active_7d).toBe(2)
  })

  it('is forbidden to non-admins and to anon', async () => {
    await expect(as(ALICE, 'authenticated', () => q('select public.admin_account_stats()'))).rejects.toThrow(/forbidden/)
    await expect(as(null, 'anon', () => q('select public.admin_account_stats()'))).rejects.toThrow(/permission denied/i)
  })

  it('fails closed when is_admin() returns NULL (authenticated role, no uid)', async () => {
    await expect(as(null, 'authenticated', () => q('select public.admin_account_stats()'))).rejects.toThrow(/forbidden/)
    await expect(as(null, 'authenticated', () => q('select * from public.admin_list_accounts(5,0)'))).rejects.toThrow(/forbidden/)
  })

  it('has no 500-row ceiling: counts 1,200 events exactly', async () => {
    await q(`insert into public.analytics (user_id, event) select '${ALICE}', 'prayer_completed' from generate_series(1, 1200)`)
    const r = await as(ADMIN, 'authenticated', () => q('select public.admin_account_stats() as s'))
    expect(r.rows[0].s.completed_dinners).toBe(1202)
    const ev = await as(ADMIN, 'authenticated', () => q(`select events from public.admin_event_counts(90) where event = 'prayer_completed'`))
    expect(Number(ev.rows[0].events)).toBe(1202)
  })
})

describe('admin_list_accounts', () => {
  it('lists every auth account (including one with no profile) with a total, newest first', async () => {
    const r = await as(ADMIN, 'authenticated', () => q('select * from public.admin_list_accounts(50, 0)'))
    expect(r.rows).toHaveLength(5)
    expect(Number(r.rows[0].total_count)).toBe(5)
    expect(r.rows[0].email).toBe('dan@t.test')
    const carol = r.rows.find(x => x.email === 'carol@t.test')
    expect(carol.has_profile).toBe(false)
    expect(carol.confirmed).toBe(true)
    expect(r.rows.find(x => x.email === 'dan@t.test').confirmed).toBe(false)
  })

  it('paginates and clamps the page size', async () => {
    const p1 = await as(ADMIN, 'authenticated', () => q('select * from public.admin_list_accounts(2, 0)'))
    const p2 = await as(ADMIN, 'authenticated', () => q('select * from public.admin_list_accounts(2, 2)'))
    const p3 = await as(ADMIN, 'authenticated', () => q('select * from public.admin_list_accounts(2, 4)'))
    expect([p1.rows.length, p2.rows.length, p3.rows.length]).toEqual([2, 2, 1])
    const ids = new Set([...p1.rows, ...p2.rows, ...p3.rows].map(r => r.id))
    expect(ids.size).toBe(5)
    const huge = await as(ADMIN, 'authenticated', () => q('select * from public.admin_list_accounts(100000, -5)'))
    expect(huge.rows.length).toBe(5)
  })

  it('is forbidden to non-admins', async () => {
    await expect(as(BOB, 'authenticated', () => q('select * from public.admin_list_accounts(50,0)'))).rejects.toThrow(/forbidden/)
  })
})

describe('admin aggregates', () => {
  it('daily active returns one row per day including zero days', async () => {
    const r = await as(ADMIN, 'authenticated', () => q('select * from public.admin_daily_active(7)'))
    expect(r.rows).toHaveLength(7)
    expect(Number(r.rows[6].active_users)).toBe(2) // today: alice + bob
  })

  it('group member counts are server-side', async () => {
    const r = await as(ADMIN, 'authenticated', () => q('select * from public.admin_group_member_counts()'))
    expect(r.rows).toHaveLength(1)
    expect(Number(r.rows[0].member_count)).toBe(2)
    expect(r.rows[0].owner_name).toBe('Alice')
  })
})

describe('anonymous funnel', () => {
  const SID = 'abcd1234-aaaa-bbbb-cccc-1234567890ab'
  const log = (event, sid = SID, platform = 'web', detail = null) =>
    as(null, 'anon', () => q('select public.log_funnel_event($1,$2,$3,$4)', [event, sid, platform, detail]))
  const count = async () => (await q('select count(*)::int as n from public.funnel_events')).rows[0].n

  it('records whitelisted events from anon', async () => {
    await log('landing_view'); await log('signup_start'); await log('signup_error', SID, 'ios', 'over_email_send_rate_limit'.slice(0, 40))
    expect(await count()).toBe(3)
  })

  it('silently drops non-whitelisted events (nothing free-form can be stored)', async () => {
    await log('my prayer is for my mother'); await log('login_ok\'; drop table x;--')
    expect(await count()).toBe(0)
  })

  it('drops malformed session ids and sanitizes platform and detail', async () => {
    await log('landing_view', 'x'); await log('landing_view', 'has spaces and an email a@b.c')
    expect(await count()).toBe(0)
    await log('signup_error', SID, 'toaster', 'Free text with spaces and bob@x.com')
    const r = await q('select platform, detail from public.funnel_events')
    expect(r.rows[0]).toEqual({ platform: null, detail: null })
  })

  it('table is unreachable directly for anon and authenticated', async () => {
    await expect(as(null, 'anon', () => q('select * from public.funnel_events'))).rejects.toThrow(/permission denied/i)
    await expect(as(ALICE, 'authenticated', () => q(`insert into public.funnel_events (event, session_id) values ('landing_view','abcd1234')`))).rejects.toThrow(/permission denied/i)
  })

  it('stores no user identity columns at all', async () => {
    const cols = (await q(`select column_name from information_schema.columns where table_name = 'funnel_events'`)).rows.map(r => r.column_name)
    expect(cols.sort()).toEqual(['created_at', 'detail', 'event', 'id', 'platform', 'session_id'])
  })

  it('summary is admin-only and counts distinct sessions', async () => {
    await log('landing_view'); await log('landing_view'); await log('landing_view', 'zzzz9999-aaaa-bbbb-cccc-1234567890ab')
    const r = await as(ADMIN, 'authenticated', () => q(`select * from public.admin_funnel_summary(30) where event = 'landing_view'`))
    expect(Number(r.rows[0].events)).toBe(3)
    expect(Number(r.rows[0].sessions)).toBe(2)
    await expect(as(ALICE, 'authenticated', () => q('select * from public.admin_funnel_summary(30)'))).rejects.toThrow(/forbidden/)
  })
})

describe('migration safety', () => {
  it('is idempotent (safe to apply twice)', async () => {
    await db.exec(readFileSync(MIGRATION, 'utf8'))
    const r = await as(ADMIN, 'authenticated', () => q('select public.admin_account_stats() as s'))
    expect(r.rows[0].s.registered).toBe(5)
  })

  it('rollback removes only what the migration added and leaves data intact', async () => {
    const fresh = new PGlite()
    await fresh.exec(FIXTURE)
    await fresh.exec(readFileSync(MIGRATION, 'utf8'))
    await fresh.exec(readFileSync(ROLLBACK, 'utf8'))
    const fns = await fresh.query(`select proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname='public' and proname in ('ensure_my_profile','admin_account_stats','admin_list_accounts','log_funnel_event','admin_funnel_summary','admin_event_counts','admin_daily_active','admin_group_member_counts')`)
    expect(fns.rows).toHaveLength(0)
    const t = await fresh.query(`select to_regclass('public.funnel_events') as t, to_regclass('public.profiles') as p`)
    expect(t.rows[0]).toEqual({ t: null, p: 'profiles' })
  })
})
