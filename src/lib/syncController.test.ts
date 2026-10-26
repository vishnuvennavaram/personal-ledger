import { Blob as NodeBlob, File as NodeFile } from 'node:buffer'
import { webcrypto } from 'node:crypto'
import { deleteDB, openDB } from 'idb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createLedgerRepository, createLocalWriteQueue,
  createSyncControlRepository, createLoanRepository, createLoanDocumentRepository,
} from './db'
import { createSyncController, withAccountSyncLock } from './syncController'
import type { CloudSnapshot, RemoteChange, SyncTransport } from './sync'
import { exampleInput, exampleTransaction } from '../test/fixtures'
import { exampleLoanInput } from '../test/loanFixtures'

const owner = '00000000-0000-4000-8000-000000000001'
const name = 'personal-ledger-activation-test'
const ledger = createLedgerRepository(name)
const queue = createLocalWriteQueue(name)
const control = createSyncControlRepository(name)

function fixture() {
  const rows = new Map<string, RemoteChange>()
  const receipts = new Map<string, string>()
  const canceled = new Set<string>()
  const files = new Map<string, Blob>()
  let revision = 0
  function snapshot(): CloudSnapshot {
    return {
      owner_id: owner,
      records: [...rows.values()].sort((a, b) => a.record_id.localeCompare(b.record_id))
        .map((row) => ({ ...row, revision: Math.max(1, revision), updated_at: '2026-10-26T00:00:00Z' })),
    }
  }
  const transport: SyncTransport = {
    snapshot: vi.fn(async () => snapshot()),
    download: vi.fn(async (path: string) => {
      const file = files.get(path)
      if (!file) throw new Error('Missing bytes')
      return file
    }),
    upload: vi.fn(async (path: string, file: Blob) => { files.set(path, file) }),
    apply: vi.fn(async (id: string, changes: RemoteChange[]) => {
      revision++
      for (const row of changes) rows.set(`${row.collection}:${row.record_id}`, row)
      return {
        operation_id: id, records: changes.map((row) => ({
          collection: row.collection, record_id: row.record_id, deleted: row.deleted,
          revision, updated_at: '2026-10-26T00:00:00Z',
        })),
      }
    }),
    initialize: vi.fn(async (id: string, expected: CloudSnapshot, desired: RemoteChange[] | null) => {
      if (canceled.has(id)) throw new Error('Canceled setup')
      const payload = JSON.stringify({ expected, desired })
      if (receipts.has(id)) {
        if (receipts.get(id) !== payload) throw new Error('Changed replay')
        return { operation_id: id }
      }
      if (JSON.stringify(snapshot()) !== JSON.stringify(expected)) throw new Error('Cloud changed after review')
      if (desired) {
        rows.clear()
        for (const row of desired) rows.set(`${row.collection}:${row.record_id}`, row)
        revision++
      }
      receipts.set(id, payload)
      return { operation_id: id }
    }),
    cancelSetup: vi.fn(async (id: string) => {
      if (receipts.has(id)) throw new Error('Already committed')
      canceled.add(id)
      return { operation_id: id, canceled: true }
    }),
  }
  const guard = vi.fn()
  return { transport, rows, files, guard, engine: createSyncController(owner, transport, guard, name) }
}

beforeEach(() => {
  vi.stubGlobal('Blob', NodeBlob)
  vi.stubGlobal('File', NodeFile)
  vi.stubGlobal('crypto', webcrypto)
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await deleteDB(name)
})

