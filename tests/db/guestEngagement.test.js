// Real-Postgres (PGlite) tests for 20261224000001_guest_engagement_and_sync.sql,
// applied verbatim on top of 20261222000001.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'

const HERE = dirname(fileURLToPath(import.meta.url))
const MIG = f => join(HERE, '..', '..', 'supabase', f)
const M1 = MIG('migrations/20261222000001_auth_reliability_and_admin_stats.sql')
const M2 = MIG('migrations/20261224000001_guest_engagement_and_sync.sql')
const R2 = MIG('rollback/20261224000001_guest_engagement_and_sync_rollback.sql')

const ADMIN = 'aaaaaaaa-0000-4000-8000-000000000001'
const ALICE = 'aaaaaaaa-0000-4000-8000-000000000002'
const BOB = 'aaaaaaaa-0000-4000-8000-000000000003'
const D1 = '11111111-1111-4111-8111-111111111111'
const D2 = '22222222-2222-4222-8222-222222222222'
const D3 = '33333333-3333-4333-8333-333333333333'

const FIXTURE = `
create role anon; create role authenticated;
create schema auth;
create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz,
  created_at timestamptz not null default now(), raw_user_meta_data jsonb default '{}'::jsonb);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('req.uid', true), '')::uuid $$;
create table public.profiles (id uuid primary key references auth.users(id) on delete cascade,
  name text, email text, group_id uuid, onboarding_complete boolean default false, created_at timestamptz default now());
create table public.groups (id uuid primary key, name text, owner_id uuid, created_at timestamptz default now());
create table public.group_verse (id uuid primary key default gen_random_uuid(), group_id uuid, verse_date date);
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
const q = (sql, p) => db.query(sql, p)
const log = (event, sid, detail = null) => as(null, 'anon', () => q('select public.log_funnel_event($1,$2,$3,$4)', [event, sid, 'web', detail]))
const S1 = 'session1-aaaa-bbbb-cccc-000000000001'
const S2 = 'session2-aaaa-bbbb-cccc-000000000002'
const S3 = 'session3-aaaa-bbbb-cccc-000000000003'

beforeAll(async () => {
  db = new PGlite()
  await db.exec(FIXTURE)
  await db.exec(readFileSync(M1, 'utf8'))
  await db.exec(readFileSync(M2, 'utf8'))
})

beforeEach(async () => {
  await db.exec(`reset role;
    truncate public.funnel_events, public.user_devotional_state, public.analytics, public.group_verse restart identity cascade;
    truncate public.groups, public.profiles, auth.users cascade;
    insert into auth.users (id, email, email_confirmed_at) values ('${ADMIN}','a@t.test',now()),('${ALICE}','al@t.test',now()),('${BOB}','b@t.test',now());`)
})

describe('widened funnel whitelist', () => {
  it('accepts the new guest events from anon', async () => {
    for (const e of ['guest_dinner_started', 'guest_dinner_completed', 'guest_returning', 'guest_topic', 'explore_view', 'join_view', 'magic_link_sent', 'magic_link_error']) await log(e, S1)
    expect((await q('select count(*)::int n from public.funnel_events')).rows[0].n).toBe(8)
  })
  it('still rejects free text, bad sessions and unknown events', async () => {
    await log('please pray for my brother', S1)
    await log('guest_topic', 'x')
    await log('guest_topic', S1, 'Grief & Loss with spaces')
    const r = await q('select event, detail from public.funnel_events')
    expect(r.rows).toEqual([{ event: 'guest_topic', detail: null }]) // event kept, unsafe detail dropped, others rejected
  })
  it('table remains unreachable directly', async () => {
    await expect(as(null, 'anon', () => q('select * from public.funnel_events'))).rejects.toThrow(/permission denied/i)
  })
})

describe('merge_my_devotional_state', () => {
  const merge = (uid, fav, done) => as(uid, 'authenticated', () => q('select public.merge_my_devotional_state($1::text[], $2::text[]) as r', [fav, done]))

  it('stores ids and returns the union, with no duplicates, idempotently', async () => {
    const a = await merge(ALICE, [D1, D2], [D1])
    expect(a.rows[0].r.favorites.sort()).toEqual([D1, D2])
    const b = await merge(ALICE, [D2, D3], [D1, D3])
    expect(b.rows[0].r.favorites.sort()).toEqual([D1, D2, D3])
    expect(b.rows[0].r.completed.sort()).toEqual([D1, D3])
    const c = await merge(ALICE, [D2, D3], [D1, D3])
    expect(c.rows[0].r).toEqual(b.rows[0].r)
    expect((await q(`select count(*)::int n from public.user_devotional_state where user_id = '${ALICE}'`)).rows[0].n).toBe(1)
  })
  it('rejects anything that is not a dinner id (no free-text storage)', async () => {
    const r = await merge(ALICE, [D1, 'my private prayer text', "x'; drop table y;--"], [])
    expect(r.rows[0].r.favorites).toEqual([D1])
  })
  it('caps stored ids', async () => {
    const many = Array.from({ length: 700 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`)
    const r = await merge(ALICE, many, [])
    expect(r.rows[0].r.favorites.length).toBe(500)
  })
  it('each user only ever reaches their own row', async () => {
    await merge(ALICE, [D1], [])
    const b = await merge(BOB, [D2], [])
    expect(b.rows[0].r.favorites).toEqual([D2])
    const rows = await q('select user_id, favorites from public.user_devotional_state order by user_id')
    expect(rows.rows).toHaveLength(2)
  })
  it('is not callable by anon and the table is not directly readable', async () => {
    await expect(as(null, 'anon', () => q(`select public.merge_my_devotional_state('{}','{}')`))).rejects.toThrow(/permission denied/i)
    await expect(as(ALICE, 'authenticated', () => q('select * from public.user_devotional_state'))).rejects.toThrow(/permission denied/i)
  })
})

