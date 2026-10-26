import type { EquityContribution, EquityContributionInput, EquityFund, EquityPortfolio, EquityPortfolioInput } from '../types/equitySip'
import type { Transaction } from '../types/transaction'
import { isValidDate, todayLocal } from './ledger'
import type { HomeLoanScheduleRow } from './homeLoan'
import type { ChitScheduleRow } from './chits'
import type { InsuranceRenewal } from './insurance'
import type { CardPayment } from '../types/card'
import { cardMonthlyAverage } from './cards'
import type { Loan } from '../types/loan'
import { commitmentStatus } from './loans'

export const MAX_SIP_AMOUNT_PAISE = 50_000_000

export function validateEquityContribution(input: EquityContributionInput): EquityContributionInput {
  if (!input.allocations.length) throw new Error('Enter an amount for at least one planned SIP fund.')
  const fundIds = new Set<string>()
  let total = 0n
  for (const allocation of input.allocations) {
    if (!allocation.fundId || fundIds.has(allocation.fundId)) throw new Error('Each contribution fund must be unique.')
    if (!Number.isSafeInteger(allocation.amount_paise) || allocation.amount_paise <= 0
      || allocation.amount_paise > MAX_SIP_AMOUNT_PAISE) {
      throw new Error('Each fund contribution must be positive and no more than ₹5,00,000.')
    }
    fundIds.add(allocation.fundId)
    total += BigInt(allocation.amount_paise)
  }
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Combined contribution exceeds the safe storage limit.')
  if (!isValidDate(input.date) || input.date > todayLocal()) {
    throw new Error('Enter a valid contribution date on or before today.')
  }
  return input
}

export function validateEquityPortfolio(input: EquityPortfolioInput): EquityPortfolioInput {
  if (input.current_value_paise !== null
    && (!Number.isSafeInteger(input.current_value_paise) || input.current_value_paise < 0)) {
    throw new Error('Current value must be zero or a positive safe integer in paise.')
  }
  if ((input.current_value_paise === null) !== (input.valuation_date === null)) {
    throw new Error('Enter both the current value and its valuation date, or leave both blank.')
  }
  if (input.valuation_date !== null && (!isValidDate(input.valuation_date) || input.valuation_date > todayLocal())) {
    throw new Error('Enter a valid valuation date on or before today.')
  }
  if (!validGrowthRate(input.annual_growth_percent ?? 0)) {
    throw new Error('Portfolio growth assumption must be between -100% and 100%.')
  }
  const fundIds = new Set<string>()
  const fundNames = new Set<string>()
  for (const fund of input.funds) {
    const name = fund.name.trim()
    if (!fund.id || !name || name.length > 80 || fundIds.has(fund.id) || fundNames.has(name.toLowerCase())) {
      throw new Error('Enter a unique name of 1 to 80 characters for each fund.')
    }
    if (fund.monthly_amount_paise !== null
      && (!Number.isSafeInteger(fund.monthly_amount_paise) || fund.monthly_amount_paise < 0
        || fund.monthly_amount_paise > MAX_SIP_AMOUNT_PAISE)) {
      throw new Error('Each planned SIP amount must be zero to ₹5,00,000, or left blank.')
    }
    if (!validGrowthRate(fund.annual_growth_percent ?? 0)) {
      throw new Error('Each fund growth assumption must be between -100% and 100%.')
    }
    if (fund.skipped_months !== undefined
      && (!Array.isArray(fund.skipped_months)
        || fund.skipped_months.some((month) => typeof month !== 'string' || !isValidDate(`${month}-01`))
        || new Set(fund.skipped_months).size !== fund.skipped_months.length)) {
      throw new Error('Each skipped SIP month must be a unique valid month.')
    }
    fundIds.add(fund.id)
    fundNames.add(name.toLowerCase())
  }
  if (input.schedule_end_month !== null
    && (!isValidDate(`${input.schedule_end_month}-01`) || !input.funds.some((fund) => fund.monthly_amount_paise !== null))) {
    throw new Error('Choose a valid schedule end month and set at least one planned SIP amount.')
  }
  return input
}