describe('durable first-sync activation and manual controller', () => {
  it('requires completed cloud setup before enabling automatic sync', async () => {
    await expect(control.setAutomatic(true)).rejects.toThrow('Complete first-sync setup')
    expect(await control.get()).toMatchObject({ enabled: false, paused: true })
  })

  it('can finish first sync with automatic sync enabled', async () => {
    const { engine } = fixture()
    await engine.initialize(await engine.review(), true)
    expect(await control.get()).toMatchObject({ enabled: true, paused: false, autoSync: true })
  })

  it('keeps unqueued device-only records local without uploading them', async () => {
    const saved = await ledger.add(exampleInput)
    const loan = await createLoanRepository(name).save(exampleLoanInput({ direction: 'borrowed' }))
    const document = await createLoanDocumentRepository(name).add(loan.id, new File(['agreement'], 'loan.pdf', { type: 'application/pdf' }))
    const db = await openDB(name)
    await db.clear('syncOutbox')
    db.close()
    const { engine, rows, files, transport } = fixture()
    const review = await engine.review()
    expect(review.deviceOnlyRecords).toBe(3)
    await engine.initialize(review)
    expect(rows.size).toBe(0)
    expect(files.size).toBe(0)
    expect(transport.initialize).toHaveBeenCalledOnce()
    expect(await control.get()).toMatchObject({ enabled: true, paused: true })
    expect((await control.get()).setup).toBeUndefined()
    expect(await queue.list()).toEqual([])
    expect(await ledger.list()).toEqual([saved])
    expect(await createLoanDocumentRepository(name).list(loan.id)).toHaveLength(1)
    await control.pause(false)
    expect(await control.setAutomatic(true)).toMatchObject({ enabled: true, paused: false, autoSync: true })
    await engine.run()
    expect(await createLoanDocumentRepository(name).list(loan.id)).toMatchObject([{ id: document.id }])
    await control.setAutomatic(false)
    expect(await control.get()).toMatchObject({ enabled: true, autoSync: false })
  })

  it('keeps cloud data, overlays pending edits, and excludes other device-only records', async () => {
    const edited = await ledger.add(exampleInput)
    const deviceOnly = await ledger.add({ ...exampleInput, description: 'Device only' })
    const db = await openDB(name)
    await db.clear('syncOutbox')
    db.close()
    await ledger.update(edited, { ...edited, description: 'Queued edit' })
    const { engine, rows } = fixture()
    const cloud = exampleTransaction({ id: 'remote', description: 'Cloud baseline' })
    rows.set(`transactions:${cloud.id}`, {
      collection: 'transactions', record_id: cloud.id, data: { ...cloud }, deleted: false,
    })
    const review = await engine.review()
    expect(review.deviceOnlyRecords).toBe(1)
    await engine.initialize(review)
    expect(rows.get(`transactions:${cloud.id}`)?.data).toEqual(cloud)
    expect(rows.get(`transactions:${edited.id}`)?.data).toMatchObject({ description: 'Queued edit' })
    expect(rows.has(`transactions:${deviceOnly.id}`)).toBe(false)
    expect(await ledger.list()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: deviceOnly.id, description: 'Device only' }),
      expect.objectContaining({ id: edited.id, description: 'Queued edit' }),
      expect.objectContaining({ id: cloud.id, description: 'Cloud baseline' }),
    ]))
    expect(await queue.list()).toEqual([])
    await control.pause(false)
    await engine.run()
    expect(await ledger.list()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: deviceOnly.id, description: 'Device only' }),
      expect.objectContaining({ id: edited.id, description: 'Queued edit' }),
      expect.objectContaining({ id: cloud.id, description: 'Cloud baseline' }),
    ]))
  })

  it('applies queued deletes after earlier queued saves', async () => {
    const saved = await ledger.add(exampleInput)
    await ledger.remove(saved)
    const { engine, rows, transport } = fixture()
    rows.set(`transactions:${saved.id}`, {
      collection: 'transactions', record_id: saved.id, data: { ...saved, description: 'Cloud copy' }, deleted: false,
    })
    const review = await engine.review()
    expect(review.pending).toHaveLength(2)
    await engine.initialize(review)
    const desired = vi.mocked(transport.initialize!).mock.calls[0][2]
    expect(desired).not.toContainEqual(expect.objectContaining({ collection: 'transactions', record_id: saved.id }))
    expect(rows.has(`transactions:${saved.id}`)).toBe(false)
    expect(await ledger.list()).toEqual([])
  })

  it('uploads queued attachment bytes with their frozen cloud metadata', async () => {
    const loan = await createLoanRepository(name).save(exampleLoanInput({ direction: 'borrowed' }))
    const document = await createLoanDocumentRepository(name).add(
      loan.id, new File(['queued agreement'], 'loan.pdf', { type: 'application/pdf' }),
    )
    const { engine, rows, files } = fixture()
    const review = await engine.review()
    const attachmentOperation = review.pending.find((operation) => operation.attachments?.length)
    expect(attachmentOperation).toBeDefined()
    await engine.initialize(review)
    const path = `${owner}/${loan.id}/${document.id}/${attachmentOperation!.operationId}`
    expect(await files.get(path)?.text()).toBe('queued agreement')
    expect(rows.get(`loanDocuments:${document.id}`)?.data).toMatchObject({
      id: document.id, loanId: loan.id, objectPath: path, size: 16,
    })
  })

  it('rejects edits made after review without staging or sending a replacement', async () => {
    await ledger.add(exampleInput)
    const { engine, transport } = fixture()
    const review = await engine.review()
    await ledger.add({ ...exampleInput, description: 'Concurrent edit' })
    await expect(engine.initialize(review)).rejects.toThrow('changed after review')
    expect(transport.initialize).not.toHaveBeenCalled()
    expect((await control.get()).setup).toBeUndefined()
    expect(await queue.list()).toHaveLength(2)
  })

  it('retains a failed setup across reopen, locks edits and retries the exact UUID after a lost response', async () => {
    const saved = await ledger.add(exampleInput)
    const { engine, transport, rows, guard } = fixture()
    const review = await engine.review()
    const initialize = vi.mocked(transport.initialize!).getMockImplementation()!
    vi.mocked(transport.initialize!).mockImplementationOnce(async (...args) => {
      await initialize(...args)
      throw new Error('Response lost')
    })
    await expect(engine.initialize(review)).rejects.toThrow('Response lost')
    const staged = await control.get()
    expect(staged.setup?.operationId).toBeTruthy()
    expect(await queue.list()).toHaveLength(1)
    await expect(ledger.add(exampleInput)).rejects.toThrow('setup is pending')
    await expect(engine.cancelSetup()).rejects.toThrow('Already committed')
    rows.set(`transactions:${saved.id}`, {
      collection: 'transactions', record_id: saved.id, data: { ...saved, description: 'Newer remote' }, deleted: false,
    })
    const reopened = createSyncController(owner, transport, guard, name)
    await reopened.retrySetup()
    expect(vi.mocked(transport.initialize!).mock.calls[0]).toEqual(vi.mocked(transport.initialize!).mock.calls[1])
    expect(rows.get(`transactions:${saved.id}`)?.data?.description).toBe('Newer remote')
    expect((await control.get()).enabled).toBe(true)
    expect(await queue.list()).toEqual([])
  })

  it('preserves local data on stale cloud and safely cancels only a never-committed setup', async () => {
    const saved = await ledger.add(exampleInput)
    const { engine, rows } = fixture()
    const review = await engine.review()
    rows.set('transactions:new', {
      collection: 'transactions', record_id: 'new', data: { ...exampleTransaction({ id: 'new' }) }, deleted: false,
    })
    await expect(engine.initialize(review)).rejects.toThrow('Cloud changed')
    expect((await control.get()).setup).toBeDefined()
    await engine.cancelSetup()
    expect(await control.get()).toEqual({ enabled: false, paused: true })
    expect(await ledger.list()).toEqual([saved])
    expect(await queue.list()).toHaveLength(1)
    await ledger.add(exampleInput)
  })

  it('rolls back local replacement and queue deletion when activation persistence fails after remote commit', async () => {
    const saved = await ledger.add(exampleInput)
    const { engine, transport } = fixture()
    const review = await engine.review()
    const put = IDBObjectStore.prototype.put
    const failure = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
      if (this.name === 'syncControl' && typeof value === 'object' && value !== null && 'enabled' in value && value.enabled) {
        throw new DOMException('Quota full', 'QuotaExceededError')
      }
      return put.call(this, value, key)
    })
    await expect(engine.initialize(review)).rejects.toThrow('Quota full')
    expect((await control.capture()).records).toEqual([{ collection: 'transactions', record: saved }])
    expect(await queue.list()).toHaveLength(1)
    expect((await control.get()).setup).toBeDefined()
    failure.mockRestore()
    await engine.retrySetup()
    expect(transport.initialize).toHaveBeenCalledTimes(2)
    expect(await queue.list()).toEqual([])
  })

  it('requires setup and resume before sync, records success and retains errors for exact retries', async () => {
    const { engine, transport } = fixture()
    await expect(engine.run()).rejects.toThrow('paused')
    const review = await engine.review()
    await engine.initialize(review)
    await expect(engine.run()).rejects.toThrow('paused')
    await control.pause(false)
    await ledger.add(exampleInput)
    const pending = await queue.list()
    vi.mocked(transport.apply).mockRejectedValueOnce(new Error('Offline'))
    await expect(engine.run()).rejects.toThrow('Offline')
    expect(await queue.list()).toEqual(pending)
    expect(await engine.run()).toEqual({ uploaded: 1 })
    expect((await control.get()).lastSuccess).toBeTruthy()
    expect(await queue.list()).toEqual([])
  })

  it('does not acknowledge an accepted save if pause occurs during the network request', async () => {
    const { engine, transport } = fixture()
    const review = await engine.review()
    await engine.initialize(review)
    await control.pause(false)
    await ledger.add(exampleInput)
    const apply = vi.mocked(transport.apply).getMockImplementation()!
    vi.mocked(transport.apply).mockImplementationOnce(async (...args) => {
      const result = await apply(...args)
      await control.pause(true)
      return result
    })
    await expect(engine.run()).rejects.toThrow('paused')
    expect(await queue.list()).toHaveLength(1)
    expect((await control.get()).paused).toBe(true)
  })

  it('rejects wrong account and invalid setup acknowledgments without clearing local state', async () => {
    const { engine, guard, transport } = fixture()
    guard.mockImplementationOnce(() => { throw new Error('Account locked') })
    await expect(engine.review()).rejects.toThrow('Account locked')
    expect(transport.snapshot).not.toHaveBeenCalled()
    await ledger.add(exampleInput)
    const review = await engine.review()
    vi.mocked(transport.initialize!).mockResolvedValueOnce({ operation_id: 'wrong' })
    await expect(engine.initialize(review)).rejects.toThrow('Invalid first-sync')
    expect(await queue.list()).toHaveLength(1)
    expect((await control.get()).setup).toBeDefined()
  })

  it('fails explicitly when safe cross-tab locks are missing or held by another tab', async () => {
    const action = vi.fn(async () => 'done')
    vi.stubGlobal('navigator', {})
    await expect(withAccountSyncLock(owner, action)).rejects.toThrow('does not support')
    vi.stubGlobal('navigator', { locks: { request: async (_name: string, _options: unknown, callback: (lock: null) => Promise<unknown>) => callback(null) } })
    await expect(withAccountSyncLock(owner, action)).rejects.toThrow('Another tab')
    expect(action).not.toHaveBeenCalled()
  })

  it('rejects an oversized cloud baseline before staging or uploading', async () => {
    const { engine, transport, rows } = fixture()
    for (let index = 0; index < 1001; index++) {
      const record = exampleTransaction({ id: `record-${index}` })
      rows.set(`transactions:${record.id}`, {
        collection: 'transactions', record_id: record.id, data: { ...record }, deleted: false,
      })
    }
    const review = await engine.review()
    await expect(engine.initialize(review)).rejects.toThrow('1000 records')
    expect((await control.get()).setup).toBeUndefined()
    expect(transport.initialize).not.toHaveBeenCalled()
    expect(transport.upload).not.toHaveBeenCalled()
    expect((await control.capture()).records).toHaveLength(0)
  })
})
