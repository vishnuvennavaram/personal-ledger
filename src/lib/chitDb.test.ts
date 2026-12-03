import { deleteDB, openDB } from 'idb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createChitRepository, createLedgerRepository } from './db'
import { chitInput } from '../test/chitFixtures'
import { exampleInput, exampleTransaction } from '../test/fixtures'
import { calculateSummary } from './ledger'

const name = 'chit-storage-test'
const repository = createChitRepository(name)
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

describe('chit persistence and investment lifecycle', () => {
  it('records only confirmed payments and requires installments in schedule order', async () => {
    const saved = await repository.save(chitInput({
      overrides: [{ month: '2026-09', amount_paise: 999999 }],
      payouts: [{ id: 'p', date: '2026-09-10', amount_paise: 5000000 }],
    }))
    await repository.save(chitInput({ name: 'Future chit', start_month: '2026-11' }))
    expect(await ledger.list()).toEqual([])
    expect((await repository.list()).find((entry) => entry.id === saved.id)).toEqual(saved)
    vi.setSystemTime(new Date('2026-11-01T12:00:00Z'))
    expect(await ledger.list()).toEqual([])
    await expect(repository.pay(saved, '2026-09', 999999)).rejects.toThrow('next unpaid installment (2026-08)')
    const august = await repository.pay(saved, '2026-08', 1000000)
    expect((await ledger.list())[0]).toMatchObject({
      id: `chit:${saved.id}:2026-08`, type: 'investment', category: 'Chit fund',
      description: 'Family chit installment payment', amount_paise: 1000000, transaction_date: '2026-08-01',
    })
    await expect(repository.pay(august, '2026-10', 1000000)).rejects.toThrow('next unpaid installment (2026-09)')
    const september = await repository.pay(august, '2026-09', 999999)
    expect((await ledger.list()).map((entry) => entry.transaction_date).sort())
      .toEqual(['2026-08-01', '2026-09-01'])
    expect(calculateSummary(await ledger.list(), '2026-09')).toMatchObject({ income: 0n, expenses: 0n })
    await expect(repository.pay(saved, '2026-10', 1000000)).rejects.toThrow('changed in another tab')
    expect(september.posted_through).toBe('2026-09')
  })

  it('resets legacy assumed-paid installments once and removes their linked entries', async () => {
    const saved = await repository.save(chitInput())
    const db = await openDB(name)
    const legacy = { ...saved, posted_through: '2026-10' }
    delete legacy.payment_tracking
    await db.put('chits', legacy)
    for (const month of ['2026-08', '2026-09', '2026-10']) {
      await db.put('transactions', {
        id: `chit:${saved.id}:${month}`, chit_id: saved.id, type: 'investment',
        category: 'Chit fund', description: `${saved.name} installment (assumed paid)`,
        transaction_date: `${month}-01`, amount_paise: saved.monthly_amount_paise,
        created_at: saved.created_at, updated_at: saved.updated_at,
      })
    }
    db.close()
    const migrated = (await repository.list())[0]
    expect(migrated).toMatchObject({ posted_through: '', payment_tracking: 'explicit' })
    expect(await ledger.list()).toEqual([])
    expect((await repository.list())[0]).toEqual(migrated)
  })

  it('reconciles corrected amounts and start months while protecting confirmed payments', async () => {
    const saved = await repository.save(chitInput())
    const paid = await repository.pay(saved, '2026-08', 1000000)
    const corrected = await repository.save({
      ...paid, start_month: '2026-09', end_month: '2027-01',
      overrides: [{ month: '2026-09', amount_paise: 1200001 }],
    }, paid)
    expect(corrected.posted_through).toBe('2026-09')
    const records = await ledger.list()
    expect(records).toHaveLength(1)
    expect(records[0]).toMatchObject({ id: `chit:${saved.id}:2026-09`, transaction_date: '2026-09-01', amount_paise: 1200001 })
    await expect(repository.save({
      ...corrected, overrides: [{ month: '2026-09', amount_paise: 0 }],
    }, corrected)).rejects.toThrow('confirmed payment must keep a positive')
    await expect(ledger.update(records[0], exampleInput)).rejects.toThrow('Chits')
    await expect(repository.save(corrected, paid)).rejects.toThrow('changed in another tab')
    const secondPaid = await repository.pay(corrected, '2026-10', 1000000)
    const beforeShortening = await ledger.list()
    await expect(repository.save({
      ...secondPaid, start_month: '2026-11', end_month: '2026-11',
      overrides: [{ month: '2026-11', amount_paise: 1000000 }],
    }, secondPaid)).rejects.toThrow('shorter than the number of confirmed installments')
    expect(await ledger.list()).toEqual(beforeShortening)
  })

  it('reverses one installment without losing later payments and allows paying it again', async () => {
    const saved = await repository.save(chitInput())
    const august = await repository.pay(saved, '2026-08', 1000000)
    const september = await repository.pay(august, '2026-09', 900000)
    await repository.pay(september, '2026-10', 800000)
    const records = await ledger.list()
    const reversed = records.find((entry) => entry.transaction_date === '2026-09-01')!
    await ledger.remove(reversed)
    const [chit] = await repository.list()
    expect(chit).toMatchObject({ posted_through: '2026-10', reversed_months: ['2026-09'] })
    expect((await ledger.list()).map((entry) => entry.transaction_date).sort())
      .toEqual(['2026-08-01', '2026-10-01'])
    await expect(ledger.remove(reversed)).rejects.toThrow('changed in another tab')
    await expect(repository.pay(chit, '2026-11', 1000000)).rejects.toThrow('next unpaid installment (2026-09)')
    const repaid = await repository.pay(chit, '2026-09', 950000)
    expect(repaid.posted_through).toBe('2026-10')
    expect(repaid.reversed_months).toEqual([])
    expect((await ledger.list()).find((entry) => entry.transaction_date === '2026-09-01')?.amount_paise).toBe(950000)
  })

  it('preserves a reversed installment when editing the schedule and trims reversed trailing months', async () => {
    const saved = await repository.save(chitInput())
    const august = await repository.pay(saved, '2026-08', 1000000)
    await repository.pay(august, '2026-09', 900000)
    const original = (await ledger.list()).find((entry) => entry.transaction_date === '2026-08-01')!
    await ledger.remove(original)
    const [reversed] = await repository.list()
    const shifted = await repository.save({
      ...reversed, start_month: '2026-09', end_month: '2027-01', overrides: [],
    }, reversed)
    expect(shifted).toMatchObject({ posted_through: '2026-10', reversed_months: ['2026-09'] })
    const records = await ledger.list()
    expect(records).toHaveLength(1)
    expect(records[0].transaction_date).toBe('2026-10-01')
    await ledger.remove(records[0])
    expect((await repository.list())[0]).toMatchObject({ posted_through: '', reversed_months: [] })
  })

  it('rolls back a chit reversal if its updated record cannot be saved', async () => {
    const chit = await repository.save(chitInput())
    const paid = await repository.pay(chit, '2026-08', 1000000)
    const records = await ledger.list()
    const put = IDBObjectStore.prototype.put
    const spy = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore, value: unknown, key?: IDBValidKey,
    ) {
      const request = put.call(this, value, key)
      if (this.name === 'chits') this.transaction.abort()
      return request
    })
    await expect(ledger.remove(records[0])).rejects.toThrow()
    spy.mockRestore()
    expect(await repository.list()).toEqual([paid])
    expect(await ledger.list()).toEqual(records)
  })

  it('closes only after completion, deletes just this chit and its history, and posts exactly one total payout income', async () => {
    const unrelated = await ledger.add(exampleInput)
    const saved = await repository.save(chitInput({
      end_month: '2026-09', payouts: [{ id: 'early', date: '2026-08-15', amount_paise: 5000000 }],
    }))
    const other = await repository.save(chitInput({ name: 'Other chit' }))
    await expect(repository.close(other, 6000000, '2026-10-25')).rejects.toThrow('end date')
    const paidSaved = await repository.pay(saved, '2026-08', 1000000)
    const income = await repository.close(paidSaved, 6000000, '2026-10-25')
    expect(income).toMatchObject({
      type: 'income', category: 'Chit payout', description: 'Family chit final payout',
      amount_paise: 6000000, transaction_date: '2026-10-25',
    })
    expect(income.chit_id).toBeUndefined()
    expect((await repository.list()).map((entry) => entry.id)).toEqual([other.id])
    const records = await ledger.list()
    expect(records.some((entry) => entry.chit_id === saved.id)).toBe(false)
    expect(records).toContainEqual(unrelated)
    expect(records.filter((entry) => entry.type === 'income')).toEqual([income])
    expect(records.filter((entry) => entry.chit_id === other.id)).toHaveLength(0)
    expect(paidSaved.posted_through).toBe('2026-08')
    await expect(repository.close(paidSaved, 6000000, '2026-10-25')).rejects.toThrow('changed in another tab')
    expect(await ledger.list()).toEqual(records)
  })

  it('rejects competing revisions without losing the winning update', async () => {
    const saved = await repository.save(chitInput())
    const results = await Promise.allSettled([
      repository.save({ ...saved, name: 'First' }, saved),
      repository.save({ ...saved, name: 'Second' }, saved),
    ])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1)
  })

  it('closes with net income after charges and no separate consumed expense', async () => {
    const saved = await repository.save(chitInput({ end_month: '2026-09' }))
    await expect(repository.close(saved, 5000000, '2026-10-25', 5000000)).rejects.toThrow('less than')
    expect(await repository.list()).toEqual([saved])
    const income = await repository.close(saved, 5000000, '2026-10-25', 200001)
    expect(income.amount_paise).toBe(4799999)
    expect(income.description).toBe('Family chit final payout')
    expect(await ledger.list()).toEqual([income])
    expect(calculateSummary([income], '2026-10')).toEqual({ balance: 4799999n, income: 4799999n, expenses: 0n })
  })

  it('permits early closure only with approval, preserves other chits, and stops future postings', async () => {
    const saved = await repository.save(chitInput())
    const other = await repository.save(chitInput({ name: 'Other' }))
    await expect(repository.close(saved, 5000000, '2026-10-25')).rejects.toThrow('early-closure approval')
    expect(await repository.list()).toHaveLength(2)
    const income = await repository.close(saved, 5000000, '2026-10-25', 100000, true)
    expect(income.amount_paise).toBe(4900000)
    vi.setSystemTime(new Date('2026-11-01T12:00:00Z'))
    const records = await ledger.list()
    expect(records.some((entry) => entry.chit_id === saved.id)).toBe(false)
    expect(records.filter((entry) => entry.chit_id === other.id)).toHaveLength(0)
    expect((await repository.list()).map((chit) => chit.id)).toEqual([other.id])
  })

  it('rolls back creation and correction when investment writes fail', async () => {
    const put = IDBObjectStore.prototype.put
    const fail = () => vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
      this: IDBObjectStore, value: unknown, key?: IDBValidKey,
    ) {
      const request = put.call(this, value, key)
      if (this.name === 'transactions' || this.name === 'chits') this.transaction.abort()
      return request
    })
    const createSpy = fail()
    await expect(repository.save(chitInput())).rejects.toThrow()
    createSpy.mockRestore()
    expect(await repository.list()).toEqual([])
    expect(await ledger.list()).toEqual([])
    const saved = await repository.save(chitInput())
    const before = await ledger.list()
    const updateSpy = fail()
    await expect(repository.save({ ...saved, monthly_amount_paise: 2000000 }, saved)).rejects.toThrow()
    updateSpy.mockRestore()
    expect(await repository.list()).toEqual([saved])
    expect(await ledger.list()).toEqual(before)
  })

  it('rolls back deletion of chit and investments if final income cannot be written', async () => {
    const saved = await repository.save(chitInput({ end_month: '2026-09' }))
    const before = await ledger.list()
    const add = IDBObjectStore.prototype.add
    const spy = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (
      this: IDBObjectStore, value: unknown, key?: IDBValidKey,
    ) {
      const request = add.call(this, value, key)
      if (this.name === 'transactions') this.transaction.abort()
      return request
    })
    await expect(repository.close(saved, 5000000, '2026-10-25')).rejects.toThrow()
    spy.mockRestore()
    expect(await repository.list()).toEqual([saved])
    expect(await ledger.list()).toEqual(before)
  })

  it('surfaces missing linked investments rather than silently changing corrupted history', async () => {
    const saved = await repository.save(chitInput())
    await repository.pay(saved, '2026-08', 1000000)
    const records = await ledger.list()
    const db = await openDB(name)
    await db.delete('transactions', records[0].id)
    db.close()
    await expect(repository.list()).rejects.toThrow('missing or invalid')
  })

  it('upgrades v10 to v11 without altering existing financial records', async () => {
    const old = await openDB(name, 10, { upgrade(database) {
      database.createObjectStore('transactions', { keyPath: 'id' }).createIndex('transaction_date', 'transaction_date')
      database.createObjectStore('homeLoans', { keyPath: 'id' })
    } })
    const record = exampleTransaction()
    await old.add('transactions', record)
    old.close()
    expect(await repository.list()).toEqual([])
    expect(await ledger.list()).toEqual([record])
    const db = await openDB(name)
    expect(db.version).toBe(15)
    expect(db.objectStoreNames.contains('chits')).toBe(true)
    db.close()
  })
})
