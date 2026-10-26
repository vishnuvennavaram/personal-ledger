import { describe, expect, it } from 'vitest'
import type { Transaction } from '../types/transaction'
import {
  calculateEquityProjection,
  calculateCurrentPortfolioValue,
  calculateLongestSIPStreak,
  calculatePortfolioExpectedReturn,
  calculatePortfolioEstimate,
  calculateMonthlyOutlook,
  contributionDefaults,
  validateEquityContribution,
  validateEquityPortfolio,
} from './equitySip'

describe('Equity SIP calculations', () => {
  it('validates contribution dates and caps positive amounts at five lakh rupees', () => {
    expect(validateEquityContribution({
      allocations: [{ fundId: 'fund-a', amount_paise: 12550 }], date: '2026-10-01',
    })).toEqual({ allocations: [{ fundId: 'fund-a', amount_paise: 12550 }], date: '2026-10-01' })
    expect(() => validateEquityContribution({
      allocations: [{ fundId: 'fund-a', amount_paise: 0 }], date: '2026-10-01',
    })).toThrow('positive')
    expect(() => validateEquityContribution({
      allocations: [{ fundId: 'fund-a', amount_paise: 50000001 }], date: '2026-10-01',
    })).toThrow('₹5,00,000')
    expect(() => validateEquityContribution({
      allocations: [{ fundId: 'fund-a', amount_paise: 100 }], date: '9999-12-31',
    })).toThrow('on or before today')
  })

  it('requires matching valuation values and dates, and unique named funds', () => {
    expect(() => validateEquityPortfolio({
      current_value_paise: 10000, valuation_date: null, funds: [], schedule_end_month: null,
    })).toThrow('both the current value and its valuation date')
    expect(() => validateEquityPortfolio({
      current_value_paise: null, valuation_date: null,
      funds: [{ id: 'a', name: 'Index', monthly_amount_paise: 1000 }, { id: 'b', name: 'index', monthly_amount_paise: null }],
      schedule_end_month: null,
    })).toThrow('unique name')
    expect(validateEquityPortfolio({
      current_value_paise: 0, valuation_date: '2026-10-01',
      funds: [{ id: 'a', name: 'Index', monthly_amount_paise: 10000 }],
      schedule_end_month: '2027-01',
    })).toEqual({
      current_value_paise: 0, valuation_date: '2026-10-01',
      funds: [{ id: 'a', name: 'Index', monthly_amount_paise: 10000 }],
      schedule_end_month: '2027-01',
    })
  })

  it('allows a zero monthly SIP plan but caps each fund at five lakh rupees', () => {
    expect(validateEquityPortfolio({
      current_value_paise: null, valuation_date: null,
      funds: [{ id: 'a', name: 'Index', monthly_amount_paise: 0 }],
      schedule_end_month: null,
    }).funds[0].monthly_amount_paise).toBe(0)
    expect(() => validateEquityPortfolio({
      current_value_paise: null, valuation_date: null,
      funds: [{ id: 'a', name: 'Index', monthly_amount_paise: 50000001 }],
      schedule_end_month: null,
    })).toThrow('₹5,00,000')
  })

  it('projects the current portfolio value plus scheduled contributions without growth', () => {
    expect(calculateEquityProjection({
      current_value_paise: 1000000, valuation_date: '2026-10-01',
      funds: [{ id: 'a', name: 'Index', monthly_amount_paise: 50000 }],
      schedule_end_month: '2027-01',
    }, 4, '2026-10')).toEqual({
      scheduledMonths: 3,
      projectedContributions: 150000n,
      projectedValue: 1150000n,
    })
    expect(calculateEquityProjection(null, 1, '2026-10').projectedValue).toBe(0n)
    expect(() => calculateEquityProjection(null, 121, '2026-10')).toThrow('between 1 and 120')
  })

  it('adds post-valuation SIPs to the current value but excludes same-day and future SIPs', () => {
    expect(calculateCurrentPortfolioValue({
      current_value_paise: 100000, valuation_date: '2026-10-10',
      funds: [], schedule_end_month: null,
    }, [
      { id: 'same-day', date: '2026-10-10', amount_paise: 5000, allocations: [], created_at: '', updated_at: '' },
      { id: 'later', date: '2026-10-11', amount_paise: 25000, allocations: [], created_at: '', updated_at: '' },
    ])).toBe(125000n)
    expect(calculateCurrentPortfolioValue(null, [])).toBeNull()
  })

  it('weights expected return using the latest valuation and only later SIPs', () => {
    const portfolio = {
      current_value_paise: 23000000,
      valuation_date: '2026-09-01',
      annual_growth_percent: 8,
      funds: [{ id: 'fund-a', name: 'Fund A', monthly_amount_paise: 7000000, annual_growth_percent: 12 }],
      schedule_end_month: null,
    }
    const contributions = [
      { id: 'before', date: '2026-08-01', amount_paise: 5000000, allocations: [{ fundId: 'fund-a', amount_paise: 5000000 }], created_at: '', updated_at: '' },
      { id: 'after', date: '2026-09-15', amount_paise: 7000000, allocations: [{ fundId: 'fund-a', amount_paise: 7000000 }], created_at: '', updated_at: '' },
    ]
    expect(calculateCurrentPortfolioValue(portfolio, contributions)).toBe(30000000n)
    expect(calculatePortfolioExpectedReturn(portfolio, contributions)).toBeCloseTo(8.9333, 3)
    expect(calculatePortfolioExpectedReturn(null, contributions)).toBeNull()
  })

  it('counts the longest uninterrupted monthly SIP streak across all retained records', () => {
    const entries = ['2024-11-01', '2024-12-01', '2025-01-01', '2025-03-01', '2025-03-20']
      .map((date, index) => ({
        id: String(index), date, amount_paise: 100, allocations: [],
        created_at: '', updated_at: '',
      }))
    expect(calculateLongestSIPStreak(entries)).toBe(3)
    expect(calculateLongestSIPStreak([])).toBe(0)
  })

  it('compounds scheduled SIP contributions using their separate annual rates', () => {
    const points = calculatePortfolioEstimate({
      current_value_paise: 100000, valuation_date: '2026-10-01',
      annual_growth_percent: 0,
      funds: [
        { id: 'a', name: 'A', monthly_amount_paise: 10000, annual_growth_percent: 12 },
        { id: 'b', name: 'B', monthly_amount_paise: 10000, annual_growth_percent: 0 },
      ],
      schedule_end_month: '2026-12',
    }, [], 2, '2026-10')
    expect(points[0]).toEqual({ month: '2026-10', value: 100000n })
    expect(points[1]).toEqual({ month: '2026-11', value: 120000n })
    expect(points[2]).toEqual({ month: '2026-12', value: 140095n })
  })

  it('projects expenses from six completed months, including card expenses and zero months', () => {
    const transactions: Transaction[] = [
      { id: 'old', type: 'expense', amount_paise: 90000, description: 'Old', category: 'Other', transaction_date: '2026-03-15', created_at: '', updated_at: '' },
      { id: 'card', type: 'expense', amount_paise: 12000, description: 'Card payment', category: 'Credit Card', transaction_date: '2026-04-15', created_at: '', updated_at: '' },
      { id: 'food', type: 'expense', amount_paise: 6000, description: 'Groceries', category: 'Food', transaction_date: '2026-06-15', created_at: '', updated_at: '' },
      { id: 'income', type: 'income', amount_paise: 999999, description: 'Income', category: 'Salary', transaction_date: '2026-09-15', created_at: '', updated_at: '' },
      { id: 'current', type: 'expense', amount_paise: 50000, description: 'Current month', category: 'Other', transaction_date: '2026-10-01', created_at: '', updated_at: '' },
    ]
    const result = calculateMonthlyOutlook(transactions, {
      current_value_paise: 100000, valuation_date: '2026-10-01',
      funds: [{ id: 'a', name: 'Index', monthly_amount_paise: 2000 }],
      schedule_end_month: '2026-12',
    }, 3, 6, '2026-10')
    expect(result.averageMonthlyExpenses).toBe(3000n)
    expect(result.rows).toEqual([
      { month: '2026-11', expenses: 3000n, homeLoan: 0n, insurance: 0n, personalLoan: 0n, creditCards: 0n, regularExpenses: 3000n, p2p: 0n, chits: 0n, investments: 2000n, totalOutflow: 5000n },
      { month: '2026-12', expenses: 3000n, homeLoan: 0n, insurance: 0n, personalLoan: 0n, creditCards: 0n, regularExpenses: 3000n, p2p: 0n, chits: 0n, investments: 2000n, totalOutflow: 5000n },
      { month: '2027-01', expenses: 3000n, homeLoan: 0n, insurance: 0n, personalLoan: 0n, creditCards: 0n, regularExpenses: 3000n, p2p: 0n, chits: 0n, investments: 0n, totalOutflow: 3000n },
    ])
    expect(result.projectedExpenses).toBe(9000n)
    expect(result.projectedInvestments).toBe(4000n)
    expect(result.projectedOutflow).toBe(13000n)
  })

  it('adds the Credit Cards average including the current month without double counting linked expenses', () => {
    const payment = { id: 'card1', cardId: 'card', month: '2026-09', date: '2026-09-01', amount_paise: 600000, updated_at: '' }
    const transactions: Transaction[] = [
      { id: 'regular', type: 'expense', amount_paise: 60000, description: 'Groceries', category: 'Food', transaction_date: '2026-09-01', created_at: '', updated_at: '' },
      { id: 'card1', type: 'expense', card_payment_id: 'card1', amount_paise: 600000, description: 'Card', category: 'Credit Card', transaction_date: '2026-09-01', created_at: '', updated_at: '' },
    ]
    const result = calculateMonthlyOutlook(transactions, null, 2, 6, '2026-10', [], [], [], [
      payment,
      { ...payment, id: 'card2', month: '2026-10', date: '2026-10-01', amount_paise: 1000000 },
      { ...payment, id: 'old', month: '2025-10', date: '2025-10-01', amount_paise: 9999999 },
      { ...payment, id: 'future', month: '2026-11', date: '2026-11-01', amount_paise: 9999999 },
    ])
    expect(result.averageMonthlyExpenses).toBe(810000n)
    expect(result.rows[0]).toMatchObject({ month: '2026-11', expenses: 810000n, investments: 0n })
    expect(result.rows[1].expenses).toBe(810000n)
    expect(result.projectedExpenses).toBe(1620000n)
  })

  it('rounds an averaged expense estimate to the nearest paise', () => {
    const transactions: Transaction[] = [
      { id: 'one', type: 'expense', amount_paise: 3, description: 'Expense', category: 'Other', transaction_date: '2026-09-01', created_at: '', updated_at: '' },
    ]
    expect(calculateMonthlyOutlook(transactions, null, 1, 6, '2026-10').averageMonthlyExpenses).toBe(1n)
  })

  it('prefills active funds from their last contribution and planned amount if no history exists', () => {
    const funds = [
      { id: 'a', name: 'Index', monthly_amount_paise: 10000 },
      { id: 'b', name: 'Small cap', monthly_amount_paise: 5000 },
      { id: 'c', name: 'One-off fund', monthly_amount_paise: null },
    ]
    const defaults = contributionDefaults(funds, [{
      id: 'entry', date: '2026-09-01', amount_paise: 12000,
      allocations: [{ fundId: 'a', amount_paise: 12000 }],
      created_at: '2026-09-01T00:00:00Z', updated_at: '2026-09-01T00:00:00Z',
    }])
    expect(defaults).toEqual(new Map([['a', 12000], ['b', 5000]]))
  })
})
