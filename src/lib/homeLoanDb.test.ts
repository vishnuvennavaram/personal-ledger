import { deleteDB, openDB } from 'idb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHomeLoanRepository, createLedgerRepository } from './db'
import { calculateHomeLoan } from './homeLoan'
import { homeLoanInput } from '../test/homeLoanFixtures'
import { exampleInput, exampleTransaction } from '../test/fixtures'
import { calculateSummary } from './ledger'

const name = 'home-loan-storage-test'
const repository = createHomeLoanRepository(name)
const ledger = createLedgerRepository(name)
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-25T12:00:00Z'))
  await deleteDB(name)
})
afterEach(async () => {
  vi.useRealTimers()
  await deleteDB(name)
})

describe('home-loan storage and automatic expenses', () => {
  it('keeps home and personal loans independent through posting, edits, conflict checks and deletion', async () => {
    const personalRepository = createHomeLoanRepository(name, 'personal')
    const home = await repository.save(homeLoanInput())
    const personal = await personalRepository.save(homeLoanInput({ name: 'Personal bank', emi_paise: 1500000 }))
    const originalHomeExpenses = (await ledger.list()).filter((row) => row.home_loan_id === 'primary')
    const personalExpenses = (await ledger.list()).filter((row) => row.home_loan_id === 'personal')
    expect(personalExpenses.length).toBeGreaterThan(0)
    expect(personalExpenses.every((row) => row.category === 'Personal Loan' && row.type === 'expense')).toBe(true)
    expect(new Set([...originalHomeExpenses, ...personalExpenses].map((row) => row.id)).size)
      .toBe(originalHomeExpenses.length + personalExpenses.length)
    await expect(personalRepository.save(home, home)).rejects.toThrow('changed')
    await expect(personalRepository.remove(home)).rejects.toThrow('changed')
    const changed = await personalRepository.save({
      ...personal, part_payments: [{ id: 'part', date: '2026-03-15', amount_paise: 100000 }],
      resets: [{ id: 'reset', date: '2026-04-01', annual_rate_bps: 900 }],
    }, personal)
    expect((await ledger.list()).filter((row) => row.home_loan_id === 'primary')).toEqual(originalHomeExpenses)
    await expect(personalRepository.save(personal, personal)).rejects.toThrow('changed')
    await personalRepository.remove(changed)
    expect(await personalRepository.get()).toBeNull()
    expect(await repository.get()).toEqual(home)
    expect(await ledger.list()).toEqual(originalHomeExpenses)
  })

  it('posts elapsed personal EMIs on ledger access and rolls back failed writes without touching the home loan', async () => {
    const personalRepository = createHomeLoanRepository(name, 'personal')
    const home = await repository.save(homeLoanInput())
    const personal = await personalRepository.save(homeLoanInput({
      name: 'Personal', balance_date: '2026-10-01', first_emi_date: '2026-10-26',
    }))
    const put = IDBObjectStore.prototype.put
    const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore, value: unknown, key?: IDBValidKey,
    ) {
      const request = put.call(this, value, key)
      if (this.name === 'homeLoans') this.transaction.abort()
      return request
    })
    await expect(personalRepository.save({ ...personal, name: 'Changed personal' }, personal)).rejects.toThrow()
    spy.mockRestore()
    expect(await personalRepository.get()).toEqual(personal)
    vi.setSystemTime(new Date('2026-10-26T12:00:00Z'))
    const records = await ledger.list()
    expect(records.filter((row) => row.home_loan_id === 'personal')).toHaveLength(1)
    expect(records.find((row) => row.home_loan_id === 'personal')?.transaction_date).toBe('2026-10-26')
    expect(await repository.get()).toMatchObject({ name: home.name, outstanding_paise: home.outstanding_paise })
    expect(await ledger.list()).toEqual(records)
  })

  it('saves only due EMIs as expenses, retains precision and remains idempotent across reloads', async () => {
    const saved = await repository.save(homeLoanInput())
    const expected = calculateHomeLoan(saved).rows.filter((row) => row.date <= '2026-10-25')
    const records = await ledger.list()
    expect(records).toHaveLength(expected.length)
    expect(records.every((record) => record.type === 'expense' && record.home_loan_id === 'primary'
      && record.category === 'Home Loan' && record.description.includes('assumed paid'))).toBe(true)
    expect(records.map((record) => record.transaction_date).sort()).toEqual(expected.map((row) => row.date))
    expect(calculateSummary(records, '2026-10').expenses).toBe(1000000n)
    expect(await createHomeLoanRepository(name).get()).toEqual(saved)
    expect(await ledger.list()).toEqual(records)
    expect((await repository.get())?.part_payments).toEqual([])
  })

  it('posts newly due EMIs on access but never generates future expenses or duplicate entries', async () => {
    const saved = await repository.save(homeLoanInput({
      balance_date: '2026-10-01', first_emi_date: '2026-10-26',
    }))
    expect(await ledger.list()).toEqual([])
    vi.setSystemTime(new Date('2026-10-26T12:00:00Z'))
    const records = await ledger.list()
    expect(records).toHaveLength(1)
    expect(records[0].transaction_date).toBe('2026-10-26')
    expect(await ledger.list()).toEqual(records)
    await expect(repository.save(saved, saved)).rejects.toThrow('changed in another tab')
  })

  it('reconciles part-payment and reset corrections and protects linked expenses from generic edits', async () => {
    const unrelated = await ledger.add(exampleInput)
    const saved = await repository.save(homeLoanInput())
    const withPart = await repository.save({
      ...saved, part_payments: [{ id: 'part', date: '2026-03-15', amount_paise: 1000000 }],
      resets: [{ id: 'reset', date: '2026-04-01', annual_rate_bps: 600 }],
    }, saved)
    const records = await ledger.list()
    const part = records.find((record) => record.id.endsWith('part:part'))!
    expect(part).toMatchObject({ type: 'expense', amount_paise: 1000000, transaction_date: '2026-03-15' })
    await expect(ledger.update(part, exampleInput)).rejects.toThrow('Loans')
    await expect(ledger.remove(part)).rejects.toThrow('Loans')
    await expect(repository.remove(saved)).rejects.toThrow('changed in another tab')
    const corrected = await repository.save({ ...withPart, part_payments: [], resets: [] }, withPart)
    expect((await ledger.list()).some((record) => record.id === part.id)).toBe(false)
    await repository.remove(corrected)
    expect(await repository.get()).toBeNull()
    expect(await ledger.list()).toEqual([unrelated])
  })

  it('rejects invalid or competing saves without overwriting the winning loan', async () => {
    const original = await repository.save(homeLoanInput())
    await expect(repository.save({ ...original, emi_paise: 1 }, original)).rejects.toThrow('does not cover')
    const results = await Promise.allSettled([
      repository.save({ ...original, name: 'Bank A' }, original),
      repository.save({ ...original, name: 'Bank B' }, original),
    ])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1)
    await expect(repository.save(homeLoanInput())).rejects.toThrow('changed in another tab')
  })

  it('rolls back both the loan and its expenses on a failed expense write', async () => {
    const saved = await repository.save(homeLoanInput())
    const before = await ledger.list()
    const put = IDBObjectStore.prototype.put
    const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore, value: unknown, key?: IDBValidKey,
    ) {
      const request = put.call(this, value, key)
      if (this.name === 'transactions') this.transaction.abort()
      return request
    })
    await expect(repository.save({ ...saved, name: 'Changed name' }, saved)).rejects.toThrow()
    spy.mockRestore()
    expect(await repository.get()).toEqual(saved)
    expect(await ledger.list()).toEqual(before)
  })

  it('rejects missing linked expenses instead of silently replacing corrupted history', async () => {
    await repository.save(homeLoanInput())
    const records = await ledger.list()
    const db = await openDB(name)
    await db.delete('transactions', records[0].id)
    db.close()
    await expect(repository.get()).rejects.toThrow('missing or invalid')
  })

  it('upgrades v9 by adding home-loan storage without changing existing records', async () => {
    const old = await openDB(name, 9, { upgrade(database) {
      database.createObjectStore('transactions', { keyPath: 'id' }).createIndex('transaction_date', 'transaction_date')
    } })
    const record = exampleTransaction()
    await old.add('transactions', record)
    old.close()
    expect(await repository.get()).toBeNull()
    expect(await ledger.list()).toEqual([record])
    const current = await openDB(name)
    expect(current.version).toBe(12)
    expect(current.objectStoreNames.contains('homeLoans')).toBe(true)
    current.close()
  })
})
