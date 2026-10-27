import type { Transaction } from '../types/transaction'
import type { EquityPortfolio } from '../types/equitySip'
import type { Loan } from '../types/loan'
import type { CardPayment } from '../types/card'
import type { HomeLoanScheduleRow } from './homeLoan'
import type { ChitScheduleRow } from './chits'
import type { InsuranceRenewal } from './insurance'
import type { InsuranceReminder } from './insurance'
import type { MonthlyOutlookRow } from './equitySip'
import { calculateMonthlyOutlook, plannedSIPForMonth } from './equitySip'
import { cardMonthOffset } from './cards'
import { isValidDate, todayLocal } from './ledger'
import { commitmentStatus } from './loans'
import { cardMonthlyAverage } from './cards'

export interface OutlookData {
  transactions: Transaction[]
  portfolio: EquityPortfolio | null
  loans: Loan[]
  cards: CardPayment[]
  home: HomeLoanScheduleRow[]
  personal: HomeLoanScheduleRow[]
  chits: ChitScheduleRow[]
  insurance: InsuranceRenewal[]
  insuranceReminders: InsuranceReminder[]
}

export interface SelectedMonthOutlook extends MonthlyOutlookRow {
  sip: bigint
  inflow: bigint
  netOutflow: bigint
  unpaid: Record<'homeLoan' | 'personalLoan' | 'insurance' | 'creditCards' | 'chits' | 'sip' | 'p2p', bigint>
}

function occurrenceDate(anchorDate: string, month: string): string {
  const [year, monthNumber] = month.split('-').map(Number)
  const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()
  const day = Math.min(Number(anchorDate.slice(8)), lastDay)
  return `${month}-${String(day).padStart(2, '0')}`
}

function recurringIncomeForMonth(transactions: Transaction[], month: string, currentMonth: string): bigint {
  if (month < currentMonth) return 0n
  return transactions.filter((transaction) => transaction.type === 'income'
    && transaction.recurrence_end_date
    && transaction.transaction_date.slice(0, 7) <= month
    && occurrenceDate(transaction.transaction_date, month) <= transaction.recurrence_end_date)
    .reduce((total, transaction) => total + BigInt(transaction.amount_paise), 0n)
}

export function monthlyOutlookTrends(data: OutlookData, month: string, today = todayLocal()): SelectedMonthOutlook[] {
  if (!isValidDate(`${month}-01`)) throw new Error('Choose a valid outlook month.')
  const [year, number] = month.split('-').map(Number)
  const start = Math.max(1000 * 12, Math.min(9999 * 12, year * 12 + number - 1 - 6))
  return Array.from({ length: 12 }, (_, offset) => {
    const index = start + offset
    const value = `${Math.floor(index / 12)}-${String(index % 12 + 1).padStart(2, '0')}`
    return selectedMonthOutlook(data, value, today)
  })
}

export function defaultOutlookMonth(data: OutlookData, today = todayLocal()): string {
  if (!isValidDate(today)) throw new Error('Choose a valid outlook calculation date.')
  const month = today.slice(0, 7)
  const knownUnpaid = [...data.home, ...data.personal].some((row) => row.date.startsWith(month) && row.date > today)
    || data.insurance.some((row) => row.date.startsWith(month))
    || data.loans.filter((loan) => loan.direction === 'borrowed')
      .some((loan) => commitmentStatus(loan, today).some((row) => row.date.startsWith(month) && row.remaining > 0n))
  const actualSip = data.transactions.filter((row) => row.type === 'investment' && row.equity_contribution_id
    && row.transaction_date.startsWith(month)).reduce((sum, row) => sum + BigInt(row.amount_paise), 0n)
  const actualCards = data.transactions.filter((row) => row.type === 'expense' && row.card_payment_id
    && row.transaction_date.startsWith(month)).reduce((sum, row) => sum + BigInt(row.amount_paise), 0n)
  const plannedSip = plannedSIPForMonth(data.portfolio, month)
  const undatedUnpaid = actualSip < plannedSip || actualCards < cardMonthlyAverage(data.cards, month).average
  return knownUnpaid || (Number(today.slice(8)) <= 7 && undatedUnpaid) ? month : cardMonthOffset(month, 1)
}

