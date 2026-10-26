import { deleteDB, openDB } from 'idb'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createCardRepository, createLedgerRepository } from './db'
import { exampleTransaction } from '../test/fixtures'
import { exampleLoan } from '../test/loanFixtures'
import { cardMonthlyAverage } from './cards'
import type { CardPayment } from '../types/card'

describe('12-month card average', () => {
  const payment = (month: string, amount_paise: number, cardId = 'one'): CardPayment => ({
    id: `${month}-${cardId}`, cardId, month, amount_paise, date: `${month}-15`, updated_at: '2026-01-01T00:00:00Z',
  })
  it('combines cards per month and divides by distinct months with data within the inclusive window', () => {
    const result = cardMonthlyAverage([
      payment('2025-10', 990000), payment('2025-11', 100000),
      payment('2025-11', 200000, 'two'), payment('2026-10', 500000),
      payment('2026-11', 990000),
    ], '2026-10')
    expect(result).toEqual({ firstMonth: '2025-11', months: 2, total: 800000n, average: 400000n })
  })
  it('handles no data, year transitions, and rounds fractional paise half up', () => {
    expect(cardMonthlyAverage([], '2026-01')).toMatchObject({ firstMonth: '2025-02', months: 0, average: 0n })
    expect(cardMonthlyAverage([payment('2026-01', 101), payment('2025-12', 100)], '2026-01').average).toBe(101n)
    expect(() => cardMonthlyAverage([], 'invalid')).toThrow('valid summary month')
  })
})

const name = 'cards-test'
const cards = createCardRepository(name)
const ledger = createLedgerRepository(name)
afterEach(async () => { await deleteDB(name) })

async function setup() {
  const card = await cards.addCard('Everyday')
  const input = { cardId: card.id, month: '2026-01', date: '2026-02-10', amount_paise: 500000 }
  return { card, input }
}

