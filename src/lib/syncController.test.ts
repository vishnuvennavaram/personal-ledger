import { Blob as NodeBlob, File as NodeFile } from 'node:buffer'
import { webcrypto } from 'node:crypto'
import { deleteDB, openDB } from 'idb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createLedgerRepository, createLocalWriteQueue,
  createSyncControlRepository, createLoanRepository, createLoanDocumentRepository, exportSyncBackup,
} from './db'
import { createSyncController, withAccountSyncLock } from './syncController'
import type { FirstSyncReview } from './syncController'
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

async function backups(review: FirstSyncReview): Promise<[unknown, unknown]> {
  return Promise.all([review.local, review.cloud].map(async (records) =>
    JSON.parse(await (await exportSyncBackup(records)).text()) as unknown)) as Promise<[unknown, unknown]>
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
  it('initializes the full local baseline including unchanged unqueued records and attachment bytes', async () => {
    const saved = await ledger.add(exampleInput)
    const loan = await createLoanRepository(name).save(exampleLoanInput({ direction: 'borrowed' }))
    await createLoanDocumentRepository(name).add(loan.id, new File(['agreement'], 'loan.pdf', { type: 'application/pdf' }))
    const db = await openDB(name)
    await db.clear('syncOutbox')
    db.close()
    const { engine, rows, files, transport } = fixture()
    const review = await engine.review()
    const [localBackup, cloudBackup] = await backups(review)
    await engine.initialize(review, 'local', localBackup, cloudBackup)
    expect(rows.get(`transactions:${saved.id}`)?.data).toEqual(saved)
    expect(files.size).toBe(1)
    expect(transport.initialize).toHaveBeenCalledOnce()
    expect(await control.get()).toMatchObject({ enabled: true, paused: true })
    expect((await control.get()).setup).toBeUndefined()
    expect(await queue.list()).toEqual([])
    expect(await ledger.list()).toEqual([saved])
  })

  it('adopts cloud only after checking both backups and discards local pending saves atomically', async () => {
    await ledger.add(exampleInput)
    const { engine, rows } = fixture()
    const remote = exampleTransaction({ id: 'remote', description: 'Cloud chosen' })
    rows.set('transactions:remote', { collection: 'transactions', record_id: remote.id, data: { ...remote }, deleted: false })
    const review = await engine.review()
    const [localBackup, cloudBackup] = await backups(review)
    await expect(engine.initialize(review, 'cloud', {}, cloudBackup)).rejects.toThrow('not a supported')
    expect(await queue.list()).toHaveLength(1)
    expect((await control.get()).setup).toBeUndefined()
    await engine.initialize(review, 'cloud', localBackup, cloudBackup)
    expect(await ledger.list()).toEqual([remote])
    expect(await queue.list()).toEqual([])
    expect(rows.size).toBe(1)
  })

  it('rejects edits made after review without staging or sending a replacement', async () => {
    await ledger.add(exampleInput)
    const { engine, transport } = fixture()
    const review = await engine.review()
    const copies = await backups(review)
    await ledger.add({ ...exampleInput, description: 'Concurrent edit' })
    await expect(engine.initialize(review, 'local', ...copies)).rejects.toThrow('changed after review')
    expect(transport.initialize).not.toHaveBeenCalled()
    expect((await control.get()).setup).toBeUndefined()
    expect(await queue.list()).toHaveLength(2)
  })

  it('retains a failed setup across reopen, locks edits and retries the exact UUID after a lost response', async () => {
    const saved = await ledger.add(exampleInput)
    const { engine, transport, rows, guard } = fixture()
    const review = await engine.review()
    const copies = await backups(review)
    const initialize = vi.mocked(transport.initialize!).getMockImplementation()!
    vi.mocked(transport.initialize!).mockImplementationOnce(async (...args) => {
      await initialize(...args)
      throw new Error('Response lost')
    })
    await expect(engine.initialize(review, 'local', ...copies)).rejects.toThrow('Response lost')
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
    const copies = await backups(review)
    rows.set('transactions:new', {
      collection: 'transactions', record_id: 'new', data: { ...exampleTransaction({ id: 'new' }) }, deleted: false,
    })
    await expect(engine.initialize(review, 'local', ...copies)).rejects.toThrow('Cloud changed')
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
    const copies = await backups(review)
    const put = IDBObjectStore.prototype.put
    const failure = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
      if (this.name === 'syncControl' && typeof value === 'object' && value !== null && 'enabled' in value && value.enabled) {
        throw new DOMException('Quota full', 'QuotaExceededError')
      }
      return put.call(this, value, key)
    })
    await expect(engine.initialize(review, 'local', ...copies)).rejects.toThrow('Quota full')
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
    await engine.initialize(review, 'local', ...await backups(review))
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
    await engine.initialize(review, 'local', ...await backups(review))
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
    await expect(engine.initialize(review, 'local', ...await backups(review))).rejects.toThrow('Invalid first-sync')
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

  it('rejects oversized complete-ledger replacement before staging or uploading', async () => {
    const { engine, transport } = fixture()
    await ledger.list()
    const database = await openDB(name)
    const tx = database.transaction('transactions', 'readwrite')
    for (let index = 0; index < 1001; index++) {
      await tx.store.add(exampleTransaction({ id: `record-${index}` }))
    }
    await tx.done
    database.close()
    const review = await engine.review()
    await expect(engine.initialize(review, 'local', ...await backups(review))).rejects.toThrow('1000 combined changes')
    expect((await control.get()).setup).toBeUndefined()
    expect(transport.initialize).not.toHaveBeenCalled()
    expect(transport.upload).not.toHaveBeenCalled()
    expect((await control.capture()).records).toHaveLength(1001)
  })
})
