import { Blob as NodeBlob, File as NodeFile } from 'node:buffer'
import { webcrypto } from 'node:crypto'
import { deleteDB } from 'idb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createLedgerRepository, createLocalWriteQueue, createLocalSyncStore,
  createLoanRepository, createLoanDocumentRepository,
} from './db'
import type { PendingLedgerWrite } from './db'
import {
  blobSha256, downloadCloudSnapshot, synchronizeAccount, uploadPendingWrites,
  validateCloudSnapshot, validateReceipt, createSyncTransport,
} from './sync'
import type { RemoteChange, SyncTransport } from './sync'
import { exampleInput, exampleTransaction } from '../test/fixtures'
import { exampleLoanInput } from '../test/loanFixtures'

const owner = '00000000-0000-4000-8000-000000000001'
const other = '00000000-0000-4000-8000-000000000002'
const name = 'personal-ledger-sync-engine-test'
const peer = `${name}-peer`
const queue = createLocalWriteQueue(name)
const local = createLocalSyncStore(name)
const ledger = createLedgerRepository(name)
const timestamp = '2026-10-26T06:00:00Z'

function receipt(id: string, changes: RemoteChange[]) {
  return {
    operation_id: id,
    records: changes.map((change) => ({
      collection: change.collection, record_id: change.record_id,
      revision: 1, updated_at: timestamp, deleted: change.deleted,
    })),
  }
}

function cloudFixture() {
  const records = new Map<string, RemoteChange>()
  const receipts = new Map<string, unknown>()
  const bytes = new Map<string, Blob>()
  const transport: SyncTransport = {
    upload: vi.fn(async (path, file) => { bytes.set(path, file) }),
    download: vi.fn(async (path) => {
      const file = bytes.get(path)
      if (!file) throw new Error('Missing attachment')
      return file
    }),
    apply: vi.fn(async (id, changes) => {
      if (receipts.has(id)) return receipts.get(id)
      for (const change of changes) records.set(`${change.collection}:${change.record_id}`, structuredClone(change))
      const result = receipt(id, changes)
      receipts.set(id, result)
      return result
    }),
    snapshot: vi.fn(async () => ({
      owner_id: owner, records: [...records.values()].map((record) => ({ ...record, revision: 1, updated_at: timestamp })),
    })),
  }
  return { transport, records, bytes }
}

beforeEach(() => {
  vi.stubGlobal('Blob', NodeBlob)
  vi.stubGlobal('File', NodeFile)
  vi.stubGlobal('crypto', webcrypto)
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await Promise.all([deleteDB(name), deleteDB(peer)])
})

