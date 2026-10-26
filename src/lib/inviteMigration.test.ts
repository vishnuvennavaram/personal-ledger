// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const alice = '00000000-0000-4000-8000-000000000001'
const bob = '00000000-0000-4000-8000-000000000002'
let database: PGlite

beforeAll(async () => {
  database = new PGlite()
  await database.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);
    create table auth.identities (user_id uuid, provider text, identity_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;
  `)
  const migration = await readFile(new URL('../../supabase/migrations/202610260001_invite_access.sql', import.meta.url), 'utf8')
  await database.exec(migration)
  await database.exec(`
    insert into auth.users values
      ('${alice}', 'alice@example.com', now()),
      ('${bob}', 'bob@example.com', now());
    insert into auth.identities values
      ('${alice}', 'google', '{"email":"alice@example.com","email_verified":true}'),
      ('${bob}', 'google', '{"email":"bob@example.com","email_verified":true}');
    insert into private.ledger_invites (email) values ('alice@example.com');
  `)
}, 30000)

afterAll(async () => { await database?.close() })

async function member(userId: string) {
  await database.exec(`set role authenticated; set request.jwt.claim.sub = '${userId}';`)
  try {
    const result = await database.query<{ allowed: boolean }>('select public.is_ledger_member() as allowed')
    return result.rows[0].allowed
  } finally {
    await database.exec('reset role;')
  }
}

describe('invite access SQL', () => {
  it('permits an invited verified Google account and denies an uninvited account', async () => {
    expect(await member(alice)).toBe(true)
    expect(await member(bob)).toBe(false)
  })

  it('rejects anonymous RPC calls and direct invite-table reads or writes', async () => {
    await database.exec('set role anon;')
    await expect(database.query('select public.is_ledger_member()')).rejects.toThrow('permission denied')
    await database.exec('set role authenticated;')
    await expect(database.query('select * from private.ledger_invites')).rejects.toThrow('permission denied')
    await expect(database.query("insert into private.ledger_invites(email) values ('bob@example.com')")).rejects.toThrow('permission denied')
    await database.exec('reset role;')
  })

  it('denies a revoked invitation', async () => {
    await database.exec("update private.ledger_invites set active = false where email = 'alice@example.com'")
    expect(await member(alice)).toBe(false)
    await database.exec("update private.ledger_invites set active = true where email = 'alice@example.com'")
  })

  it('denies an account whose email is not confirmed', async () => {
    await database.query('update auth.users set email_confirmed_at = null where id = $1', [alice])
    expect(await member(alice)).toBe(false)
    await database.query('update auth.users set email_confirmed_at = now() where id = $1', [alice])
    expect(await member(alice)).toBe(true)
  })

  it('denies unverified identities, non-Google identities, and mismatched identity emails', async () => {
    for (const identity of [
      { provider: 'google', data: { email: 'alice@example.com', email_verified: false } },
      { provider: 'email', data: { email: 'alice@example.com', email_verified: true } },
      { provider: 'google', data: { email: 'different@example.com', email_verified: true } },
    ]) {
      await database.query('update auth.identities set provider = $1, identity_data = $2 where user_id = $3', [
        identity.provider, identity.data, alice,
      ])
      expect(await member(alice)).toBe(false)
    }
    await database.query('update auth.identities set provider = $1, identity_data = $2 where user_id = $3', [
      'google', { email: 'alice@example.com', email_verified: true }, alice,
    ])
    expect(await member(alice)).toBe(true)
  })
})
