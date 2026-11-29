// supabase/migrations の SQL を、Supabase と同じ認証の仕組みを模した Postgres（PGlite）で検証する。
import { PGlite } from '@electric-sql/pglite'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const SHARE = 'AbCdEfGhIjKlMnOpQrSt_-'

// Supabase が用意している auth スキーマとロールの最小限の代用品
const SUPABASE_STUB = `
create role anon nologin;
create role authenticated nologin;
create schema auth;
grant usage on schema auth to anon, authenticated;
grant usage on schema public to anon, authenticated;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant execute on function auth.uid() to anon, authenticated;
alter default privileges in schema public grant all on tables to anon, authenticated;
alter default privileges in schema public grant execute on functions to anon, authenticated;
insert into auth.users values ('${A}'), ('${B}');
`

let db: PGlite

/** 指定したユーザー（null なら未ログイン）として SQL を実行する */
async function as<T = Record<string, unknown>>(user: string | null, sql: string, params: unknown[] = []) {
  await db.exec('reset role')
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [user ?? ''])
  await db.exec(`set role ${user ? 'authenticated' : 'anon'}`)
  try {
    return (await db.query<T>(sql, params)).rows
  } finally {
    await db.exec('reset role')
  }
}

beforeAll(async () => {
  db = new PGlite()
  await db.exec(SUPABASE_STUB)
  const dir = join(__dirname, '..', 'supabase', 'migrations')
  for (const f of readdirSync(dir).sort()) await db.exec(readFileSync(join(dir, f), 'utf8'))
})

describe('データベースのアクセス制御', () => {
  it('本人は自分の設定と記録を書き込める（user_id は自動で入る）', async () => {
    await as(A, `insert into public.settings (price_per_pack) values (620)`)
    await as(A, `insert into public.purchases (id, date, price, created_at) values
      ('aaaaaaaa-0000-4000-8000-000000000001', '2026-11-28', 620, now()),
      ('aaaaaaaa-0000-4000-8000-000000000002', '2026-11-29', 620, now())`)
    const rows = await as<{ user_id: string }>(A, `select user_id from public.purchases`)
    expect(rows).toHaveLength(2)
    expect(rows.every((r) => r.user_id === A)).toBe(true)
  })

  it('他人の記録と設定は見えない', async () => {
    expect(await as(B, `select * from public.purchases`)).toHaveLength(0)
    expect(await as(B, `select * from public.settings`)).toHaveLength(0)
  })

  it('他人の記録を書き換えられない', async () => {
    await as(B, `update public.purchases set price = 1`)
    await expect(
      as(B, `insert into public.purchases (id, user_id, date, price, created_at)
             values ('bbbbbbbb-0000-4000-8000-000000000001', '${A}', '2026-11-29', 1, now())`),
    ).rejects.toThrow()
    const rows = await as<{ price: number }>(A, `select price from public.purchases`)
    expect(rows.every((r) => r.price === 620)).toBe(true)
  })

  it('他人の id で記録を上書き（upsert）できない', async () => {
    await expect(
      as(B, `insert into public.purchases (id, date, price, created_at)
             values ('aaaaaaaa-0000-4000-8000-000000000001', '2026-11-29', 1, now())
             on conflict (id) do update set price = excluded.price`),
    ).rejects.toThrow()
  })

  it('ログインしていない人はテーブルを読めない', async () => {
    await expect(as(null, `select * from public.purchases`)).rejects.toThrow()
    await expect(as(null, `select * from public.shares`)).rejects.toThrow()
  })

  it('記録は物理削除できない（削除は deleted_at で表す）', async () => {
    await expect(as(A, `delete from public.purchases`)).rejects.toThrow()
  })

  it('不正な値は入らない', async () => {
    await expect(as(A, `update public.settings set price_per_pack = 0`)).rejects.toThrow()
    await expect(
      as(A, `insert into public.shares (id) values ('short')`),
    ).rejects.toThrow()
  })
})

describe('共有リンク', () => {
  it('共有していなければ、ログインなしでは何も読めない', async () => {
    const rows = await as<{ r: unknown }>(null, `select public.get_shared($1) as r`, [SHARE])
    expect(rows[0].r).toBeNull()
  })

  it('本人が共有を作ると、ログインなしで共有IDから読める（削除済みは出ない）', async () => {
    await as(A, `insert into public.shares (id) values ($1)`, [SHARE])
    await as(A, `update public.purchases set deleted_at = now()
                 where id = 'aaaaaaaa-0000-4000-8000-000000000002'`)
    const [{ r }] = await as<{ r: { settings: unknown; purchases: { date: string }[]; updatedAt: string } }>(
      null,
      `select public.get_shared($1) as r`,
      [SHARE],
    )
    expect(r.settings).toEqual({ pricePerPack: 620, monthlyGoalPacks: null })
    expect(r.purchases).toHaveLength(1)
    expect(r.purchases[0].date).toBe('2026-11-28')
    expect(typeof r.updatedAt).toBe('string')
  })

  it('共有は1人1件で、他人の共有は消せない', async () => {
    await expect(
      as(A, `insert into public.shares (id) values ('ZZZZZZZZZZZZZZZZZZZZZZ')`),
    ).rejects.toThrow()
    await as(B, `delete from public.shares`)
    const rows = await as(null, `select public.get_shared($1) as r`, [SHARE])
    expect(rows[0]).not.toEqual({ r: null })
  })

  it('本人が共有をやめると読めなくなる', async () => {
    await as(A, `delete from public.shares`)
    const rows = await as<{ r: unknown }>(null, `select public.get_shared($1) as r`, [SHARE])
    expect(rows[0].r).toBeNull()
  })
})
