import { deleteDB, openDB } from 'idb'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createEquitySipRepository, createLedgerRepository } from './db'
import { calculateCurrentPortfolioValue, calculateLongestSIPStreak } from './equitySip'

const databaseName = 'personal-ledger-equity-test'
const repository = createEquitySipRepository(databaseName)
const ledger = createLedgerRepository(databaseName)

beforeEach(async () => { await deleteDB(databaseName) })
afterEach(async () => { await deleteDB(databaseName) })

describe('Equity SIP storage', () => {
  it('records all fund allocations as one investment without counting them as income or expense', async () => {
    await repository.savePortfolio({
      current_value_paise: null, valuation_date: null, schedule_end_month: null,
      funds: [
        { id: 'fund-one', name: 'Index fund', monthly_amount_paise: 15000 },
        { id: 'fund-two', name: 'Bond fund', monthly_amount_paise: 10000 },
      ],
    })
    const contribution = await repository.saveContribution({
      allocations: [
        { fundId: 'fund-one', amount_paise: 12345 },
        { fundId: 'fund-two', amount_paise: 10000 },
      ],
      date: '2026-10-01',
    })
    expect(contribution.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(await repository.list()).toMatchObject({
      contributions: [contribution], portfolio: {
        funds: [{ id: 'fund-one', name: 'Index fund' }, { id: 'fund-two', name: 'Bond fund' }],
      },
    })
    const transactions = await ledger.list()
    expect(transactions).toHaveLength(1)
    expect(transactions[0]).toMatchObject({
      type: 'investment', amount_paise: 22345, category: 'SIP', description: 'SIP contribution',
      transaction_date: '2026-10-01', equity_contribution_id: contribution.id,
    })
    expect((await ledger.list()).filter((item) => item.type === 'expense')).toEqual([])
  })

  it('updates and removes contributions with stale-write protection', async () => {
    await repository.savePortfolio({
      current_value_paise: null, valuation_date: null, schedule_end_month: null,
      funds: [{ id: 'fund-one', name: 'Index fund', monthly_amount_paise: 20000 }],
    })
    const original = await repository.saveContribution({
      allocations: [{ fundId: 'fund-one', amount_paise: 10000 }], date: '2026-09-01',
    })
    const updated = await repository.saveContribution({
      allocations: [{ fundId: 'fund-one', amount_paise: 20000 }], date: '2026-09-02',
    }, original)
    expect(updated.id).toBe(original.id)
    expect(updated.created_at).toBe(original.created_at)
    expect(await ledger.list()).toMatchObject([{
      type: 'investment', amount_paise: 20000, transaction_date: '2026-09-02',
      equity_contribution_id: original.id, category: 'SIP',
    }])
    await expect(repository.removeContribution(original)).rejects.toThrow('changed in another tab')
    await repository.removeContribution(updated)
    expect((await repository.list()).contributions).toEqual([])
    expect(await ledger.list()).toEqual([])
  })

  it('persists portfolio valuation and schedule settings', async () => {
    const input = {
      current_value_paise: 500000, valuation_date: '2026-10-01',
      funds: [{ id: 'fund-one', name: 'Index fund', monthly_amount_paise: 25000 }],
      schedule_end_month: '2027-03',
    }
    const saved = await repository.savePortfolio(input)
    expect(await createEquitySipRepository(databaseName).list()).toMatchObject({ portfolio: saved })
    const updated = await repository.savePortfolio({
      ...input, funds: [{ ...input.funds[0], monthly_amount_paise: 30000 }],
    }, saved)
    expect(updated.updated_at).not.toBe(saved.updated_at)
    await expect(repository.savePortfolio(input, saved)).rejects.toThrow('changed in another tab')
  })

  it('rejects future contributions without storing them', async () => {
    await repository.savePortfolio({
      current_value_paise: null, valuation_date: null, schedule_end_month: null,
      funds: [{ id: 'fund-one', name: 'Index fund', monthly_amount_paise: 1000 }],
    })
    await expect(repository.saveContribution({
      allocations: [{ fundId: 'fund-one', amount_paise: 1000 }], date: '9999-12-31',
    }))
      .rejects.toThrow('on or before today')
    expect((await repository.list()).contributions).toEqual([])
  })

  it('removes a selected fund and all only its historical allocations', async () => {
    const portfolio = await repository.savePortfolio({
      current_value_paise: null, valuation_date: null, schedule_end_month: null,
      funds: [
        { id: 'fund-one', name: 'Index fund', monthly_amount_paise: 1000 },
        { id: 'fund-two', name: 'Bond fund', monthly_amount_paise: 2000 },
      ],
    })
    await repository.saveContribution({
      allocations: [{ fundId: 'fund-one', amount_paise: 1500 }, { fundId: 'fund-two', amount_paise: 2500 }],
      date: '2026-09-01',
    })
    const updated = await repository.removeFund('fund-one', portfolio)
    expect(updated.funds.map((fund) => fund.id)).toEqual(['fund-two'])
    expect((await repository.list()).contributions[0]).toMatchObject({
      amount_paise: 4000,
      unallocated_amount_paise: 1500,
      allocations: [{ fundId: 'fund-two', amount_paise: 2500 }],
    })
    expect(await ledger.list()).toHaveLength(1)
    expect(await ledger.list()).toMatchObject([{ type: 'investment', amount_paise: 4000, category: 'SIP' }])
  })

  it('archives old fund details but keeps lifetime amounts and contribution months', async () => {
    await repository.savePortfolio({
      current_value_paise: 50000, valuation_date: '2024-01-01', schedule_end_month: null,
      funds: [{ id: 'fund-one', name: 'Index fund', monthly_amount_paise: 1000 }],
    })
    const database = await openDB(databaseName)
    const oldTransaction = {
      id: 'old-sip-transaction',
      type: 'investment' as const,
      amount_paise: 2000,
      description: 'SIP contribution',
      category: 'SIP',
      transaction_date: '2024-01-15',
      equity_contribution_id: 'old-sip',
      created_at: '2024-01-15T00:00:00Z',
      updated_at: '2024-01-15T00:00:00Z',
    }
    await database.put('equityContributions', {
      id: 'old-sip', date: '2024-01-15', amount_paise: 2000,
      allocations: [{ fundId: 'fund-one', amount_paise: 2000 }],
      transaction_id: oldTransaction.id,
      created_at: oldTransaction.created_at, updated_at: oldTransaction.updated_at,
    })
    await database.put('transactions', oldTransaction)
    database.close()

    const result = await repository.list()
    expect(result.contributions[0]).toMatchObject({
      id: 'old-sip', amount_paise: 2000, archived: true,
      allocations: [], unallocated_amount_paise: 2000,
    })
    expect(result.contributions.reduce((total, item) => total + BigInt(item.amount_paise), 0n)).toBe(2000n)
    expect(calculateCurrentPortfolioValue(result.portfolio, result.contributions)).toBe(52000n)
    expect(calculateLongestSIPStreak(result.contributions)).toBe(1)
    expect(await ledger.list()).toMatchObject([{
      type: 'investment', amount_paise: 2000, category: 'SIP',
      equity_contribution_id: 'old-sip',
    }])
  })

  it('migrates v5 single-fund records without losing values or contribution history', async () => {
    const old = await openDB(databaseName, 5, { upgrade(db) {
      db.createObjectStore('transactions', { keyPath: 'id' }).createIndex('transaction_date', 'transaction_date')
      db.createObjectStore('equityContributions', { keyPath: 'id' })
      db.createObjectStore('equityPortfolio', { keyPath: 'id' })
    } })
    await old.put('equityPortfolio', {
      id: 'primary', current_value_paise: 500000, valuation_date: '2026-10-01',
      monthly_amount_paise: 25000, schedule_end_month: '2027-03',
      created_at: '2026-10-01T00:00:00Z', updated_at: '2026-10-01T00:00:00Z',
    })
    await old.put('equityContributions', {
      id: 'legacy-contribution', amount_paise: 10000, date: '2026-09-01',
      created_at: '2026-09-01T00:00:00Z', updated_at: '2026-09-01T00:00:00Z',
    })
    old.close()
    const migrated = await repository.list()
    expect(migrated.portfolio).toMatchObject({
      current_value_paise: 500000,
      funds: [{ id: 'legacy-equity', name: 'Existing SIP', monthly_amount_paise: 25000 }],
    })
    expect(migrated.contributions[0]).toMatchObject({
      id: 'legacy-contribution', amount_paise: 10000,
      allocations: [{ fundId: 'legacy-equity', amount_paise: 10000 }],
    })
    expect(await ledger.list()).toMatchObject([{
      type: 'investment', amount_paise: 10000, category: 'SIP',
      equity_contribution_id: 'legacy-contribution',
    }])
  })
})