describe('explicit sync engine (not enabled by the app)', () => {
  it('uploads in queue order and removes only validated acknowledgments', async () => {
    const saved = await ledger.add(exampleInput)
    await ledger.update(saved, { ...saved, description: 'Edited' })
    const pending = await queue.list()
    const { transport } = cloudFixture()
    expect(await uploadPendingWrites(owner, queue, transport, () => {})).toBe(2)
    expect(vi.mocked(transport.apply).mock.calls.map((call) => call[0])).toEqual(pending.map((entry) => entry.operationId))
    expect(await queue.list()).toEqual([])
    expect((await ledger.list())[0].description).toBe('Edited')
  })

  it('retains the same operation UUID/payload after a network failure', async () => {
    await ledger.add(exampleInput)
    const initial = await queue.list()
    const { transport } = cloudFixture()
    vi.mocked(transport.apply).mockRejectedValueOnce(new Error('Connection lost'))
    await expect(uploadPendingWrites(owner, queue, transport, () => {})).rejects.toThrow('Connection lost')
    expect(await queue.list()).toEqual(initial)
    await uploadPendingWrites(owner, queue, transport, () => {})
    expect(vi.mocked(transport.apply).mock.calls[0]).toEqual(vi.mocked(transport.apply).mock.calls[1])
    expect(await queue.list()).toEqual([])
  })

  it('does not acknowledge malformed receipts or continue to later pending saves', async () => {
    await ledger.add(exampleInput)
    await ledger.add({ ...exampleInput, description: 'Second' })
    const initial = await queue.list()
    const { transport } = cloudFixture()
    vi.mocked(transport.apply).mockResolvedValueOnce({ operation_id: initial[0].operationId, records: [] })
    await expect(uploadPendingWrites(owner, queue, transport, () => {})).rejects.toThrow('invalid acknowledgment')
    expect(await queue.list()).toEqual(initial)
    expect(transport.apply).toHaveBeenCalledOnce()
  })

  it('uploads file versions before committing metadata and retains bytes when metadata save fails', async () => {
    const loan = await createLoanRepository(name).save(exampleLoanInput({ direction: 'borrowed' }))
    const document = await createLoanDocumentRepository(name).add(loan.id, new File(['bytes'], 'test.pdf', { type: 'application/pdf' }))
    const initial = await queue.list()
    const { transport } = cloudFixture()
    vi.mocked(transport.apply)
      .mockImplementationOnce(async (id, changes) => receipt(id, changes))
      .mockRejectedValueOnce(new Error('Metadata save failed'))
    await expect(uploadPendingWrites(owner, queue, transport, () => {})).rejects.toThrow('Metadata save failed')
    const remaining = await queue.list()
    expect(remaining).toHaveLength(1)
    expect(remaining[0].operationId).toBe(initial[1].operationId)
    expect(await remaining[0].attachments![0].document!.file.text()).toBe('bytes')
    const path = `${owner}/${loan.id}/${document.id}/${initial[1].operationId}`
    expect(transport.upload).toHaveBeenCalledWith(path, expect.any(Blob))
    await uploadPendingWrites(owner, queue, transport, () => {})
    expect(vi.mocked(transport.apply).mock.calls.at(-1)?.[1][0]).toMatchObject({
      collection: 'loanDocuments', record_id: document.id,
      data: { objectPath: path, size: 5, sha256: await blobSha256(new Blob(['bytes'])) },
    })
    expect(vi.mocked(transport.apply).mock.calls[1]).toEqual(vi.mocked(transport.apply).mock.calls[2])
    expect(await queue.list()).toEqual([])
  })

  it('stops before cloud commit or local acknowledgment if the account locks', async () => {
    await ledger.add(exampleInput)
    const { transport } = cloudFixture()
    let unlocked = true
    const guard = () => { if (!unlocked) throw new Error('Account locked') }
    vi.mocked(transport.apply).mockImplementationOnce(async (id, changes) => {
      unlocked = false
      return receipt(id, changes)
    })
    await expect(uploadPendingWrites(owner, queue, transport, guard)).rejects.toThrow('Account locked')
    expect(await queue.list()).toHaveLength(1)
  })

  it('does not upload saves appended while a run is already in progress', async () => {
    await ledger.add(exampleInput)
    const { transport } = cloudFixture()
    vi.mocked(transport.apply).mockImplementationOnce(async (id, changes) => {
      await ledger.add({ ...exampleInput, description: 'New local save' })
      return receipt(id, changes)
    })
    expect(await uploadPendingWrites(owner, queue, transport, () => {})).toBe(1)
    expect(await queue.list()).toHaveLength(1)
    await expect(local.checkpoint()).rejects.toThrow('pending changes')
  })

  it('syncs valid financial records and file bytes between two isolated local databases', async () => {
    await ledger.add(exampleInput)
    const loan = await createLoanRepository(name).save(exampleLoanInput({ direction: 'lent', advances: [
      { id: 'later-advance', date: '2026-03-10', amount_paise: 2000000 },
    ] }))
    const document = await createLoanDocumentRepository(name).add(loan.id, new File(['loan file'], 'loan.pdf', { type: 'application/pdf' }))
    const { transport } = cloudFixture()
    expect(await synchronizeAccount(owner, queue, local, transport, () => {})).toEqual({ uploaded: 3 })
    const peerQueue = createLocalWriteQueue(peer)
    expect(await synchronizeAccount(owner, peerQueue, createLocalSyncStore(peer), transport, () => {})).toEqual({ uploaded: 0 })
    expect(await createLedgerRepository(peer).list()).toEqual(await ledger.list())
    expect((await createLedgerRepository(peer).list()).filter((item) => item.loan_id === loan.id)).toHaveLength(2)
    const documents = await createLoanDocumentRepository(peer).list(loan.id)
    expect(documents[0].id).toBe(document.id)
    expect(await documents[0].file.text()).toBe('loan file')
    expect(await peerQueue.list()).toEqual([])
    await createLoanRepository(name).remove(loan)
    await synchronizeAccount(owner, queue, local, transport, () => {})
    await synchronizeAccount(owner, peerQueue, createLocalSyncStore(peer), transport, () => {})
    expect(await createLoanRepository(peer).list()).toEqual([])
    expect(await createLoanDocumentRepository(peer).list(loan.id)).toEqual([])
  })

  it('rejects downloads when new local changes arrive, without deleting them', async () => {
    const { transport } = cloudFixture()
    vi.mocked(transport.snapshot).mockImplementationOnce(async () => {
      await ledger.add(exampleInput)
      return { owner_id: owner, records: [] }
    })
    await expect(synchronizeAccount(owner, queue, local, transport, () => {})).rejects.toThrow('New local changes')
    expect(await ledger.list()).toHaveLength(1)
    expect(await queue.list()).toHaveLength(1)
  })

  it('rejects foreign-account snapshots, invalid financial values and orphan links before replacing local data', async () => {
    const checkpoint = await local.checkpoint()
    const { transport } = cloudFixture()
    vi.mocked(transport.snapshot).mockResolvedValueOnce({ owner_id: other, records: [] })
    await expect(downloadCloudSnapshot(owner, transport, () => {})).rejects.toThrow('current account')
    for (const record of [
      exampleTransaction({ amount_paise: 0 }), exampleTransaction({ loan_id: 'missing' }),
      exampleTransaction({ card_payment_id: 'missing' }), exampleTransaction({ home_loan_id: 'primary' }),
      exampleTransaction({ equity_contribution_id: 'missing' }),
    ]) {
      await expect(local.replace([{ collection: 'transactions', record: { ...record } }], checkpoint)).rejects.toThrow()
    }
    expect(await ledger.list()).toEqual([])
    expect(await queue.list()).toEqual([])
  })

  it('retains the queue when acknowledgment payloads or attachment bytes differ', async () => {
    const loan = await createLoanRepository(name).save(exampleLoanInput())
    await createLoanDocumentRepository(name).add(loan.id, new File(['bytes'], 'loan.pdf', { type: 'application/pdf' }))
    const operations = await queue.list()
    await expect(queue.acknowledge({ ...operations[0], changes: [] })).rejects.toThrow('differs')
    const changed: PendingLedgerWrite = structuredClone(operations[1])
    changed.attachments![0].document!.file = new Blob(['other'], { type: 'application/pdf' })
    await expect(queue.acknowledge(changed)).rejects.toThrow('differs')
    expect(await queue.list()).toEqual(operations)
  })

  it('leaves local records intact when downloaded attachment bytes fail integrity checks', async () => {
    const loan = await createLoanRepository(name).save(exampleLoanInput({ direction: 'borrowed' }))
    const document = await createLoanDocumentRepository(name).add(loan.id, new File(['correct'], 'file.pdf', { type: 'application/pdf' }))
    const { transport, bytes } = cloudFixture()
    await uploadPendingWrites(owner, queue, transport, () => {})
    const before = await local.checkpoint()
    for (const path of bytes.keys()) bytes.set(path, new Blob(['corrupt']))
    await expect(downloadCloudSnapshot(owner, transport, () => {})).rejects.toThrow('checksum')
    expect(await local.checkpoint()).toBe(before)
    expect(await (await createLoanDocumentRepository(name).list(loan.id))[0].file.text()).toBe('correct')
    expect(document.name).toBe('file.pdf')
  })

  it('rejects paths pointing at another owner before making a file download request', async () => {
    const { transport } = cloudFixture()
    vi.mocked(transport.snapshot).mockResolvedValueOnce({
      owner_id: owner, records: [{
        collection: 'loanDocuments', record_id: owner, revision: 1, updated_at: timestamp, deleted: false,
        data: {
          id: owner, loanId: owner, name: 'file.pdf', createdAt: timestamp,
          objectPath: `${other}/${owner}/${owner}/${owner}`, mimeType: 'application/pdf',
          size: 5, sha256: 'a'.repeat(64),
        },
      }],
    })
    await expect(downloadCloudSnapshot(owner, transport, () => {})).rejects.toThrow('path does not match')
    expect(transport.download).not.toHaveBeenCalled()
  })

  it('rolls back a failed cloud replacement rather than clearing the prior ledger', async () => {
    const saved = await ledger.add(exampleInput)
    const operation = (await queue.list())[0]
    await queue.acknowledge(operation)
    const checkpoint = await local.checkpoint()
    const add = IDBObjectStore.prototype.add
    const spy = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (
      this: IDBObjectStore, value: unknown, key?: IDBValidKey,
    ) {
      if (this.name === 'transactions') throw new DOMException('Storage is full', 'QuotaExceededError')
      return add.call(this, value, key)
    })
    await expect(local.replace([{ collection: 'transactions', record: { ...saved, description: 'Remote replacement' } }], checkpoint))
      .rejects.toThrow('Storage is full')
    spy.mockRestore()
    expect(await ledger.list()).toEqual([saved])
    expect(await queue.list()).toEqual([])
  })

  it('does not acknowledge an operation if local queue deletion fails after cloud acceptance', async () => {
    await ledger.add(exampleInput)
    const pending = await queue.list()
    const originalDelete = IDBCursor.prototype.delete
    const spy = vi.spyOn(IDBCursor.prototype, 'delete').mockImplementation(function (
      this: IDBCursor,
    ) {
      const request = originalDelete.call(this)
      if (this.source instanceof IDBObjectStore && this.source.name === 'syncOutbox') this.source.transaction.abort()
      return request
    })
    const { transport } = cloudFixture()
    await expect(uploadPendingWrites(owner, queue, transport, () => {})).rejects.toThrow()
    spy.mockRestore()
    expect(await queue.list()).toEqual(pending)
    await uploadPendingWrites(owner, queue, transport, () => {})
    expect(vi.mocked(transport.apply).mock.calls[0]).toEqual(vi.mocked(transport.apply).mock.calls[1])
    expect(await queue.list()).toEqual([])
  })

  it('validates exact receipt keys, positive revisions and matching deletion state', () => {
    const changes: RemoteChange[] = [{ collection: 'transactions', record_id: 'one', data: { id: 'one' }, deleted: false }]
    const valid = receipt(owner, changes)
    for (const result of [
      { ...valid, operation_id: other }, { ...valid, records: [...valid.records, ...valid.records] },
      { ...valid, records: [{ ...valid.records[0], revision: 0 }] },
      { ...valid, records: [{ ...valid.records[0], deleted: true }] },
      { ...valid, records: [{ ...valid.records[0], record_id: 'other' }] },
    ]) expect(() => validateReceipt(result, owner, changes)).toThrow()
    expect(validateReceipt(valid, owner, changes)).toEqual(valid)
    expect(() => validateCloudSnapshot({ owner_id: owner, records: [{ ...changes[0], revision: 1, updated_at: timestamp }, { ...changes[0], revision: 1, updated_at: timestamp }] }, owner))
      .toThrow('duplicate')
  })
})

