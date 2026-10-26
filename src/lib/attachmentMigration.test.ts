// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { documentTypes, maxDocumentSize } from './loanDocuments'

const alice = '00000000-0000-4000-8000-000000000001'
const bob = '00000000-0000-4000-8000-000000000002'
const outsider = '00000000-0000-4000-8000-000000000003'
const loan = '00000000-0000-4000-8000-000000000004'
const document = '00000000-0000-4000-8000-000000000005'
const version = '00000000-0000-4000-8000-000000000006'
const path = `${alice}/${loan}/${document}/${version}`
let database: PGlite

beforeAll(async () => {
  database = new PGlite()
  await database.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;
    create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz);
    create table auth.identities(user_id uuid, provider text, identity_data jsonb);
    create schema storage;
    create table storage.buckets(
      id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]
    );
    create table storage.objects(
      bucket_id text references storage.buckets(id), name text,
      primary key(bucket_id, name)
    );
    alter table storage.objects enable row level security;
    grant usage on schema auth, storage to anon, authenticated;
    grant all on storage.objects to anon, authenticated;
    create policy unrelated_broad_policy on storage.objects for all to public
      using (true) with check (true);
    insert into storage.buckets(id, name, public) values ('other-bucket', 'other-bucket', false);
  `)
  for (const migration of ['202610260001_invite_access.sql', '202610260004_private_attachments.sql']) {
    await database.exec(await readFile(new URL(`../../supabase/migrations/${migration}`, import.meta.url), 'utf8'))
  }
  await database.exec(`
    create table public.ledger_records(owner_id uuid);
    create table private.ledger_write_receipts(owner_id uuid);
    create table private.ledger_setup_receipts(owner_id uuid);
  `)
  await database.exec(await readFile(
    new URL('../../supabase/migrations/202610260009_owner_server_data_deletion.sql', import.meta.url), 'utf8',
  ))
  for (const [id, email] of [[alice, 'alice@example.com'], [bob, 'bob@example.com'], [outsider, 'outsider@example.com']]) {
    await database.query('insert into auth.users values ($1, $2, now())', [id, email])
    await database.query("insert into auth.identities values ($1, 'google', $2)", [id, { email, email_verified: true }])
  }
  await database.exec("insert into private.ledger_invites(email) values ('alice@example.com'), ('bob@example.com');")
}, 30000)

afterAll(async () => { await database?.close() })

async function asUser<T>(id: string | null, operation: () => Promise<T>): Promise<T> {
  await database.exec(`set role ${id ? 'authenticated' : 'anon'};`)
  await database.query("select set_config('request.jwt.claim.sub', $1, false)", [id ?? ''])
  try { return await operation() } finally { await database.exec('reset role;') }
}

function insert(name: string, bucket = 'ledger-attachments') {
  return database.query('insert into storage.objects(bucket_id, name) values ($1, $2)', [bucket, name])
}

describe('private attachment policies', () => {
  it('creates a private bucket with limits matching local attachment validation', async () => {
    const result = await database.query<{ public: boolean; file_size_limit: number; allowed_mime_types: string[] }>(
      "select public, file_size_limit, allowed_mime_types from storage.buckets where id = 'ledger-attachments'",
    )
    expect(result.rows[0].public).toBe(false)
    expect(Number(result.rows[0].file_size_limit)).toBe(maxDocumentSize)
    expect(result.rows[0].allowed_mime_types).toEqual(documentTypes)
  })

  it('allows an invited owner to insert/read a version, but another member cannot read or forge its path', async () => {
    await asUser(alice, async () => {
      await insert(path)
      expect((await database.query('select name from storage.objects')).rows).toEqual([{ name: path }])
    })
    await asUser(bob, async () => {
      expect((await database.query('select * from storage.objects')).rows).toEqual([])
      await expect(insert(`${alice}/${loan}/${document}/${bob}`)).rejects.toThrow('row-level security')
      await insert(`${bob}/${loan}/${document}/${version}`)
      expect((await database.query('select name from storage.objects')).rows).toEqual([
        { name: `${bob}/${loan}/${document}/${version}` },
      ])
    })
  })

  it('denies anonymous and uninvited access despite unrelated permissive policies', async () => {
    for (const id of [null, outsider]) {
      await asUser(id, async () => {
        await expect(database.query("select * from storage.objects where bucket_id = 'ledger-attachments'"))
          .resolves.toMatchObject({ rows: [] })
        await expect(insert(`${id ?? alice}/${loan}/${document}/${outsider}`)).rejects.toThrow()
      })
    }
  })

  it('blocks overwrites and moves, but allows owners to delete only their own versions', async () => {
    await asUser(alice, async () => {
      expect((await database.query('update storage.objects set name = $1 where name = $2 returning *', [
        `${alice}/${loan}/${document}/${alice}`, path,
      ])).rows).toEqual([])
      expect((await database.query('update storage.objects set bucket_id = $1 where name = $2 returning *', [
        'other-bucket', path,
      ])).rows).toEqual([])
      expect((await database.query('delete from storage.objects where name = $1 returning name', [path])).rows)
        .toEqual([{ name: path }])
    })
    await insert(path)
    await asUser(bob, async () => {
      expect((await database.query('delete from storage.objects where name = $1 returning *', [path])).rows).toEqual([])
    })
  })

  it('rejects malformed paths, traversal, extra segments and filenames', async () => {
    await asUser(alice, async () => {
      for (const name of [
        `${alice}/../${document}/${version}`, `${path}/extra`, `${alice}/${loan}/${document}/file.pdf`,
        `${alice}/${loan}`, `${alice}//${document}/${version}`,
      ]) await expect(insert(name)).rejects.toThrow('row-level security')
    })
  })

  it('revocation prevents existing reads and new uploads', async () => {
    await database.exec("update private.ledger_invites set active = false where email = 'alice@example.com'")
    try {
      await asUser(alice, async () => {
        expect((await database.query('select * from storage.objects')).rows).toEqual([])
        await expect(insert(`${alice}/${loan}/${document}/${alice}`)).rejects.toThrow('row-level security')
      })
    } finally {
      await database.exec("update private.ledger_invites set active = true where email = 'alice@example.com'")
    }
  })

  it('leaves unrelated bucket policies unchanged', async () => {
    await asUser(bob, async () => {
      await insert('unrelated-object', 'other-bucket')
      expect((await database.query("delete from storage.objects where bucket_id = 'other-bucket' returning name")).rows)
        .toEqual([{ name: 'unrelated-object' }])
    })
  })

  it('the policy helper returns only caller-scoped access and denies unverified Google identities', async () => {
    for (const id of [null, bob, outsider]) {
      await asUser(id, async () => {
        const result = await database.query<{ allowed: boolean }>('select public.can_access_ledger_attachment($1) as allowed', [path])
        expect(result.rows[0].allowed).toBe(false)
      })
    }
    await database.query("update auth.identities set identity_data = $1 where user_id = $2", [
      { email: 'alice@example.com', email_verified: false }, alice,
    ])
    try {
      await asUser(alice, async () => {
        expect((await database.query('select * from storage.objects')).rows).toEqual([])
        await expect(insert(`${alice}/${loan}/${document}/${alice}`)).rejects.toThrow('row-level security')
      })
    } finally {
      await database.query("update auth.identities set identity_data = $1 where user_id = $2", [
        { email: 'alice@example.com', email_verified: true }, alice,
      ])
    }
  })
})
