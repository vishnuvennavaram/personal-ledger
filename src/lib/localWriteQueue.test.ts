import { deleteDB, openDB } from 'idb'
import { Blob as NodeBlob } from 'node:buffer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createLedgerRepository, createLocalWriteQueue, createBackupRepository,
  createSyncControlRepository, eraseLocalLedgerData,
} from './db'
import type { LedgerWriteChange } from './db'
import { exampleInput, exampleTransaction } from '../test/fixtures'
import { setLedgerDatabaseName, userDatabaseName } from './storageScope'

const name = 'personal-ledger-local-queue-test'
const alice = userDatabaseName('00000000-0000-4000-8000-000000000001')
const bob = userDatabaseName('00000000-0000-4000-8000-000000000002')
const aliceId = '00000000-0000-4000-8000-000000000001'
const bobId = '00000000-0000-4000-8000-000000000002'
const queue = createLocalWriteQueue(name)
const change = (id = 'queued-record'): LedgerWriteChange => ({
  collection: 'transactions', record_id: id, data: { ...exampleTransaction({ id }) }, deleted: false,
})

beforeEach(() => vi.stubGlobal('Blob', NodeBlob))

afterEach(async () => {
  vi.unstubAllGlobals()
  setLedgerDatabaseName(null)
  await Promise.all([name, alice, bob].map((database) => deleteDB(database)))
})