export function normalizeEquityPortfolio(portfolio: EquityPortfolio | null, contributions: EquityContribution[]): EquityPortfolio | null {
  if (!portfolio && !contributions.length) return null
  const legacyFund: EquityFund = {
    id: 'legacy-equity',
    name: 'Existing SIP',
    monthly_amount_paise: portfolio?.monthly_amount_paise ?? null,
  }
  const normalized: EquityPortfolio = {
    id: 'primary',
    current_value_paise: portfolio?.current_value_paise ?? null,
    valuation_date: portfolio?.valuation_date ?? null,
    annual_growth_percent: portfolio?.annual_growth_percent ?? 0,
    funds: (portfolio?.funds ?? (portfolio?.monthly_amount_paise || contributions.some((item) =>
      item.allocations?.some((allocation) => allocation.fundId === legacyFund.id))
      ? [legacyFund] : [])).map((fund) => ({ ...fund, annual_growth_percent: fund.annual_growth_percent ?? 0 })),
    schedule_end_month: portfolio?.schedule_end_month ?? null,
    created_at: portfolio?.created_at ?? new Date(0).toISOString(),
    updated_at: portfolio?.updated_at ?? new Date(0).toISOString(),
  }
  return normalized
}

export function normalizeEquityContributions(contributions: EquityContribution[]): EquityContribution[] {
  return contributions.map((contribution) => ({
    ...contribution,
    allocations: contribution.archived
      ? []
      : contribution.allocations?.length
        ? contribution.allocations
        : [{ fundId: 'legacy-equity', amount_paise: contribution.amount_paise }],
    amount_paise: contribution.amount_paise,
  }))
}

function validGrowthRate(value: number): boolean {
  return Number.isFinite(value) && value >= -100 && value <= 100
}

export function recentContributionDetailCutoff(): string {
  const [year, month, day] = todayLocal().split('-').map(Number)
  const priorYear = year - 1
  const lastDay = new Date(Date.UTC(priorYear, month, 0)).getUTCDate()
  return `${priorYear}-${String(month).padStart(2, '0')}-${String(Math.min(day, lastDay)).padStart(2, '0')}`
}

export function calculateCurrentPortfolioValue(
  portfolio: EquityPortfolio | EquityPortfolioInput | null,
  contributions: EquityContribution[],
): bigint | null {
  if (portfolio?.current_value_paise == null || !portfolio.valuation_date) return null
  return contributions.reduce((value, contribution) =>
    contribution.date > portfolio.valuation_date!
      ? value + BigInt(contribution.amount_paise)
      : value,
  BigInt(portfolio.current_value_paise))
}

export function calculatePortfolioExpectedReturn(
  portfolio: EquityPortfolio | EquityPortfolioInput | null,
  contributions: EquityContribution[],
): number | null {
  if (portfolio?.current_value_paise == null || !portfolio.valuation_date) return null
  const growthByFund = new Map(portfolio.funds.map((fund) => [fund.id, fund.annual_growth_percent ?? 0]))
  let totalValue = BigInt(portfolio.current_value_paise)
  let weightedReturn = Number(totalValue) * (portfolio.annual_growth_percent ?? 0)
  for (const contribution of contributions) {
    if (contribution.date <= portfolio.valuation_date || contribution.amount_paise <= 0) continue
    const allocations = contribution.allocations.length
      ? contribution.allocations
      : [{ fundId: '', amount_paise: contribution.amount_paise }]
    for (const allocation of allocations) {
      const amount = BigInt(allocation.amount_paise)
      totalValue += amount
      weightedReturn += Number(amount) * (growthByFund.get(allocation.fundId) ?? portfolio.annual_growth_percent ?? 0)
    }
  }
  return totalValue > 0n ? weightedReturn / Number(totalValue) : null
}

export function calculateLongestSIPStreak(contributions: EquityContribution[]): number {
  const months = [...new Set(contributions.map((item) => item.date.slice(0, 7)))]
    .sort()
    .map((month) => {
      const [year, monthNumber] = month.split('-').map(Number)
      return year * 12 + monthNumber
    })
  let longest = 0
  let current = 0
  let previous = -2
  for (const month of months) {
    current = month === previous + 1 ? current + 1 : 1
    longest = Math.max(longest, current)
    previous = month
  }
  return longest
}

export function contributionTotal(allocations: EquityContribution['allocations']): number {
  return allocations.reduce((total, allocation) => total + allocation.amount_paise, 0)
}

export function contributionDefaults(
  funds: EquityFund[],
  contributions: EquityContribution[],
): Map<string, number> {
  const defaults = new Map<string, number>()
  for (const fund of funds.filter((item) => item.monthly_amount_paise !== null)) {
    const lastAmount = contributions
      .flatMap((contribution) => contribution.allocations.map((allocation) => ({
        ...allocation, date: contribution.date, created_at: contribution.created_at,
      })))
      .filter((allocation) => allocation.fundId === fund.id)
      .sort((a, b) => b.date.localeCompare(a.date) || b.created_at.localeCompare(a.created_at))[0]?.amount_paise
    defaults.set(fund.id, lastAmount ?? fund.monthly_amount_paise!)
  }
  return defaults
}

