import { deleteDB, openDB } from 'idb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createLedgerRepository, createLoanRepository } from './db'
import { exampleInput, exampleTransaction } from '../test/fixtures'
import { exampleLoanInput, payment } from '../test/loanFixtures'

const name = 'personal-ledger-loans-test'
const repository = createLoanRepository(name)
beforeEach(async () => { await deleteDB(name) })
afterEach(async () => { await deleteDB(name) })

describe('loan persistence and safe schema upgrade', () => {
  it('upgrades v1 without changing existing transactions or their index', async () => {
    const previous = await openDB(name, 1, {
      upgrade(database) {
        database.createObjectStore('transactions', { keyPath: 'id' }).createIndex('transaction_date', 'transaction_date')
      },
    })
    const record = exampleTransaction()
    await previous.add('transactions', record)
    previous.close()
    expect(await repository.list()).toEqual([])
    expect(await createLedgerRepository(name).list()).toEqual([record])
    const current = await openDB(name)
    expect(current.version).toBe(2)
    expect(await current.getAllFromIndex('transactions', 'transaction_date')).toEqual([record])
    current.close()
  })
  it('persists original terms, payments and commitments across repository connections', async () => {
    const saved = await repository.save(exampleLoanInput())
    const updated = await repository.save({
      ...saved, payments: [payment('p', '2026-02-10', 10000)],
      commitments: [payment('c', '2026-12-10', 40000)],
    }, saved)
    expect(updated.id).toBe(saved.id)
    expect(updated.created_at).toBe(saved.created_at)
    expect(updated.updated_at > saved.updated_at).toBe(true)
    expect(await createLoanRepository(name).list()).toEqual([updated])
  })
  it('rejects stale competing updates and deletion without changing the winner', async () => {
    const saved = await repository.save(exampleLoanInput())
    const results = await Promise.allSettled([
      repository.save({ ...saved, name: 'Edit A' }, saved),
      repository.save({ ...saved, name: 'Edit B' }, saved),
    ])
    expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(1)
    await expect(repository.remove(saved)).rejects.toThrow('another tab')
    expect(await repository.list()).toHaveLength(1)
  })
  it('rejects invalid replay and preserves committed history', async () => {
    const saved = await repository.save(exampleLoanInput())
    await expect(repository.save({ ...saved, payments: [payment('p', '2026-01-10', 50001)] }, saved)).rejects.toThrow('exceeds')
    expect(await repository.list()).toEqual([saved])
  })
  it('deletes only the selected loan, never existing general transactions', async () => {
    const general = await createLedgerRepository(name).add(exampleInput)
    const saved = await repository.save(exampleLoanInput())
    await repository.remove(saved)
    expect(await repository.list()).toEqual([])
    expect(await createLedgerRepository(name).list()).toEqual([general])
    await expect(repository.save(saved, saved)).rejects.toThrow('another tab')
  })
  it('rolls back an aborted loan save and reports the failure', async () => {
    const saved = await repository.save(exampleLoanInput())
    const originalPut = IDBObjectStore.prototype.put
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(function (
      this: IDBObjectStore, value: unknown, key?: IDBValidKey,
    ) {
      const request = originalPut.call(this, value, key)
      this.transaction.abort()
      return request
    })
    await expect(repository.save({ ...saved, name: 'Aborted change' }, saved)).rejects.toMatchObject({ name: 'AbortError' })
    expect(await repository.list()).toEqual([saved])
  })

  it('rolls back an aborted loan create without leaving a partial record', async () => {
    await repository.list()
    const originalAdd = IDBObjectStore.prototype.add
    vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementationOnce(function (
      this: IDBObjectStore, value: unknown, key?: IDBValidKey,
    ) {
      const request = originalAdd.call(this, value, key)
      this.transaction.abort()
      return request
    })
    await expect(repository.save(exampleLoanInput())).rejects.toMatchObject({ name: 'AbortError' })
    expect(await repository.list()).toEqual([])
  })

  it('rolls back an aborted loan deletion without removing history', async () => {
    const saved = await repository.save(exampleLoanInput())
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
})