describe('token-pinned Supabase sync transport', () => {
  it('keeps network requests on a fixed token and surfaces failed cloud saves', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    vi.stubGlobal('fetch', fetch)
    fetch.mockResolvedValueOnce(new Response('{"operation_id":"ok","records":[]}'))
    const transport = createSyncTransport('https://example.supabase.co', 'sb_publishable_test', 'fixed-user-token')
    await transport.apply(owner, [])
    const headers = new Headers(fetch.mock.calls[0][1]?.headers)
    expect(headers.get('Authorization')).toBe('Bearer fixed-user-token')
    fetch.mockResolvedValueOnce(new Response('{"message":"Access denied","code":"42501"}', { status: 403 }))
    await expect(transport.apply(owner, [])).rejects.toThrow('Access denied')
    fetch.mockResolvedValueOnce(new Response('{"owner_id":"test","records":[]}'))
    expect(await transport.snapshot()).toEqual({ owner_id: 'test', records: [] })
  })

  it('verifies duplicate-upload bytes rather than blindly treating an existing object as success', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>()
    vi.stubGlobal('fetch', fetch)
    const transport = createSyncTransport('https://example.supabase.co', 'sb_publishable_test', 'fixed-token')
    fetch.mockResolvedValueOnce(new Response('{"statusCode":"409","message":"The resource already exists"}', { status: 409 }))
    fetch.mockResolvedValueOnce(new Response('same'))
    await transport.upload('path', new Blob(['same'], { type: 'application/pdf' }))
    fetch.mockResolvedValueOnce(new Response('{"statusCode":"409","message":"The resource already exists"}', { status: 409 }))
    fetch.mockResolvedValueOnce(new Response('wrong'))
    await expect(transport.upload('path', new Blob(['same'], { type: 'application/pdf' }))).rejects.toThrow('different bytes')
    fetch.mockResolvedValueOnce(new Response('{"statusCode":"403","message":"Denied"}', { status: 403 }))
    await expect(transport.upload('path', new Blob(['same']))).rejects.toThrow('Denied')
    expect(fetch).toHaveBeenCalledTimes(5)
  })
})
