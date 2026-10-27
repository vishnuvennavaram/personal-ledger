import { describe, expect, it } from 'vitest'
import { defaultOutlookMonth, monthlyOutlookTrends, selectedMonthOutlook } from './monthlyOutlook'
import type { OutlookData } from './monthlyOutlook'
import { exampleTransaction } from '../test/fixtures'
import { exampleLoan } from '../test/loanFixtures'

function data(): OutlookData {
  return {
    transactions: [
      exampleTransaction({ type: 'expense', transaction_date: '2026-09-01', amount_paise: 60000 }),
      { ...exampleTransaction({ id: 'insurance', type: 'expense', transaction_date: '2026-10-10', amount_paise: 100000 }), insurance_policy_id: 'policy' },
      { ...exampleTransaction({ id: 'sip', type: 'investment', transaction_date: '2026-10-10', amount_paise: 20000 }), equity_contribution_id: 'sip' },
    ],
    portfolio: { id: 'primary', created_at: '', updated_at: '', current_value_paise: null, valuation_date: null,
      schedule_end_month: null, funds: [{ id: 'fund', name: 'Fund', monthly_amount_paise: 50000 }] },
    loans: [exampleLoan({ direction: 'borrowed', annual_rate_bps: 0, payments: [
      { id: 'paid', date: '2026-10-10', amount_paise: 10000 },
    ], commitments: [{ id: 'due', date: '2026-10-28', amount_paise: 40000 }] })],
    cards: [], home: [], personal: [], chits: [],
    insurance: [{ date: '2026-10-28', amount_paise: 200000 }],
    insuranceReminders: [],
  }
}

describe('selected month outlook', () => {
  it('builds 12 chronological trend months around the selection using identical outlook totals', () => {
    const loaded = data()
    const rows = monthlyOutlookTrends(loaded, '2026-10', '2026-10-25')
    expect(rows.map((row) => row.month)).toEqual([
      '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09',
      '2026-10', '2026-11', '2026-12', '2027-01', '2027-02', '2027-03',
    ])
    for (const row of rows) {
      expect(row).toEqual(selectedMonthOutlook(loaded, row.month, '2026-10-25'))
      expect(row.totalOutflow).toBe(row.expenses + row.investments)
    }
    expect(rows[5].totalOutflow).toBe(60000n)
    expect(rows[6].totalOutflow).toBe(400000n)
    expect(rows[11].totalOutflow).toBe(60000n)
    expect(() => monthlyOutlookTrends(loaded, 'invalid')).toThrow('valid outlook month')
  })
  it('waits for dated premiums even after the seventh and advances when all known payments are cleared', () => {
    const loaded = data()
    expect(defaultOutlookMonth(loaded, '2026-10-25')).toBe('2026-10')
    loaded.insurance = []
    loaded.loans = []
    expect(defaultOutlookMonth(loaded, '2026-10-25')).toBe('2026-11')
    expect(defaultOutlookMonth(loaded, '2026-10-07')).toBe('2026-10')
    expect(defaultOutlookMonth(loaded, '2026-10-08')).toBe('2026-11')
    loaded.portfolio = null
    expect(defaultOutlookMonth(loaded, '2026-10-02')).toBe('2026-11')
  })

  it('keeps the normal Outlook month selection when an insurance renewal is within 60 days', () => {
    const loaded = data()
    loaded.insurance = [{ date: '2026-12-20', amount_paise: 200000 }]
    loaded.loans = []
    expect(defaultOutlookMonth(loaded, '2026-10-25')).toBe('2026-11')
    expect(defaultOutlookMonth(loaded, '2026-10-07')).toBe('2026-10')
    expect(defaultOutlookMonth(loaded, '2026-10-08')).toBe('2026-11')
  })

  it('shows only recorded outflows in past months and excludes income', () => {
    const row = selectedMonthOutlook(data(), '2026-09', '2026-10-25')
    expect(row).toMatchObject({ regularExpenses: 60000n, expenses: 60000n, investments: 0n, totalOutflow: 60000n })
    expect(Object.values(row.unpaid).every((amount) => amount === 0n)).toBe(true)
  })
  it('combines current actual payments and remaining expectations without counting partial payments twice', () => {
    const row = selectedMonthOutlook(data(), '2026-10', '2026-10-25')
    expect(row).toMatchObject({ insurance: 300000n, regularExpenses: 10000n, p2p: 40000n,
      investments: 90000n, expenses: 310000n, totalOutflow: 400000n })
    expect(row.unpaid).toEqual({
      insurance: 200000n, sip: 30000n, p2p: 30000n,
      homeLoan: 0n, personalLoan: 0n, creditCards: 0n, chits: 0n,
    })
  })
  it('projects recurring income monthly through its inclusive end date and offsets net outflow', () => {
    const loaded = data()
    loaded.transactions.push(exampleTransaction({
      id: 'rent', type: 'income', category: 'Rent', amount_paise: 2500000,
      transaction_date: '2026-10-31', recurrence_end_date: '2027-02-27',
    }))
    loaded.transactions.push(exampleTransaction({
      id: 'salary', type: 'income', category: 'Salary', amount_paise: 9000000, transaction_date: '2026-11-05',
    }))
    expect(selectedMonthOutlook(loaded, '2026-10', '2026-10-25').inflow).toBe(2500000n)
    const november = selectedMonthOutlook(loaded, '2026-11', '2026-10-25')
    expect(november.inflow).toBe(2500000n)
    expect(november.netOutflow).toBe(november.totalOutflow - 2500000n)
    expect(selectedMonthOutlook(loaded, '2027-02', '2026-10-25').inflow).toBe(0n)
  })
  it('does not count a skipped fund as pending this month but keeps future SIP plans', () => {
    const loaded = data()
    loaded.transactions = loaded.transactions.filter((transaction) => !transaction.equity_contribution_id)
    loaded.portfolio!.funds[0].skipped_months = ['2026-10']
    const current = selectedMonthOutlook(loaded, '2026-10', '2026-10-25')
    expect(current.sip).toBe(0n)
    expect(current.unpaid.sip).toBe(0n)
    const future = selectedMonthOutlook(loaded, '2026-11', '2026-10-25')
    expect(future.sip).toBe(50000n)
    expect(future.unpaid.sip).toBe(50000n)
  })
  it('uses the current historical baseline for future months rather than averaging unrecorded future months', () => {
    const row = selectedMonthOutlook(data(), '2027-03', '2026-10-25')
    expect(row).toMatchObject({ regularExpenses: 10000n, insurance: 0n, investments: 50000n, totalOutflow: 60000n })
    expect(row.unpaid.sip).toBe(50000n)
  })
  it('does not mark fully paid or overpaid plans as unpaid', () => {
    const loaded = data()
    loaded.insurance = []
    loaded.loans = []
    loaded.portfolio!.funds[0].monthly_amount_paise = 10000
    const row = selectedMonthOutlook(loaded, '2026-10', '2026-10-25')
    expect(row.sip).toBe(20000n)
    expect(Object.values(row.unpaid).every((amount) => amount === 0n)).toBe(true)
  })
})