describe('durable local write queue foundation', () => {
  it('announces committed local saves so sync status can refresh', async () => {
    const changed = vi.fn()
    window.addEventListener('ledger-sync-queue-changed', changed)
    try {
      await queue.commit([change()])
      expect(changed).toHaveBeenCalledOnce()
    } finally {
      window.removeEventListener('ledger-sync-queue-changed', changed)
    }
  })

  it('atomically persists local changes and frozen operation payloads across reopening', async () => {
    const changes = [change()]
    const pending = queue.commit(changes)
    changes[0].data!.description = 'Changed after submission'
    const operation = await pending
    expect(operation.operationId).toMatch(/^[0-9a-f-]{36}$/)
    expect(operation.changes[0].data!.description).toBe('Groceries')
    expect(await createLocalWriteQueue(name).list()).toEqual([operation])
    expect((await createLedgerRepository(name).list())[0].description).toBe('Groceries')
    operation.changes[0].data!.description = 'Changed returned object'
    expect((await queue.list())[0].changes[0].data!.description).toBe('Groceries')
  })

  it('preserves save order and retains earlier payloads when the local record is edited/deleted', async () => {
    await queue.commit([change()])
    const edited = change()
    edited.data!.description = 'Edited'
    await queue.commit([edited])
    await queue.commit([{ collection: 'transactions', record_id: edited.record_id, data: null, deleted: true }])
    expect(await createLedgerRepository(name).list()).toEqual([])
    const operations = await queue.list()
    expect(operations).toHaveLength(3)
    expect(new Set(operations.map((entry) => entry.operationId)).size).toBe(3)
    expect(operations.map((entry) => entry.changes[0].data?.description ?? null)).toEqual(['Groceries', 'Edited', null])
    expect(operations.find((entry) => entry.changes[0].deleted)?.changes[0].data).toBeNull()
  })

  it('rolls back record writes and the queue entry when any linked write fails', async () => {
    const payment = {
      cardId: 'card', month: '2026-01', date: '2026-01-01', amount_paise: 100,
      updated_at: '2026-01-01T00:00:00.000Z',
    }
    await expect(queue.commit([
      change(),
      ...['one', 'two'].map((id): LedgerWriteChange => ({
        collection: 'cardPayments', record_id: id, data: { ...payment, id }, deleted: false,
      })),
    ])).rejects.toThrow()
    expect(await queue.list()).toEqual([])
    expect(await createLedgerRepository(name).list()).toEqual([])
    const database = await openDB(name)
    expect(await database.getAll('cardPayments')).toEqual([])
    database.close()
  })

  it('rolls back an explicit queued save if outbox insertion throws synchronously', async () => {
    const add = IDBObjectStore.prototype.add
    vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (
      this: IDBObjectStore, value: unknown, key?: IDBValidKey,
    ) {
      if (this.name === 'syncOutbox') throw new DOMException('Storage is full', 'QuotaExceededError')
      return add.call(this, value, key)
    })
    await expect(queue.commit([change()])).rejects.toThrow('Storage is full')
    expect(await queue.list()).toEqual([])
    expect(await createLedgerRepository(name).list()).toEqual([])
  })

  it('rejects invalid or oversized operations without changing records or queue', async () => {
    for (const changes of [
      [], [change(), change()],
      [{ ...change(), record_id: 'mismatch' }],
      [{ ...change(), deleted: true }],
      [{ ...change(), data: null }],
      [{ ...change(), data: { ...change().data, amount_paise: 0 } }],
      [{ ...change(), collection: 'equityPortfolio' as const, record_id: 'wrong', data: null, deleted: true }],
      [{ ...change(), collection: 'homeLoans' as const, record_id: 'wrong', data: null, deleted: true }],
      Array.from({ length: 1001 }, (_, index) => change(String(index))),
      [{ ...change(), data: { ...change().data, extra: 'x'.repeat(1024 * 1024) } }],
    ]) await expect(queue.commit(changes)).rejects.toThrow()
    expect(await queue.list()).toEqual([])
    expect(await createLedgerRepository(name).list()).toEqual([])
  })

  it('accepts exactly the local byte limit and rejects one byte more without partial writes', async () => {
    const changes = [change('size-boundary')]
    changes[0].data!.extra = ''
    const base = new TextEncoder().encode(JSON.stringify(changes)).length
    changes[0].data!.extra = 'x'.repeat(1024 * 1024 - base)
    expect(new TextEncoder().encode(JSON.stringify(changes))).toHaveLength(1024 * 1024)
    await queue.commit(changes)
    changes[0].data!.extra += 'x'
    await expect(queue.commit(changes)).rejects.toThrow('too large')
    expect(await queue.list()).toHaveLength(1)
  })

  it('isolates account queues and denies access while locked', async () => {
    const scoped = createLocalWriteQueue()
    setLedgerDatabaseName(alice)
    const saved = await scoped.commit([change()])
    setLedgerDatabaseName(bob)
    expect(await scoped.list()).toEqual([])
    setLedgerDatabaseName(alice)
    expect(await scoped.list()).toEqual([saved])
    setLedgerDatabaseName(null)
    await expect(scoped.list()).rejects.toThrow('Sign in')
    await expect(scoped.commit([change()])).rejects.toThrow('Sign in')
  })

  it('erases only the signed-in account local data, queue and sync state', async () => {
    const ledger = createLedgerRepository()
    const accountQueue = createLocalWriteQueue()
    setLedgerDatabaseName(alice)
    await ledger.add(exampleInput)
    await accountQueue.commit([change('pending-alice')])
    await createSyncControlRepository().pause(false)
    const aliceDatabase = await openDB(alice)
    const markerKey = JSON.stringify(['transactions', 'device-only'])
    await aliceDatabase.put('syncExcluded', {
      key: markerKey, collection: 'transactions', record_id: 'device-only',
    }, markerKey)
    aliceDatabase.close()

    setLedgerDatabaseName(bob)
    await createLedgerRepository().add({ ...exampleInput, description: 'Keep Bob data' })
    setLedgerDatabaseName(alice)
    await eraseLocalLedgerData(aliceId)

    expect(await ledger.list()).toEqual([])
    expect(await accountQueue.list()).toEqual([])
    expect(await createSyncControlRepository().get()).toEqual({ enabled: false, paused: true })
    const erasedDb = await openDB(alice)
    expect(await erasedDb.getAll('syncExcluded')).toEqual([])
    erasedDb.close()
    setLedgerDatabaseName(bob)
    expect(await createLedgerRepository().list()).toHaveLength(1)
  })

  it('does not erase local data for a different or locked account', async () => {
    setLedgerDatabaseName(bob)
    await createLedgerRepository().add({ ...exampleInput, description: 'Keep Bob data' })
    await expect(eraseLocalLedgerData(aliceId)).rejects.toThrow('active account changed')
    setLedgerDatabaseName(null)
    await expect(eraseLocalLedgerData(bobId)).rejects.toThrow('active account changed')
    setLedgerDatabaseName(bob)
    expect(await createLedgerRepository().list()).toHaveLength(1)
  })

  it('upgrades a version-12 database without changing records or backfilling uploads', async () => {
    const database = await openDB(name, 12, {
      upgrade(db) {
        db.createObjectStore('transactions', { keyPath: 'id' })
      },
    })
    const record = exampleTransaction()
    await database.put('transactions', record)
    database.close()
    expect(await queue.list()).toEqual([])
    const upgraded = await openDB(name)
    expect(upgraded.version).toBe(15)
    expect(await upgraded.get('transactions', record.id)).toEqual(record)
    upgraded.close()
  })

  it('upgrades version 13 without changing frozen queued saves or their attachment bytes', async () => {
    const database = await openDB(name, 13, {
      upgrade(db) {
        db.createObjectStore('transactions', { keyPath: 'id' })
        db.createObjectStore('syncOutbox', { autoIncrement: true })
      },
    })
    const record = exampleTransaction()
    const pending = {
      operationId: '00000000-0000-4000-8000-000000000001', queuedAt: '2026-01-01T00:00:00Z',
      changes: [change(record.id)],
      attachments: [{ recordId: 'document', loanId: 'loan', document: {
        id: 'document', loanId: 'loan', name: 'loan.pdf', createdAt: '2026-01-01T00:00:00Z',
        file: new Blob(['preserved'], { type: 'application/pdf' }),
      } }],
    }
    await database.put('transactions', record)
    await database.add('syncOutbox', pending)
    database.close()
    const writes = await queue.list()
    expect(writes[0].operationId).toBe(pending.operationId)
    expect(writes[0].changes).toEqual(pending.changes)
    expect(await writes[0].attachments![0].document!.file.text()).toBe('preserved')
    const upgraded = await openDB(name)
    expect(upgraded.version).toBe(15)
    expect(upgraded.objectStoreNames.contains('syncControl')).toBe(true)
    expect(await upgraded.getAll('syncControl')).toEqual([])
    expect(await upgraded.get('transactions', record.id)).toEqual(record)
    upgraded.close()
  })

  it('queues new repository saves without including queue internals in backups', async () => {
    await createLedgerRepository(name).add(exampleInput)
    expect(await queue.list()).toHaveLength(1)
    await queue.commit([change()])
    const backup = await createBackupRepository(name).export()
    expect(await backup.text()).not.toContain('syncOutbox')
    expect(await queue.list()).toHaveLength(2)
  })
})