export function selectedMonthOutlook(data: OutlookData, month: string, today = todayLocal()): SelectedMonthOutlook {
  if (!isValidDate(`${month}-01`) || !isValidDate(today)) throw new Error('Choose a valid outlook month.')
  const current = today.slice(0, 7)
  const sum = (predicate: (row: Transaction) => boolean) => data.transactions
    .filter((row) => row.transaction_date.startsWith(month) && predicate(row))
    .reduce((total, row) => total + BigInt(row.amount_paise), 0n)
  const actual = {
    homeLoan: sum((row) => row.type === 'expense' && row.home_loan_id === 'primary'),
    personalLoan: sum((row) => row.type === 'expense' && row.home_loan_id === 'personal'),
    insurance: sum((row) => row.type === 'expense' && !!row.insurance_policy_id),
    creditCards: sum((row) => row.type === 'expense' && !!row.card_payment_id),
    regularExpenses: sum((row) => row.type === 'expense' && !row.home_loan_id && !row.insurance_policy_id && !row.card_payment_id),
    chits: sum((row) => row.type === 'investment' && !!row.chit_id),
    sip: sum((row) => row.type === 'investment' && !!row.equity_contribution_id),
    p2p: data.loans.filter((loan) => loan.direction === 'borrowed')
      .flatMap((loan) => loan.payments).filter((payment) => payment.date.startsWith(month) && payment.date <= today)
      .reduce((total, payment) => total + BigInt(payment.amount_paise), 0n),
  }
  let values = { ...actual }
  if (month >= current) {
    const forecast = calculateMonthlyOutlook(
      data.transactions, data.portfolio, 1, 6, cardMonthOffset(month, -1),
      data.home, data.chits, data.insurance, data.cards, data.personal, data.loans,
    ).rows[0]
    const baseline = calculateMonthlyOutlook(data.transactions, null, 1, 6, current, [], [], [], data.cards).rows[0]
    const max = (a: bigint, b: bigint) => a > b ? a : b
    const remainingLoan = (rows: HomeLoanScheduleRow[]) => rows
      .filter((row) => row.date.startsWith(month) && row.date > today)
      .reduce((total, row) => total + BigInt(row.amount_paise), 0n)
    values = month > current ? {
      ...forecast, regularExpenses: baseline.regularExpenses, creditCards: baseline.creditCards,
      sip: forecast.investments - forecast.chits - forecast.p2p,
    } : {
      homeLoan: actual.homeLoan + remainingLoan(data.home),
      personalLoan: actual.personalLoan + remainingLoan(data.personal),
      insurance: actual.insurance + forecast.insurance,
      regularExpenses: max(actual.regularExpenses, baseline.regularExpenses),
      creditCards: max(actual.creditCards, baseline.creditCards),
      chits: max(actual.chits, forecast.chits),
      sip: max(actual.sip, plannedSIPForMonth(data.portfolio, month)),
      p2p: actual.p2p + forecast.p2p,
    }
  }
  const expenses = values.homeLoan + values.personalLoan + values.insurance + values.regularExpenses + values.creditCards
  const investments = values.sip + values.chits + values.p2p
  const inflow = recurringIncomeForMonth(data.transactions, month, current)
  const totalOutflow = expenses + investments
  const remaining = (key: keyof SelectedMonthOutlook['unpaid']) =>
    month >= current && values[key] > actual[key] ? values[key] - actual[key] : 0n
  const unpaid = {
    homeLoan: remaining('homeLoan'), personalLoan: remaining('personalLoan'),
    insurance: remaining('insurance'), creditCards: remaining('creditCards'),
    chits: remaining('chits'), sip: remaining('sip'), p2p: remaining('p2p'),
  }
  return { month, ...values, unpaid, expenses, investments, inflow, totalOutflow, netOutflow: totalOutflow - inflow }
}
