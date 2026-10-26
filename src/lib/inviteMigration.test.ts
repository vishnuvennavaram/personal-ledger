// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const alice = '00000000-0000-4000-8000-000000000001'
const bob = '00000000-0000-4000-8000-000000000002'
const admin = '00000000-0000-4000-8000-000000000003'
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
    insert into auth.users values ('${admin}', 'vennavaram45@gmail.com', now());
    insert into auth.identities values
      ('${admin}', 'google', '{"email":"vennavaram45@gmail.com","email_verified":true}');
    insert into private.ledger_invites (email) values ('vennavaram45@gmail.com');
  `)
  await database.exec(await readFile(new URL('../../supabase/migrations/202610260002_invite_admin.sql', import.meta.url), 'utf8'))
  await database.exec(await readFile(new URL('../../supabase/migrations/202610260003_private_records.sql', import.meta.url), 'utf8'))
  await database.exec('grant usage on schema auth to authenticated; grant execute on function auth.uid() to authenticated;')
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

  async function asUser<T>(id: string, operation: () => Promise<T>): Promise<T> {
    await database.exec(`set role authenticated; set request.jwt.claim.sub = '${id}';`)
    try {
      return await operation()
    } finally {
      await database.exec('reset role;')
    }
  }

  describe('administrator invitation management', () => {
    it('allows only the seeded administrator to inspect and update invitations', async () => {
      await asUser(admin, async () => {
        expect((await database.query<{ allowed: boolean }>('select public.is_ledger_admin() as allowed')).rows[0].allowed).toBe(true)
        await database.query('select public.set_ledger_invite($1, $2)', ['  NEW@example.com  ', true])
        const result = await database.query<{ email: string; active: boolean }>('select * from public.list_ledger_invites()')
        expect(result.rows).toContainEqual({ email: 'new@example.com', active: true })
        await database.query('select public.set_ledger_invite($1, $2)', ['new@example.com', false])
        expect((await database.query('select * from public.list_ledger_invites()')).rows)
          .toContainEqual({ email: 'new@example.com', active: false })
      })
    })

      describe('private cloud record foundation', () => {
        const record = { id: 'same-id', description: 'Alice private record', amount_paise: 12345 }

        it('isolates identical record IDs across owners, including the membership administrator', async () => {
          await asUser(alice, async () => {
            await database.query('insert into public.ledger_records(collection, record_id, data) values ($1, $2, $3)', [
              'transactions', record.id, record,
            ])
            expect((await database.query('select data from public.ledger_records')).rows).toEqual([{ data: record }])
          })
          await asUser(admin, async () => {
            expect((await database.query('select * from public.ledger_records')).rows).toEqual([])
            const result = await database.query('update public.ledger_records set deleted = true, data = null where record_id = $1 returning *', [record.id])
            expect(result.rows).toEqual([])
            await expect(database.query('insert into public.ledger_records(owner_id, collection, record_id, data) values ($1, $2, $3, $4)', [
              alice, 'transactions', 'forged', { id: 'forged' },
            ])).rejects.toThrow('row-level security')
            await database.query('insert into public.ledger_records(collection, record_id, data) values ($1, $2, $3)', [
              'transactions', record.id, { ...record, description: 'Admin own record' },
            ])
          })
          await asUser(alice, async () => {
            expect((await database.query('select data from public.ledger_records')).rows).toEqual([{ data: record }])
          })
        })

        it('denies anonymous and uninvited access, and revoked owners cannot read or write', async () => {
          await database.exec('set role anon;')
          try {
            await expect(database.query('select * from public.ledger_records')).rejects.toThrow('permission denied')
          } finally {
            await database.exec('reset role;')
          }
          await asUser(bob, async () => {
            expect((await database.query('select * from public.ledger_records')).rows).toEqual([])
            await expect(database.query("insert into public.ledger_records(collection, record_id, data) values ('loans', 'bob', '{\"id\":\"bob\"}')"))
              .rejects.toThrow('row-level security')
          })
          await database.query("update private.ledger_invites set active = false where email = 'alice@example.com'")
          try {
            await asUser(alice, async () => {
              expect((await database.query('select * from public.ledger_records')).rows).toEqual([])
              expect((await database.query('update public.ledger_records set data = $1 returning *', [record])).rows).toEqual([])
              await expect(database.query("insert into public.ledger_records(collection, record_id, data) values ('loans', 'new', '{\"id\":\"new\"}')"))
                .rejects.toThrow('row-level security')
            })
          } finally {
            await database.query("update private.ledger_invites set active = true where email = 'alice@example.com'")
          }
        })

        it('uses server write order, preserves deletion tombstones, and forbids client clock/revision/owner changes', async () => {
          await asUser(alice, async () => {
            const initial = await database.query<{ revision: number }>('select revision from public.ledger_records')
            expect(Number(initial.rows[0].revision)).toBe(1)
            await database.query('update public.ledger_records set data = $1', [{ ...record, description: 'Later server write' }])
            const updated = await database.query<{ revision: number; data: typeof record; updated_at: Date }>('select revision, data, updated_at from public.ledger_records')
            expect(Number(updated.rows[0].revision)).toBe(2)
            expect(updated.rows[0].data.description).toBe('Later server write')
            expect(updated.rows[0].updated_at).toBeTruthy()
            for (const assignment of [
              "owner_id = '00000000-0000-4000-8000-000000000002'",
              "updated_at = '2099-01-01'", 'revision = 999', "record_id = 'other'", "collection = 'loans'",
            ]) {
              await expect(database.query(`update public.ledger_records set ${assignment}`)).rejects.toThrow('permission denied')
            }
            await expect(database.query('delete from public.ledger_records')).rejects.toThrow('permission denied')
            await database.query('update public.ledger_records set deleted = true, data = null')
            const tombstone = await database.query<{ deleted: boolean; data: unknown; revision: number }>('select deleted, data, revision from public.ledger_records')
            expect(tombstone.rows[0].deleted).toBe(true)
            expect(tombstone.rows[0].data).toBeNull()
            expect(Number(tombstone.rows[0].revision)).toBe(3)
            await database.query('update public.ledger_records set deleted = false, data = $1', [record])
          })
        })

        it('checks collection, envelope ID, singleton IDs and deletion shape', async () => {
          await asUser(alice, async () => {
            for (const [collection, id, data, deleted] of [
              ['unknown', 'one', { id: 'one' }, false],
              ['loans', 'one', { id: 'different' }, false],
              ['loans', 'one', {}, false],
              ['loans', 'one', { id: null }, false],
              ['loans', 'one', [], false],
              ['loans', 'one', null, false],
              ['loans', 'one', { id: 'one' }, true],
              ['equityPortfolio', 'wrong', { id: 'wrong' }, false],
              ['homeLoans', 'wrong', { id: 'wrong' }, false],
            ]) {
              await expect(database.query('insert into public.ledger_records(collection, record_id, data, deleted) values ($1, $2, $3, $4)', [
                collection, id, data, deleted,
              ])).rejects.toThrow('check constraint')
            }
            for (const collection of [
              'loans', 'creditCards', 'cardPayments', 'equityContributions',
              'equityPortfolio', 'homeLoans', 'chits', 'insurancePolicies',
            ]) {
              await database.query('insert into public.ledger_records(collection, record_id, data) values ($1, $2, $3)', [
                collection, 'primary', { id: 'primary' },
              ])
            }
          })
        })
      })

    it('denies ordinary members and uninvited users even when they call RPCs directly', async () => {
      for (const id of [alice, bob]) {
        await asUser(id, async () => {
          expect((await database.query<{ allowed: boolean }>('select public.is_ledger_admin() as allowed')).rows[0].allowed).toBe(false)
          await expect(database.query('select * from public.list_ledger_invites()')).rejects.toThrow('Administrator access required')
          await expect(database.query('select public.set_ledger_invite($1, $2)', ['bob@example.com', true]))
            .rejects.toThrow('Administrator access required')
          await expect(database.query('select * from private.ledger_admins')).rejects.toThrow('permission denied')
          await expect(database.query('insert into private.ledger_admins(user_id) values ($1)', [id])).rejects.toThrow('permission denied')
        })
      }
      expect(await member(bob)).toBe(false)
    })

    it('denies anonymous access to every admin function', async () => {
      await database.exec('set role anon;')
      try {
        for (const query of [
          'select public.is_ledger_admin()',
          'select * from public.list_ledger_invites()',
          "select public.set_ledger_invite('hacker@example.com', true)",
        ]) await expect(database.query(query)).rejects.toThrow('permission denied')
      } finally {
        await database.exec('reset role;')
      }
    })

    it('rejects invalid input and administrator revocation', async () => {
      await asUser(admin, async () => {
        for (const email of ['', 'not-email', 'a b@example.com', 'x'.repeat(255), null]) {
          await expect(database.query('select public.set_ledger_invite($1, $2)', [email, true]))
            .rejects.toThrow('valid email')
        }
        await expect(database.query('select public.set_ledger_invite($1, $2)', ['good@example.com', null]))
          .rejects.toThrow('valid email')
        await expect(database.query('select public.set_ledger_invite($1, $2)', ['VENNAVARAM45@gmail.com', false]))
          .rejects.toThrow('cannot be revoked')
      })
    })

    it('requires current verified membership even for a stored administrator UUID', async () => {
      await database.query('update private.ledger_invites set active = false where email = $1', ['vennavaram45@gmail.com'])
      try {
        await asUser(admin, async () => {
          await expect(database.query('select * from public.list_ledger_invites()')).rejects.toThrow('Administrator access required')
          await expect(database.query('select public.set_ledger_invite($1, $2)', ['bob@example.com', true]))
            .rejects.toThrow('Administrator access required')
        })
      } finally {
        await database.query('update private.ledger_invites set active = true where email = $1', ['vennavaram45@gmail.com'])
      }
    })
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