function addMonths(month: string, offset: number): string {
  const [year, monthNumber] = month.split('-').map(Number)
  const index = year * 12 + monthNumber - 1 + offset
  return `${Math.floor(index / 12)}-${String(index % 12 + 1).padStart(2, '0')}`
}

export interface EquityProjection {
  scheduledMonths: number
  projectedContributions: bigint
  projectedValue: bigint
}

export interface PortfolioEstimatePoint {
  month: string
  value: bigint
}

export function calculatePortfolioEstimate(
  portfolio: EquityPortfolio | EquityPortfolioInput | null,
  contributions: EquityContribution[],
  horizonMonths = 60,
  asOfMonth = todayLocal().slice(0, 7),
): PortfolioEstimatePoint[] {
  if (!Number.isInteger(horizonMonths) || horizonMonths < 1 || horizonMonths > 120) {
    throw new Error('Projection duration must be between 1 and 120 months.')
  }
  if (!isValidDate(`${asOfMonth}-01`)) throw new Error('Choose a valid projection start month.')
  const startingValue = calculateCurrentPortfolioValue(portfolio, contributions) ?? 0n
  const points: PortfolioEstimatePoint[] = [{ month: asOfMonth, value: startingValue }]
  let existingValue = startingValue
  const fundValues = new Map((portfolio?.funds ?? []).map((fund) => [fund.id, 0n]))
  const existingMonthlyFactor = Math.pow(1 + (portfolio?.annual_growth_percent ?? 0) / 100, 1 / 12)
  for (let offset = 1; offset <= horizonMonths; offset += 1) {
    const month = addMonths(asOfMonth, offset)
    existingValue = growByFactor(existingValue, existingMonthlyFactor)
    if (portfolio?.funds && (!portfolio.schedule_end_month || month <= portfolio.schedule_end_month)) {
      for (const fund of portfolio.funds) {
        const currentFundValue = fundValues.get(fund.id) ?? 0n
        const monthlyFactor = Math.pow(1 + (fund.annual_growth_percent ?? 0) / 100, 1 / 12)
        const grownValue = growByFactor(currentFundValue, monthlyFactor)
        fundValues.set(fund.id, grownValue + (fund.skipped_months?.includes(month)
          ? 0n : BigInt(fund.monthly_amount_paise ?? 0)))
      }
    } else {
      for (const [fundId, currentFundValue] of fundValues) {
        const fund = portfolio?.funds.find((item) => item.id === fundId)
        const monthlyFactor = Math.pow(1 + (fund?.annual_growth_percent ?? 0) / 100, 1 / 12)
        fundValues.set(fundId, growByFactor(currentFundValue, monthlyFactor))
      }
    }
    const futureFundValue = [...fundValues.values()].reduce((total, value) => total + value, 0n)
    points.push({ month, value: existingValue + futureFundValue })
  }
  return points
}

function growByFactor(value: bigint, factor: number): bigint {
  const precision = 1_000_000_000n
  return (value * BigInt(Math.round(factor * Number(precision))) + precision / 2n) / precision
}

export interface MonthlyOutlookRow {
  month: string
  expenses: bigint
  homeLoan: bigint
  insurance: bigint
  personalLoan: bigint
  creditCards: bigint
  regularExpenses: bigint
  p2p: bigint
  chits: bigint
  investments: bigint
  totalOutflow: bigint
}

export interface MonthlyOutlook {
  averageMonthlyExpenses: bigint
  rows: MonthlyOutlookRow[]
  projectedExpenses: bigint
  projectedInvestments: bigint
  projectedOutflow: bigint
}