describe('admin_engagement_summary', () => {
  it('estimates guest engagement and conversion from anonymous sessions', async () => {
    await log('come_view', S1); await log('guest_dinner_started', S1, 'hope'); await log('guest_topic', S1, 'hope')
    await log('guest_dinner_completed', S1, 'hope'); await log('signup_ok', S1)
    await log('guest_dinner_started', S2, 'grief_and_loss'); await log('guest_topic', S2, 'grief_and_loss'); await log('guest_returning', S2)
    await log('explore_view', S3)
    await log('signup_error', S3, 'over_email_send_rate_limit'); await log('login_unconfirmed', S3, 'email_not_confirmed'); await log('signup_error', S3, 'over_email_send_rate_limit')
    await q(`insert into public.analytics (user_id, event) values ('${ALICE}','verse_loaded'),('${ALICE}','verse_loaded'),('${ALICE}','prayer_completed')`)
    await q(`insert into public.groups (id, name) values ('bbbbbbbb-0000-4000-8000-000000000001','C1'),('bbbbbbbb-0000-4000-8000-000000000002','C2')`)
    await q(`insert into public.group_verse (group_id, verse_date) values ('bbbbbbbb-0000-4000-8000-000000000001', current_date),('bbbbbbbb-0000-4000-8000-000000000002', current_date - 60)`)

    const s = (await as(ADMIN, 'authenticated', () => q('select public.admin_engagement_summary(30) as s'))).rows[0].s
    expect(s.guest_sessions).toBe(3)
    expect(s.guest_dinners_started).toBe(2)
    expect(s.guest_dinners_completed).toBe(1)
    expect(s.guest_returning_sessions).toBe(1)
    expect(s.guest_to_account_sessions).toBe(1)
    expect(s.member_dinners_started).toBe(2)
    expect(s.member_dinners_completed).toBe(1)
    expect(s.active_circles).toBe(1)
    expect(s.top_topics.map(t => t.topic).sort()).toEqual(['grief_and_loss', 'hope'])
    expect(s.failures.find(f => f.event === 'signup_error' && f.detail === 'over_email_send_rate_limit').count).toBe(2)
  })
  it('returns only aggregates, never session ids or user data', async () => {
    await log('come_view', S1)
    const s = (await as(ADMIN, 'authenticated', () => q('select public.admin_engagement_summary(30) as s'))).rows[0].s
    expect(JSON.stringify(s)).not.toContain(S1)
  })
  it('is admin-only', async () => {
    await expect(as(ALICE, 'authenticated', () => q('select public.admin_engagement_summary(30)'))).rejects.toThrow(/forbidden/)
    await expect(as(null, 'anon', () => q('select public.admin_engagement_summary(30)'))).rejects.toThrow(/permission denied/i)
  })
})

describe('migration safety', () => {
  it('is idempotent', async () => {
    await db.exec(readFileSync(M2, 'utf8'))
    await log('explore_view', S1)
    expect((await q('select count(*)::int n from public.funnel_events')).rows[0].n).toBe(1)
  })
  it('rollback restores the earlier whitelist and removes only its own objects', async () => {
    const fresh = new PGlite()
    await fresh.exec(FIXTURE); await fresh.exec(readFileSync(M1, 'utf8')); await fresh.exec(readFileSync(M2, 'utf8')); await fresh.exec(readFileSync(R2, 'utf8'))
    await fresh.exec(`select public.log_funnel_event('guest_topic','session1-aaaa-bbbb-cccc-000000000001','web','hope'); select public.log_funnel_event('come_view','session1-aaaa-bbbb-cccc-000000000001','web',null)`)
    const ev = await fresh.query('select event from public.funnel_events')
    expect(ev.rows).toEqual([{ event: 'come_view' }])
    const gone = await fresh.query(`select to_regclass('public.user_devotional_state') t, (select count(*)::int from pg_proc where proname in ('merge_my_devotional_state','admin_engagement_summary')) f`)
    expect(gone.rows[0]).toEqual({ t: null, f: 0 })
    const kept = await fresh.query(`select count(*)::int n from pg_proc where proname in ('admin_account_stats','ensure_my_profile')`)
    expect(kept.rows[0].n).toBe(2)
  })
})
