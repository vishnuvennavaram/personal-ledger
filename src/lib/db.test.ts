import { deleteDB, openDB } from 'idb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createLedgerRepository } from './db'
import { exampleInput } from '../test/fixtures'

const databaseName = 'personal-ledger-repository-test'
const repository = createLedgerRepository(databaseName)

beforeEach(async () => { await deleteDB(databaseName) })
afterEach(async () => {
  vi.unstubAllGlobals()
  await deleteDB(databaseName)
})

describe('IndexedDB repository', () => {
  it('starts empty with no sample records', async () => {
    expect(await repository.list()).toEqual([])
  })

  it('persists a UUID and timestamps and survives fresh repository connections', async () => {
    const saved = await repository.add(exampleInput)
    expect(saved.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(saved.created_at).toBe(saved.updated_at)
    expect(Number.isFinite(Date.parse(saved.created_at))).toBe(true)
    expect(await createLedgerRepository(databaseName).list()).toEqual([saved])
  })

  it('updates the same record without changing its ID or creation timestamp', async () => {
    const saved = await repository.add(exampleInput)
    const updated = await repository.update(saved, { ...exampleInput, amount_paise: 9999 })
    expect(updated.id).toBe(saved.id)
    expect(updated.created_at).toBe(saved.created_at)
    expect(updated.updated_at > saved.updated_at).toBe(true)
    expect(await repository.list()).toEqual([updated])
  })

  it('uses cryptographic UUIDs even when randomUUID is unavailable on an HTTP LAN origin', async () => {
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) })
    const first = await repository.add(exampleInput)
    const second = await repository.add(exampleInput)
    expect(first.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(first.id).not.toBe(second.id)
    expect(await repository.list()).toHaveLength(2)
  })

  it('persists deletions across new connections', async () => {
    const saved = await repository.add(exampleInput)
    await repository.remove(saved)
    expect(await createLedgerRepository(databaseName).list()).toEqual([])
  })

  it('rejects invalid input without changing the persisted record', async () => {
    const saved = await repository.add(exampleInput)
    await expect(repository.add({ ...exampleInput, amount_paise: 0 })).rejects.toThrow('Amount must be positive')
    await expect(repository.update(saved, { ...exampleInput, description: '' })).rejects.toThrow()
    expect(await repository.list()).toEqual([saved])
  })

  it('reports an aborted create without leaving a partially saved record', async () => {
    const originalAdd = IDBObjectStore.prototype.add
    vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementationOnce(function (
      this: IDBObjectStore, value: unknown, key?: IDBValidKey,
    ) {
      const request = originalAdd.call(this, value, key)
      this.transaction.abort()
      return request
    })
    await expect(repository.add(exampleInput)).rejects.toMatchObject({ name: 'AbortError' })
    expect(await repository.list()).toEqual([])
  })

  it('rolls back an aborted update and surfaces the failure', async () => {
    const saved = await repository.add(exampleInput)
    const originalPut = IDBObjectStore.prototype.put
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(function (
      this: IDBObjectStore, value: unknown, key?: IDBValidKey,
    ) {
      const request = originalPut.call(this, value, key)
      this.transaction.abort()
      return request
    })
    await expect(repository.update(saved, { ...exampleInput, amount_paise: 99 }))
      .rejects.toMatchObject({ name: 'AbortError' })
    expect(await repository.list()).toEqual([saved])
  })

  it('rolls back an aborted delete and surfaces the failure', async () => {
    const saved = await repository.add(exampleInput)
    const originalDelete = IDBObjectStore.prototype.delete
    vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementationOnce(function (
      this: IDBObjectStore, key: IDBValidKey | IDBKeyRange,
    ) {
      const request = originalDelete.call(this, key)
      this.transaction.abort()
      return request
    })
    await expect(repository.remove(saved)).rejects.toMatchObject({ name: 'AbortError' })
    expect(await repository.list()).toEqual([saved])
  })

  it('detects stale edits and deletes instead of silently overwriting changes', async () => {
    const original = await repository.add(exampleInput)
    const updated = await repository.update(original, { ...exampleInput, description: 'New description' })
    await expect(repository.update(original, exampleInput)).rejects.toThrow('changed in another tab')
    await expect(repository.remove(original)).rejects.toThrow('changed in another tab')
    expect(await repository.list()).toEqual([updated])
  })

  it('allows only one of two competing edits to commit', async () => {
    const original = await repository.add(exampleInput)
    const results = await Promise.allSettled([
      repository.update(original, { ...exampleInput, description: 'Edit A' }),
      repository.update(original, { ...exampleInput, description: 'Edit B' }),
    ])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1)
    expect(await repository.list()).toHaveLength(1)
  })

  it('does not resurrect a deleted record from a stale edit', async () => {
    const original = await repository.add(exampleInput)
    await repository.remove(original)
    await expect(repository.update(original, exampleInput)).rejects.toThrow()
    expect(await repository.list()).toEqual([])
  })

  it('reports invalid saved data rather than silently dropping it', async () => {
    const saved = await repository.add(exampleInput)
    const database = await openDB(databaseName)
    await database.put('transactions', { ...saved, amount_paise: -1 })
    database.close()
    await expect(repository.list()).rejects.toThrow('Amount must be positive')
  })
})
