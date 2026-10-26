// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const alice = '00000000-0000-4000-8000-000000000001'
const bob = '00000000-0000-4000-8000-000000000002'
const outsider = '00000000-0000-4000-8000-000000000003'
const operation = '00000000-0000-4000-8000-000000000010'
const laterOperation = '00000000-0000-4000-8000-000000000011'
const badOperation = '00000000-0000-4000-8000-000000000012'
let database: PGlite

beforeAll(async () => {
  database = new PGlite()
  await database.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz);
    create table auth.identities(user_id uuid, provider text, identity_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
    $$;
    grant usage on schema auth to anon, authenticated;
    create schema storage;
    create table storage.buckets(
      id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]
    );
    create table storage.objects(bucket_id text, name text);
  `)
  for (const file of [
    '202610260001_invite_access.sql', '202610260003_private_records.sql', '202610260004_private_attachments.sql',
    '202610260005_retry_safe_batches.sql',
    '202610260006_attachment_metadata.sql', '202610260007_cloud_snapshot.sql',
    '202610260008_conditional_setup.sql', '202610260009_owner_server_data_deletion.sql',
  ]) {
    await database.exec(await readFile(new URL(`../../supabase/migrations/${file}`, import.meta.url), 'utf8'))
  }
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

function change(recordId: string, description = 'Original', collection = 'transactions') {
  return { collection, record_id: recordId, data: { id: recordId, description }, deleted: false }
}

async function apply(id: string | null, changes: unknown) {
  return (await database.query<{ result: unknown }>('select public.apply_ledger_batch($1, $2) as result', [id, changes])).rows[0].result
}

describe('conditional complete-ledger setup', () => {
  beforeEach(async () => {
    await database.exec('delete from public.ledger_records; delete from private.ledger_write_receipts; delete from private.ledger_setup_receipts;')
  })
  afterEach(async () => {
    await database.exec('delete from public.ledger_records; delete from private.ledger_write_receipts; delete from private.ledger_setup_receipts;')
  })
  async function snapshot() {
    return (await database.query<{ value: unknown }>('select public.get_ledger_snapshot() as value')).rows[0].value
  }
  async function initialize(id: string, expected: unknown, desired: unknown) {
    return (await database.query<{ value: unknown }>('select public.initialize_ledger($1,$2,$3) as value', [id, expected, desired])).rows[0].value
  }
  async function cancel(id: string) {
    return (await database.query<{ value: unknown }>('select public.cancel_ledger_initialization($1) as value', [id])).rows[0].value
  }

  it('atomically replaces the complete cloud ledger and tombstones removed keys', async () => {
    await asUser(alice, async () => {
      await apply(laterOperation, [change('cloud-only')])
      const expected = await snapshot()
      expect(await initialize(operation, expected, [change('device-only')])).toEqual({ operation_id: operation })
      const current = await database.query<{ record_id: string; deleted: boolean }>('select record_id,deleted from public.ledger_records order by record_id')
      expect(current.rows).toEqual([{ record_id: 'cloud-only', deleted: true }, { record_id: 'device-only', deleted: false }])
      expect(await initialize(operation, expected, [change('device-only')])).toEqual({ operation_id: operation })
      await expect(initialize(operation, expected, [change('different')])).rejects.toThrow('different data')
    })
  })

  it('rejects a stale review and rolls back a malformed replacement without losing existing rows', async () => {
    await asUser(alice, async () => {
      const empty = await snapshot()
      await apply(laterOperation, [change('saved')])
      await expect(initialize(operation, empty, [])).rejects.toThrow('changed after review')
      const current = await snapshot()
      await expect(initialize(operation, current, [change('bad', 'Broken', 'unknown')])).rejects.toThrow('check constraint')
      expect(await snapshot()).toEqual(current)
      expect(await initialize(operation, current, [])).toEqual({ operation_id: operation })
    })
  })

  it('replays a lost setup response without overwriting a newer accepted save', async () => {
    await asUser(alice, async () => {
      const expected = await snapshot()
      await initialize(operation, expected, [change('same', 'Baseline')])
      await apply(laterOperation, [change('same', 'Newer value')])
      const newer = await snapshot()
      await initialize(operation, expected, [change('same', 'Baseline')])
      expect(await snapshot()).toEqual(newer)
      await expect(cancel(operation)).rejects.toThrow('already committed')
      await expect(apply(operation, [change('same')])).rejects.toThrow('first-sync setup')
    })
  })

  it('adopts a reviewed cloud snapshot without changing revisions or rows', async () => {
    await asUser(alice, async () => {
      await apply(laterOperation, [change('cloud')])
      const expected = await snapshot()
      await initialize(operation, expected, null)
      expect(await snapshot()).toEqual(expected)
      await apply(badOperation, [change('cloud', 'Later')])
      const newer = await snapshot()
      await initialize(operation, expected, null)
      expect(await snapshot()).toEqual(newer)
    })
  })

  it('cancels only uncommitted setup, blocks late requests and permits idempotent cancellation', async () => {
    await asUser(alice, async () => {
      const expected = await snapshot()
      expect(await cancel(operation)).toEqual({ operation_id: operation, canceled: true })
      expect(await cancel(operation)).toEqual({ operation_id: operation, canceled: true })
      await expect(initialize(operation, expected, [])).rejects.toThrow('canceled')
      await expect(apply(operation, [change('late')])).rejects.toThrow('first-sync setup')
      expect(await snapshot()).toEqual(expected)
    })
  })

  it('rejects queued-write UUID collisions, owner overrides, nonmembers and anonymous callers', async () => {
    await asUser(alice, async () => {
      await apply(operation, [change('original')])
      await expect(initialize(operation, await snapshot(), [])).rejects.toThrow('queued save')
      await expect(cancel(operation)).rejects.toThrow('already committed')
      await expect(initialize(laterOperation, { owner_id: bob, records: [] }, [])).rejects.toThrow('Invalid')
    })
    for (const id of [null, outsider]) {
      await asUser(id, async () => {
        await expect(initialize(operation, { owner_id: id, records: [] }, [])).rejects.toThrow()
        await expect(cancel(operation)).rejects.toThrow()
      })
    }
    await asUser(bob, async () => {
      await initialize(operation, await snapshot(), [change('bob-only')])
      expect((await database.query('select * from public.ledger_records')).rows).toHaveLength(1)
    })
  })

  it('rolls back all replacement rows and the setup receipt when combined changes exceed 1000', async () => {
    await asUser(alice, async () => {
      await apply(laterOperation, [change('old')])
      const expected = await snapshot()
      await expect(initialize(operation, expected, Array.from({ length: 1000 }, (_, index) => change(`new-${index}`))))
        .rejects.toThrow('1-1000')
      expect(await snapshot()).toEqual(expected)
      await initialize(operation, expected, [change('valid')])
    })
  })

  it('rolls back replacement and receipts on deferred attachment failure, then accepts the same operation once bytes exist', async () => {
    const loan = '00000000-0000-4000-8000-000000000080'
    const document = '00000000-0000-4000-8000-000000000081'
    const version = '00000000-0000-4000-8000-000000000082'
    const path = `${alice}/${loan}/${document}/${version}`
    const desired = [
      change(loan, 'Parent', 'loans'),
      { collection: 'loanDocuments', record_id: document, deleted: false, data: {
        id: document, loanId: loan, name: 'reviewed.pdf', createdAt: '2026-10-26T06:00:00Z',
        objectPath: path, mimeType: 'application/pdf', size: 10, sha256: 'a'.repeat(64),
      } },
    ]
    let expected: unknown
    await asUser(alice, async () => {
      await apply(laterOperation, [change('original')])
      expected = await snapshot()
      await expect(initialize(operation, expected, desired)).rejects.toThrow('Upload the private attachment')
      expect(await snapshot()).toEqual(expected)
    })
    await database.query("insert into storage.objects values ('ledger-attachments', $1)", [path])
    await asUser(alice, async () => {
      await initialize(operation, expected, desired)
      const saved = await database.query<{ record_id: string; deleted: boolean }>('select record_id, deleted from public.ledger_records')
      expect(saved.rows).toEqual(expect.arrayContaining([
        { record_id: 'original', deleted: true }, { record_id: loan, deleted: false }, { record_id: document, deleted: false },
      ]))
      await initialize(badOperation, await snapshot(), [])
      expect((await database.query<{ deleted: boolean }>('select deleted from public.ledger_records')).rows.every((row) => row.deleted)).toBe(true)
    })
  })

  it('does not expose the renamed implementation or private setup receipts to authenticated clients', async () => {
    await asUser(alice, async () => {
      await expect(database.query('select public.apply_ledger_batch_internal($1,$2)', [operation, [change('bypass')]]))
        .rejects.toThrow('permission denied')
      await expect(database.query('select * from private.ledger_setup_receipts')).rejects.toThrow('permission denied')
    })
  })
})

describe('retry-safe atomic financial batches', () => {
  it('atomically saves related rows and returns exact receipts without changing revisions on retry', async () => {
    await asUser(alice, async () => {
      const changes = [change('linked-loan', 'Loan', 'loans'), change('linked-payment')]
      const receipt = await apply(operation, changes)
      expect(receipt).toMatchObject({
        operation_id: operation,
        records: [
          { collection: 'loans', record_id: 'linked-loan', revision: 1, deleted: false },
          { collection: 'transactions', record_id: 'linked-payment', revision: 1, deleted: false },
        ],
      })

      expect(await apply(operation, changes)).toEqual(receipt)
      const rows = await database.query<{ revision: number }>('select revision from public.ledger_records')
      expect(rows.rows.map((row) => Number(row.revision))).toEqual([1, 1])
    })
  })

  describe('attachment metadata and cloud snapshots', () => {
    const loan = '00000000-0000-4000-8000-000000000050'
    const document = '00000000-0000-4000-8000-000000000051'
    const version = '00000000-0000-4000-8000-000000000052'
    const path = `${alice}/${loan}/${document}/${version}`
    const metadata = {
      id: document, loanId: loan, name: 'agreement.pdf', createdAt: '2026-10-26T06:00:00Z',
      objectPath: path, mimeType: 'application/pdf', size: 10, sha256: 'a'.repeat(64),
    }
    const docChange = () => ({ collection: 'loanDocuments', record_id: document, data: metadata, deleted: false })

    it('rejects metadata before bytes exist and atomically saves parent/metadata once uploaded', async () => {
      const id = '00000000-0000-4000-8000-000000000053'
      await asUser(alice, async () => {
        await expect(apply(id, [docChange(), change(loan, 'Parent', 'loans')])).rejects.toThrow('Upload the private attachment')
        expect((await database.query('select * from public.ledger_records where record_id = $1', [loan])).rows).toEqual([])
      })
      await database.query("insert into storage.objects values ('ledger-attachments', $1)", [path])
      await asUser(alice, async () => {
        const receipt = await apply(id, [docChange(), change(loan, 'Parent', 'loans')])
        expect(await apply(id, [docChange(), change(loan, 'Parent', 'loans')])).toEqual(receipt)
      })
    })

    it('rejects foreign paths, invalid metadata and orphan links without partially saving', async () => {
      await asUser(alice, async () => {
        for (const data of [
          { ...metadata, objectPath: path.replace(alice, bob) }, { ...metadata, size: 10485761 },
          { ...metadata, mimeType: 'image/svg+xml' }, { ...metadata, sha256: 'bad' },
          { ...metadata, createdAt: 'not-a-date' }, { ...metadata, loanId: bob },
          { ...metadata, name: '' }, { ...metadata, size: null },
        ]) {
          await expect(apply('00000000-0000-4000-8000-000000000054', [{ ...docChange(), data }])).rejects.toThrow()
        }
      })
      await asUser(bob, async () => {
        await expect(apply(version, [docChange()])).rejects.toThrow()
      })
    })

    it('requires attachment tombstones in the same loan deletion batch', async () => {
      await asUser(alice, async () => {
        const id = '00000000-0000-4000-8000-000000000055'
        const loanDeletion = { collection: 'loans', record_id: loan, data: null, deleted: true }
        await expect(apply(id, [loanDeletion])).rejects.toThrow('attachment tombstones')
        await apply(id, [loanDeletion, { ...docChange(), data: null, deleted: true }])
      })
    })

    it('returns only caller-owned records including deletion markers, and denies nonmembers', async () => {
      await asUser(alice, async () => {
        const snapshot = (await database.query<{ snapshot: { owner_id: string; records: { record_id: string; deleted: boolean }[] } }>(
          'select public.get_ledger_snapshot() as snapshot',
        )).rows[0].snapshot
        expect(snapshot.owner_id).toBe(alice)
        expect(snapshot.records).toEqual(expect.arrayContaining([
          expect.objectContaining({ record_id: document, deleted: true }),
        ]))
      })
      await asUser(bob, async () => {
        const result = (await database.query<{ snapshot: { records: { record_id: string }[] } }>('select public.get_ledger_snapshot() as snapshot')).rows[0].snapshot
        expect(result.records.some((entry) => entry.record_id === document)).toBe(false)
      })
      for (const id of [null, outsider]) {
        await asUser(id, async () => {
          await expect(database.query('select public.get_ledger_snapshot()')).rejects.toThrow()
        })
      }
    })
  })
  it('a retry after a newer save returns its original receipt without overwriting the newer row', async () => {
    await asUser(alice, async () => {
      await apply(laterOperation, [change('linked-payment', 'Newer accepted save')])
      await apply(operation, [change('linked-loan', 'Loan', 'loans'), change('linked-payment')])
      const saved = await database.query<{ data: { description: string }; revision: number }>(
        "select data, revision from public.ledger_records where record_id = 'linked-payment'",
      )
      expect(saved.rows[0].data.description).toBe('Newer accepted save')
      expect(Number(saved.rows[0].revision)).toBe(2)
      await expect(apply(operation, [change('linked-payment', 'Changed retry')])).rejects.toThrow('different changes')
    })
  })

  it('rolls back all rows and the receipt on a mid-batch failure, allowing a corrected retry', async () => {
    await asUser(alice, async () => {
      await expect(apply(badOperation, [change('first', 'Would be inserted', 'loans'), change('bad', 'Invalid', 'unknown')]))
        .rejects.toThrow('check constraint')
      expect((await database.query("select * from public.ledger_records where record_id = 'first'")).rows).toEqual([])
      expect(await apply(badOperation, [change('first', 'Corrected', 'loans')])).toMatchObject({
        records: [{ record_id: 'first', revision: 1 }],
      })
    })
  })

  it('scopes operation IDs and saved records to the caller, with no owner override', async () => {
    await asUser(bob, async () => {
      expect((await database.query('select * from public.ledger_records')).rows).toEqual([])
      await apply(operation, [change('linked-payment', 'Bob own record')])
      expect((await database.query<{ owner_id: string }>('select owner_id from public.ledger_records')).rows)
        .toEqual([{ owner_id: bob }])
      await expect(apply(badOperation, [{ ...change('forged'), owner_id: alice }])).rejects.toThrow('requires only')
      await expect(database.query('select * from private.ledger_write_receipts')).rejects.toThrow('permission denied')
    })
  })

  it('denies direct writes and anonymous, uninvited or revoked RPC calls, even receipt replay', async () => {
    await asUser(alice, async () => {
      await expect(database.query("insert into public.ledger_records(collection, record_id, data) values ('loans','bypass','{\"id\":\"bypass\"}')"))
        .rejects.toThrow('permission denied')
      await expect(database.query('update public.ledger_records set deleted = true, data = null')).rejects.toThrow('permission denied')
    })
    await asUser(null, async () => {
      await expect(apply(operation, [change('anonymous')])).rejects.toThrow('permission denied')
    })
    await asUser(outsider, async () => {
      await expect(apply(operation, [change('outsider')])).rejects.toThrow('Active ledger membership')
    })
    await database.exec("update private.ledger_invites set active = false where email = 'alice@example.com'")
    try {
      await asUser(alice, async () => {
        await expect(apply(operation, [change('linked-loan', 'Loan', 'loans'), change('linked-payment')]))
          .rejects.toThrow('Active ledger membership')
      })
    } finally {
      await database.exec("update private.ledger_invites set active = true where email = 'alice@example.com'")
    }
  })

  it('enforces exact batch shape, duplicate-key rejection and size limits', async () => {
    await asUser(alice, async () => {
      for (const changes of [
        null, {}, [], [null], [false], [{ ...change('bad'), deleted: null }],
        [{ ...change('bad'), data: null }], [{ ...change('bad'), revision: 999 }],
        [change('duplicate'), change('duplicate')],
        Array.from({ length: 1001 }, (_, index) => change(String(index))),
        [change('large', 'x'.repeat(2097152))],
      ]) {
        await expect(apply('00000000-0000-4000-8000-000000000099', changes)).rejects.toThrow()
      }
      await expect(apply(null, [change('missing-id')])).rejects.toThrow('operation ID')
      expect((await database.query("select * from public.ledger_records where record_id in ('bad', 'duplicate', 'large')")).rows).toEqual([])
    })
  })

  it('accepts the 1000-change boundary and retains retry-safe deletion markers', async () => {
    await asUser(bob, async () => {
      const id = '00000000-0000-4000-8000-000000000020'
      const changes = Array.from({ length: 1000 }, (_, index) => change(`batch-${index}`))
      const receipt = await apply(id, changes)
      expect(receipt).toMatchObject({ records: expect.any(Array) })
      expect((receipt as { records: unknown[] }).records).toHaveLength(1000)
      const deletion = [{ collection: 'transactions', record_id: 'linked-payment', data: null, deleted: true }]
      const deletionId = '00000000-0000-4000-8000-000000000021'
      const removed = await apply(deletionId, deletion)
      expect(await apply(deletionId, deletion)).toEqual(removed)
      const saved = await database.query<{ data: unknown; deleted: boolean; revision: number }>(
        "select data, deleted, revision from public.ledger_records where record_id = 'linked-payment'",
      )
      expect(saved.rows[0].data).toBeNull()
      expect(saved.rows[0].deleted).toBe(true)
      expect(Number(saved.rows[0].revision)).toBe(2)
    })
  })

  it('accepts exactly 2 MiB of normalized JSON and rejects one byte more', async () => {
    await asUser(bob, async () => {
      const changes = [change('byte-boundary', '')]
      const size = await database.query<{ size: number }>('select octet_length($1::jsonb::text) as size', [changes])
      changes[0].data.description = 'x'.repeat(2097152 - size.rows[0].size)
      const measured = await database.query<{ size: number }>('select octet_length($1::jsonb::text) as size', [changes])
      expect(measured.rows[0].size).toBe(2097152)
      await apply('00000000-0000-4000-8000-000000000030', changes)
      changes[0].data.description += 'x'
      await expect(apply('00000000-0000-4000-8000-000000000031', changes)).rejects.toThrow('2 MiB')
    })
  })
})

describe('owner server-data deletion', () => {
  beforeEach(async () => {
    await database.exec(`
      delete from public.ledger_records where owner_id in ('${alice}', '${bob}');
      delete from private.ledger_write_receipts where owner_id in ('${alice}', '${bob}');
      delete from private.ledger_setup_receipts where owner_id in ('${alice}', '${bob}');
    `)
  })
  afterEach(async () => {
    await database.exec(`
      delete from public.ledger_records where owner_id in ('${alice}', '${bob}');
      delete from private.ledger_write_receipts where owner_id in ('${alice}', '${bob}');
      delete from private.ledger_setup_receipts where owner_id in ('${alice}', '${bob}');
    `)
  })

  it('deletes only the caller ledger and sync receipts, and safely allows retry', async () => {
    await asUser(alice, async () => { await apply(operation, [change('alice-record')]) })
    await asUser(bob, async () => { await apply(laterOperation, [change('bob-record')]) })
    await database.query(
      'insert into private.ledger_setup_receipts(owner_id, operation_id, expected) values ($1, $2, $3), ($4, $5, $6)',
      [alice, badOperation, {}, bob, '00000000-0000-4000-8000-000000000099', {}],
    )

    await asUser(alice, async () => {
      await database.query('select public.delete_my_server_data()')
      await database.query('select public.delete_my_server_data()')
    })
    expect((await database.query<{ owner_id: string; record_id: string }>(
      'select owner_id, record_id from public.ledger_records',
    )).rows).toEqual([{ owner_id: bob, record_id: 'bob-record' }])
    expect((await database.query<{ owner_id: string }>(
      'select owner_id from private.ledger_write_receipts order by owner_id',
    )).rows).toEqual([{ owner_id: bob }])
    expect((await database.query<{ owner_id: string }>(
      'select owner_id from private.ledger_setup_receipts order by owner_id',
    )).rows).toEqual([{ owner_id: bob }])
    expect((await database.query('select id from auth.users where id = $1', [alice])).rows).toHaveLength(1)
  })

  it('rejects anonymous and uninvited deletion attempts without changing owner data', async () => {
    await asUser(alice, async () => { await apply(operation, [change('protected-record')]) })
    for (const id of [null, outsider]) {
      await asUser(id, async () => {
        await expect(database.query('select public.delete_my_server_data()')).rejects.toThrow()
      })
    }
    expect((await database.query(
      'select record_id from public.ledger_records where owner_id = $1',
      [alice],
    )).rows).toEqual([{ record_id: 'protected-record' }])
  })
})
