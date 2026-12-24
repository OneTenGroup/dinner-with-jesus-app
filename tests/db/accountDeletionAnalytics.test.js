import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { PGlite } from '@electric-sql/pglite'

const HERE = dirname(fileURLToPath(import.meta.url))
const f = p => join(HERE, '..', '..', 'supabase', p)
const MIG = f('migrations/20261224000002_delete_analytics_with_account.sql')
const ROLL = f('rollback/20261224000002_delete_analytics_with_account_rollback.sql')
const A = 'aaaaaaaa-0000-4000-8000-000000000002'
const B = 'aaaaaaaa-0000-4000-8000-000000000003'

let db
beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon; create role authenticated;
    create schema auth;
    create table auth.users (id uuid primary key);
    create table public.profiles (id uuid primary key references auth.users(id) on delete cascade, name text);
    create table public.analytics (id bigserial primary key, user_id uuid, event text);  -- deliberately NO foreign key
    insert into auth.users values ('${A}'), ('${B}');
    insert into public.profiles values ('${A}', 'A'), ('${B}', 'B');
    insert into public.analytics (user_id, event) values ('${A}','x'),('${A}','y'),('${B}','z');
  `)
  await db.exec(readFileSync(MIG, 'utf8'))
})

describe('analytics removed with the account', () => {
  it('deleting the auth user (as delete_own_account does) removes only that user\'s events', async () => {
    await db.exec(`delete from auth.users where id = '${A}'`)
    const rows = (await db.query('select user_id from public.analytics')).rows
    expect(rows).toEqual([{ user_id: B }])
    expect((await db.query(`select count(*)::int n from public.profiles`)).rows[0].n).toBe(1)
  })
  it('is idempotent and rollback removes it', async () => {
    await db.exec(readFileSync(MIG, 'utf8'))
    await db.exec(readFileSync(ROLL, 'utf8'))
    const t = await db.query(`select count(*)::int n from pg_trigger where tgname = 'delete_analytics_with_profile'`)
    expect(t.rows[0].n).toBe(0)
  })
})
