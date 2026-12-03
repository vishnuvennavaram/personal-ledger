import { deleteDB, openDB } from 'idb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createInsuranceRepository, createLedgerRepository } from './db'
import { insuranceInput } from '../test/insuranceFixtures'
import { exampleInput, exampleTransaction } from '../test/fixtures'
import { calculateSummary } from './ledger'

const name = 'insurance-storage-test'
const repository = createInsuranceRepository(name)
const ledger = createLedgerRepository(name)
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-25T12:00:00Z'))
  await deleteDB(name)
})
afterEach(async () => {
  vi.useRealTimers()
  await deleteDB(name)
})
const premium = { id: 'premium', due_date: '2026-11-15', payment_date: '2026-10-20', amount_paise: 1400001 }

describe('insurance storage and manually linked expenses', () => {
  it('never assumes premiums paid, even after due dates pass, and preserves policy types without classification', async () => {
    await repository.save(insuranceInput({ first_due_date: '2025-11-15' }))
    await repository.save(insuranceInput({ name: 'Term insurance' }))
    await repository.save(insuranceInput({ name: 'Health insurance' }))
    expect(await ledger.list()).toEqual([])
    expect(await repository.list()).toHaveLength(3)
  })

  it('atomically records actual payments, supports corrections/deletion, and protects expense linkage', async () => {
    const unrelated = await ledger.add(exampleInput)
    const policy = await repository.save(insuranceInput())
    const paid = await repository.save({ ...policy, payments: [premium] }, policy)
    const expense = (await ledger.list()).find((record) => record.insurance_policy_id)!
    expect(expense).toMatchObject({
      type: 'expense', category: 'Insurance', transaction_date: '2026-10-20', amount_paise: 1400001,
    })
    expect(calculateSummary([expense], '2026-10').expenses).toBe(1400001n)
    await expect(ledger.update(expense, exampleInput)).rejects.toThrow('Insurance')
    const edited = await repository.save({
      ...paid, payments: [{ ...premium, amount_paise: 1500000, payment_date: '2026-10-21' }],
    }, paid)
    expect((await ledger.list()).find((entry) => entry.id === expense.id)).toMatchObject({ amount_paise: 1500000, transaction_date: '2026-10-21' })
    const repriced = await repository.save({ ...edited, name: 'Car renewal', annual_premium_paise: 1600000 }, edited)
    expect((await ledger.list()).find((entry) => entry.id === expense.id)).toMatchObject({ amount_paise: 1500000, description: 'Car renewal annual premium (2026-11-15)' })
    await repository.save({ ...repriced, payments: [] }, repriced)
    expect(await ledger.list()).toEqual([unrelated])
  })

  it('rejects new future renewals but allows changes to existing early payments', async () => {
    const policy = await repository.save(insuranceInput({ first_due_date: '2027-01-15' }))
    await expect(repository.save({
      ...policy, payments: [{ ...premium, due_date: '2027-01-15' }],
    }, policy)).rejects.toThrow('future renewal month')
    expect(await repository.list()).toEqual([policy])

    vi.setSystemTime(new Date('2027-01-01T12:00:00Z'))
    const paid = await repository.save({ ...policy, payments: [{ ...premium, due_date: '2027-01-15' }] }, policy)
    vi.setSystemTime(new Date('2026-11-25T12:00:00Z'))
    const edited = await repository.save({ ...paid, name: 'Updated' }, paid)
    expect(edited.payments).toHaveLength(1)
  })

  it('reverses an insurance payment and rejects stale deletions', async () => {
    const policy = await repository.save(insuranceInput({ payments: [premium] }))
    const expense = (await ledger.list())[0]
    await ledger.remove(expense)
    expect((await repository.list())[0].payments).toEqual([])
    expect(await ledger.list()).toEqual([])
    await expect(ledger.remove(expense)).rejects.toThrow('changed in another tab')
    expect(policy.payments).toHaveLength(1)
  })

  it('rolls back a transaction reversal if the policy update fails', async () => {
    const policy = await repository.save(insuranceInput({ payments: [premium] }))
    const records = await ledger.list()
    const put = IDBObjectStore.prototype.put
    const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore, value: unknown, key?: IDBValidKey,
    ) {
      const request = put.call(this, value, key)
      if (this.name === 'insurancePolicies') this.transaction.abort()
      return request
    })
    await expect(ledger.remove(records[0])).rejects.toThrow()
    spy.mockRestore()
    expect(await repository.list()).toEqual([policy])
    expect(await ledger.list()).toEqual(records)
  })

  it('rejects stale and competing edits without overwriting the winner', async () => {
    const original = await repository.save(insuranceInput())
    const results = await Promise.allSettled([
      repository.save({ ...original, insurer: 'A' }, original),
      repository.save({ ...original, insurer: 'B' }, original),
    ])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1)
    await expect(repository.save(original, original)).rejects.toThrow('changed in another tab')
  })

  it('rolls back policy and expense writes together on failed payment persistence', async () => {
    const original = await repository.save(insuranceInput())
    const put = IDBObjectStore.prototype.put
    const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore, value: unknown, key?: IDBValidKey,
    ) {
      const request = put.call(this, value, key)
      if (this.name === 'transactions') this.transaction.abort()
      return request
    })
    await expect(repository.save({ ...original, payments: [premium] }, original)).rejects.toThrow()
    spy.mockRestore()
    expect(await repository.list()).toEqual([original])
    expect(await ledger.list()).toEqual([])
  })

  it('rolls back payment deletion if the policy update fails', async () => {
    const original = await repository.save(insuranceInput({ payments: [premium] }))
    const before = await ledger.list()
    const put = IDBObjectStore.prototype.put
    const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore, value: unknown, key?: IDBValidKey,
    ) {
      const request = put.call(this, value, key)
      if (this.name === 'insurancePolicies') this.transaction.abort()
      return request
    })
    await expect(repository.save({ ...original, payments: [] }, original)).rejects.toThrow()
    spy.mockRestore()
    expect(await repository.list()).toEqual([original])
    expect(await ledger.list()).toEqual(before)
  })

  it('surfaces missing linked expenses instead of silently regenerating payments', async () => {
    const policy = await repository.save(insuranceInput({ payments: [premium] }))
    const db = await openDB(name)
    const records = await ledger.list()
    await db.delete('transactions', records[0].id)
    db.close()
    await expect(repository.list()).rejects.toThrow('missing or invalid')
    await expect(repository.save(policy, policy)).rejects.toThrow('missing or invalid')
  })

  it('upgrades v11 without altering existing transaction records', async () => {
    const db = await openDB(name, 11, { upgrade(database) {
      database.createObjectStore('transactions', { keyPath: 'id' }).createIndex('transaction_date', 'transaction_date')
      database.createObjectStore('homeLoans', { keyPath: 'id' })
      database.createObjectStore('chits', { keyPath: 'id' })
    } })
    const record = exampleTransaction()
    await db.add('transactions', record)
    db.close()
    expect(await repository.list()).toEqual([])
    expect(await ledger.list()).toEqual([record])
    const current = await openDB(name)
    expect(current.version).toBe(15)
    expect(current.objectStoreNames.contains('insurancePolicies')).toBe(true)
    current.close()
  })
})
