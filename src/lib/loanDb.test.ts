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
  it('persists an adjusted split across fresh connections and allows reverting to automatic', async () => {
    const saved = await repository.save(exampleLoanInput({ payments: [{
      ...payment('p', '2026-02-10', 10000), interest_override_paise: 10000,
    }] }))
    const reopened = (await createLoanRepository(name).list())[0]
    expect(reopened.payments[0].interest_override_paise).toBe(10000)
    await repository.save({ ...reopened, payments: [payment('p', '2026-02-10', 10000)] }, saved)
    expect((await repository.list())[0].payments[0].interest_override_paise).toBeUndefined()
  })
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
    expect(current.version).toBe(15)
    expect(current.objectStoreNames.contains('equityContributions')).toBe(true)
    expect(current.objectStoreNames.contains('equityPortfolio')).toBe(true)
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
  it('tracks lent principal as one linked investment, but not borrowed principal', async () => {
    const ledger = createLedgerRepository(name)
    const saved = await repository.save(exampleLoanInput())
    expect(await ledger.list()).toMatchObject([{
      type: 'investment', amount_paise: 5000000, category: 'P2P lending',
      description: 'Test loan principal lent', transaction_date: '2026-01-10', loan_id: saved.id,
    }])
    const linked = (await ledger.list())[0]
    await expect(ledger.remove(linked)).rejects.toThrow('Delete linked P2P investments from P2P')

    const updated = await repository.save({
      ...saved, principal_paise: 4000000, start_date: '2026-02-10',
    }, saved)
    expect(await ledger.list()).toMatchObject([{
      amount_paise: 4000000, transaction_date: '2026-02-10', loan_id: updated.id,
    }])
    const borrowed = await repository.save({ ...updated, direction: 'borrowed' }, updated)
    expect(await ledger.list()).toEqual([])
    await repository.save({ ...borrowed, direction: 'lent' }, borrowed)
    expect(await ledger.list()).toHaveLength(1)
    const lentAgain = (await repository.list())[0]
    await repository.remove(lentAgain)
    expect(await ledger.list()).toEqual([])
  })

  it('tracks each additional principal advance as an investment on its lending date', async () => {
    const ledger = createLedgerRepository(name)
    const saved = await repository.save(exampleLoanInput({ advances: [
      { id: 'advance-one', date: '2026-03-10', amount_paise: 2000000 },
    ] }))
    expect(await ledger.list()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'advance-one', loan_id: saved.id, amount_paise: 2000000, transaction_date: '2026-03-10' }),
    ]))
    expect(await ledger.list()).toHaveLength(2)

    const updated = await repository.save({ ...saved, advances: [] }, saved)
    expect(await ledger.list()).toHaveLength(1)
    expect((await repository.list())[0].advances).toEqual([])
    await repository.remove(updated)
    expect(await ledger.list()).toEqual([])
  })

  it('migrates existing SIP allocations into one investment and adds lent P2P principal', async () => {
    const old = await openDB(name, 8, { upgrade(database) {
      database.createObjectStore('transactions', { keyPath: 'id' }).createIndex('transaction_date', 'transaction_date')
      database.createObjectStore('loans', { keyPath: 'id' })
      database.createObjectStore('loanDocuments', { keyPath: 'id' }).createIndex('loanId', 'loanId')
      database.createObjectStore('creditCards', { keyPath: 'id' })
      database.createObjectStore('cardPayments', { keyPath: 'id' }).createIndex('cardMonth', ['cardId', 'month'], { unique: true })
      database.createObjectStore('equityContributions', { keyPath: 'id' })
      database.createObjectStore('equityPortfolio', { keyPath: 'id' })
    } })
    const timestamp = '2026-10-01T00:00:00.000Z'
    await old.put('loans', {
      ...exampleLoanInput(), id: 'lent-loan', created_at: timestamp, updated_at: timestamp,
    })
    await old.put('loans', {
      ...exampleLoanInput({ direction: 'borrowed', name: 'Borrowed loan' }),
      id: 'borrowed-loan', created_at: timestamp, updated_at: timestamp,
    })
    const oldTransactions = [
      {
        id: 'sip-one', type: 'investment', amount_paise: 2000, description: 'Fund one SIP',
        category: 'Equity SIP', transaction_date: '2026-10-01',
        equity_contribution_id: 'contribution', equity_fund_id: 'fund-one',
        created_at: timestamp, updated_at: timestamp,
      },
      {
        id: 'sip-two', type: 'investment', amount_paise: 3000, description: 'Fund two SIP',
        category: 'Equity SIP', transaction_date: '2026-10-01',
        equity_contribution_id: 'contribution', equity_fund_id: 'fund-two',
        created_at: timestamp, updated_at: timestamp,
      },
    ]
    for (const transaction of oldTransactions) await old.put('transactions', transaction)
    await old.put('equityContributions', {
      id: 'contribution', date: '2026-10-01', amount_paise: 5000,
      allocations: [
        { fundId: 'fund-one', amount_paise: 2000, transaction_id: 'sip-one' },
        { fundId: 'fund-two', amount_paise: 3000, transaction_id: 'sip-two' },
      ],
      created_at: timestamp, updated_at: timestamp,
    })
    old.close()

    const transactions = await createLedgerRepository(name).list()
    expect(transactions).toHaveLength(2)
    expect(transactions).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'investment', amount_paise: 5000, category: 'SIP',
        description: 'SIP contribution', equity_contribution_id: 'contribution',
      }),
      expect.objectContaining({
        type: 'investment', amount_paise: 5000000, category: 'P2P lending',
        loan_id: 'lent-loan',
      }),
    ]))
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