export function calculateMonthlyOutlook(
  transactions: Transaction[],
  portfolio: EquityPortfolioInput | EquityPortfolio | null,
  horizonMonths: number,
  averageWindow = 6,
  asOfMonth = todayLocal().slice(0, 7),
  homeLoanSchedule: HomeLoanScheduleRow[] = [],
  chitSchedule: ChitScheduleRow[] = [],
  insuranceSchedule: InsuranceRenewal[] = [],
  cardPayments: CardPayment[] = [],
  personalLoanSchedule: HomeLoanScheduleRow[] = [],
  p2pLoans: Loan[] = [],
): MonthlyOutlook {
  if (![3, 6, 12].includes(averageWindow)) throw new Error('Expense average window must be 3, 6, or 12 months.')
  const expenseStart = addMonths(asOfMonth, -averageWindow)
  let expenseTotal = 0n
  for (const transaction of transactions) {
    const month = transaction.transaction_date.slice(0, 7)
    if (transaction.type === 'expense' && !transaction.home_loan_id && !transaction.insurance_policy_id && !transaction.card_payment_id
      && month >= expenseStart && month < asOfMonth) {
      expenseTotal += BigInt(transaction.amount_paise)
    }
  }
  const regularExpenses = (expenseTotal + BigInt(averageWindow) / 2n) / BigInt(averageWindow)
  const creditCards = cardMonthlyAverage(cardPayments, asOfMonth).average
  const averageMonthlyExpenses = regularExpenses + creditCards
  const p2pCommitments = p2pLoans.filter((loan) => loan.direction === 'borrowed')
    .flatMap((loan) => commitmentStatus(loan, todayLocal()))
  const equityProjection = calculateEquityProjection(portfolio, horizonMonths, asOfMonth)
  const rows = Array.from({ length: horizonMonths }, (_, index) => {
    const month = addMonths(asOfMonth, index + 1)
    const sipInvestments = plannedSIPForMonth(portfolio, month)
    const homeLoan = homeLoanSchedule.filter((entry) => entry.date.startsWith(`${month}-`))
      .reduce((sum, entry) => sum + BigInt(entry.amount_paise), 0n)
    const chits = chitSchedule.filter((entry) => entry.month === month)
      .reduce((sum, entry) => sum + BigInt(entry.amount_paise), 0n)
    const p2p = p2pCommitments.filter((entry) => entry.date.startsWith(`${month}-`))
      .reduce((sum, entry) => sum + entry.remaining, 0n)
    const investments = sipInvestments + chits + p2p
    const personalLoan = personalLoanSchedule.filter((entry) => entry.date.startsWith(`${month}-`))
      .reduce((sum, entry) => sum + BigInt(entry.amount_paise), 0n)
    const insurance = insuranceSchedule.filter((entry) => entry.date.startsWith(`${month}-`))
      .reduce((sum, entry) => sum + BigInt(entry.amount_paise), 0n)
    return {
      month,
      expenses: averageMonthlyExpenses + homeLoan + personalLoan + insurance,
      homeLoan,
      insurance,
      personalLoan,
      creditCards,
      regularExpenses,
      p2p,
      chits,
      investments,
      totalOutflow: averageMonthlyExpenses + homeLoan + personalLoan + insurance + investments,
    }
  })
  const projectedExpenses = rows.reduce((sum, row) => sum + row.expenses, 0n)
  const projectedInvestments = equityProjection.projectedContributions + rows.reduce((sum, row) => sum + row.chits + row.p2p, 0n)
  return {
    averageMonthlyExpenses,
    rows,
    projectedExpenses,
    projectedInvestments,
    projectedOutflow: projectedExpenses + projectedInvestments,
  }
}

export function plannedSIPForMonth(portfolio: EquityPortfolioInput | EquityPortfolio | null, month: string): bigint {
  if (!portfolio || (portfolio.schedule_end_month && month > portfolio.schedule_end_month)) return 0n
  return portfolio.funds.reduce((total, fund) =>
    total + (fund.skipped_months?.includes(month) ? 0n : BigInt(fund.monthly_amount_paise ?? 0)), 0n)
}

export function calculateEquityProjection(
  portfolio: EquityPortfolioInput | EquityPortfolio | null,
  horizonMonths: number,
  asOfMonth = todayLocal().slice(0, 7),
): EquityProjection {
  if (!Number.isInteger(horizonMonths) || horizonMonths < 1 || horizonMonths > 120) {
    throw new Error('Projection duration must be between 1 and 120 months.')
  }
  if (!isValidDate(`${asOfMonth}-01`)) throw new Error('Choose a valid projection start month.')

  let scheduledMonths = 0
  let projectedContributions = 0n
  for (let offset = 1; offset <= horizonMonths; offset += 1) {
    const month = addMonths(asOfMonth, offset)
    const amount = portfolio?.funds.length
      ? plannedSIPForMonth(portfolio, month)
      : portfolio && (!portfolio.schedule_end_month || month <= portfolio.schedule_end_month)
        ? BigInt('monthly_amount_paise' in portfolio ? portfolio.monthly_amount_paise ?? 0 : 0)
        : 0n
    if (amount > 0n) scheduledMonths += 1
    projectedContributions += amount
  }
  return {
    scheduledMonths,
    projectedContributions,
    projectedValue: BigInt(portfolio?.current_value_paise ?? 0) + projectedContributions,
  }
}