describe('linked credit card payments', () => {
  it('creates, updates and deletes the linked expense atomically across fresh connections', async () => {
    const { input } = await setup()
    const payment = await cards.savePayment(input)
    const expense = (await ledger.list())[0]
    expect(expense).toMatchObject({ id: payment.id, card_payment_id: payment.id, category: 'Credit Card', amount_paise: 500000, transaction_date: '2026-02-10' })
    expect((await createCardRepository(name).list()).payments).toEqual([payment])
    await expect(ledger.update(expense, { ...expense, amount_paise: 1 })).rejects.toThrow('Credit Cards')
    await expect(ledger.remove(expense)).rejects.toThrow('Credit Cards')
    const updated = await cards.savePayment({ ...input, amount_paise: 600000, date: '2026-02-11' }, payment)
    expect((await ledger.list())[0]).toMatchObject({ amount_paise: 600000, transaction_date: '2026-02-11', created_at: expense.created_at })
    await expect(cards.removePayment(payment)).rejects.toThrow('another tab')
    await cards.removePayment(updated)
    expect(await ledger.list()).toEqual([])
    expect((await cards.list()).payments).toEqual([])
  })
  it('enforces one payment per card/month including concurrent creates but permits other cards and months', async () => {
    const { input } = await setup()
    const results = await Promise.allSettled([cards.savePayment(input), cards.savePayment(input)])
    expect(results.filter((item) => item.status === 'fulfilled')).toHaveLength(1)
    expect(await ledger.list()).toHaveLength(1)
    await cards.savePayment({ ...input, month: '2026-02' })
    const other = await cards.addCard('Other')
    await cards.savePayment({ ...input, cardId: other.id })
    expect(await ledger.list()).toHaveLength(3)
  })
  it('saves a batch atomically when a later card conflicts with an existing payment', async () => {
    const { input } = await setup()
    const other = await cards.addCard('Other')
    await cards.savePayment({ ...input, cardId: other.id })
    await expect(cards.savePayments([
      { input },
      { input: { ...input, cardId: other.id, amount_paise: 90000 } },
    ])).rejects.toThrow('already has a payment')
    expect((await cards.list()).payments).toHaveLength(1)
    expect(await ledger.list()).toHaveLength(1)
  })
  it('validates cards, months, dates and amounts', async () => {
    const { input } = await setup()
    await expect(cards.addCard(' everyday ')).rejects.toThrow('already exists')
    await expect(cards.addCard(' ')).rejects.toThrow('card name')
    for (const override of [
      { month: '2026-13' }, { month: '9999-01' }, { date: '2026-02-30' },
      { date: '9999-01-01' }, { amount_paise: 1.5 }, { amount_paise: 50000001 }, { cardId: 'missing' },
    ]) await expect(cards.savePayment({ ...input, ...override })).rejects.toThrow()
    expect(await ledger.list()).toEqual([])
  })
  it('saves a zero payment and enforces the five-lakh maximum', async () => {
    const { input } = await setup()
    const zero = await cards.savePayment({ ...input, amount_paise: 0 })
    expect(zero.amount_paise).toBe(0)
    expect(await ledger.list()).toMatchObject([{ card_payment_id: zero.id, amount_paise: 0 }])
    await cards.removePayment(zero)
    const maximum = await cards.savePayment({ ...input, amount_paise: 50000000 })
    expect(maximum.amount_paise).toBe(50000000)
  })
  it('queries only the requested card and inclusive month range', async () => {
    const { card, input } = await setup()
    const other = await cards.addCard('Other')
    await cards.savePayment(input)
    const feb = await cards.savePayment({ ...input, month: '2026-02' })
    await cards.savePayment({ ...input, month: '2026-03' })
    await cards.savePayment({ ...input, cardId: other.id, month: '2026-02' })
    expect((await cards.list({ from: '2026-02', to: '2026-02', cardId: card.id })).payments).toEqual([feb])
    expect((await cards.list({ from: '2026-02', to: '2026-03' })).payments).toHaveLength(3)
    await expect(cards.list({ from: '2026-03', to: '2026-01' })).rejects.toThrow('valid card history')
  })
  it('rolls back both records when saving or deleting aborts', async () => {
    const { input } = await setup()
    const put = IDBObjectStore.prototype.put
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(function (this: IDBObjectStore, value: unknown) {
      const request = put.call(this, value)
      this.transaction.abort()
      return request
    })
    await expect(cards.savePayment(input)).rejects.toThrow()
    expect((await cards.list()).payments).toEqual([])
    expect(await ledger.list()).toEqual([])
    const saved = await cards.savePayment(input)
    const remove = IDBObjectStore.prototype.delete
    vi.spyOn(IDBObjectStore.prototype, 'delete').mockImplementationOnce(function (this: IDBObjectStore, key: IDBValidKey | IDBKeyRange) {
      const request = remove.call(this, key)
      this.transaction.abort()
      return request
    })
    await expect(cards.removePayment(saved)).rejects.toThrow()
    expect((await cards.list()).payments).toEqual([saved])
    expect(await ledger.list()).toHaveLength(1)
  })
  it('upgrades v3 preserving loan, document and general records', async () => {
    const old = await openDB(name, 3, { upgrade(db) {
      db.createObjectStore('transactions', { keyPath: 'id' }).createIndex('transaction_date', 'transaction_date')
      db.createObjectStore('loans', { keyPath: 'id' })
      db.createObjectStore('loanDocuments', { keyPath: 'id' }).createIndex('loanId', 'loanId')
    } })
    const transaction = exampleTransaction()
    const loan = exampleLoan()
    const document = { id: 'doc', loanId: loan.id, name: 'proof', file: 'existing bytes' }
    await old.add('transactions', transaction)
    await old.add('loans', loan)
    await old.add('loanDocuments', document)
    old.close()
    expect(await cards.list()).toEqual({ cards: [], payments: [] })
    const current = await openDB(name)
    expect(current.version).toBe(15)
    expect(current.objectStoreNames.contains('equityContributions')).toBe(true)
    expect(current.objectStoreNames.contains('equityPortfolio')).toBe(true)
    expect(await current.get('loans', loan.id)).toEqual(loan)
    expect(await current.get('loanDocuments', 'doc')).toEqual(document)
    current.close()
    const migratedTransactions = await ledger.list()
    expect(migratedTransactions).toHaveLength(2)
    expect(migratedTransactions).toEqual(expect.arrayContaining([
      transaction,
      expect.objectContaining({
        type: 'investment', amount_paise: loan.principal_paise,
        category: 'P2P lending', loan_id: loan.id,
      }),
    ]))
  })
})
