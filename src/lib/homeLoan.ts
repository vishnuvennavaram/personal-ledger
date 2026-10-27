import type { HomeLoanInput } from '../types/homeLoan'
import { isValidDate, todayLocal } from './ledger'
import { loanAnniversary } from './loans'

export interface HomeLoanScheduleRow {
  id: string
  kind: 'emi' | 'part'
  date: string
  amount_paise: number
  principal_paise: number
  interest_paise: number
  balance_paise: number
  annual_rate_bps: number
}

function positiveAmount(value: number) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error('Home-loan amounts must be positive safe integers in paise.')
  }
}

function validRate(value: number) {
  if (!Number.isInteger(value) || value < 0 || value > 10000) {
    throw new Error('Home-loan annual interest rate must be between 0 and 100%, with at most two decimals.')
  }
}

export function validateHomeLoan(input: HomeLoanInput, today = todayLocal()): HomeLoanInput {
  if (!isValidDate(today)) throw new Error('Choose a valid home-loan calculation date.')
  const name = input.name.trim()
  if (!name || name.length > 100) throw new Error('Enter a lender / loan name of 1 to 100 characters.')
  positiveAmount(input.outstanding_paise)
  positiveAmount(input.emi_paise)
  validRate(input.annual_rate_bps)
  if (!isValidDate(input.balance_date) || input.balance_date > today) {
    throw new Error('Enter a balance date on or before today.')
  }
  if (!isValidDate(input.first_emi_date) || input.first_emi_date <= input.balance_date) {
    throw new Error('The first tracked EMI must be after the outstanding balance date.')
  }
  for (const entries of [input.part_payments, input.resets]) {
    const ids = new Set<string>()
    const dates = new Set<string>()
    for (const entry of entries) {
      if (!entry.id || ids.has(entry.id)) throw new Error('Home-loan changes must have unique IDs.')
      if (!isValidDate(entry.date) || entry.date <= input.balance_date) {
        throw new Error('Part payments and rate resets must be after the outstanding balance date.')
      }
      if (dates.has(entry.date)) throw new Error('Use only one part payment or one rate reset of each kind per date.')
      ids.add(entry.id)
      dates.add(entry.date)
    }
  }
  for (const payment of input.part_payments) {
    positiveAmount(payment.amount_paise)
    if (payment.date > today) throw new Error('An actual part payment cannot be future-dated.')
  }
  for (const reset of input.resets) {
    validRate(reset.annual_rate_bps)
    if (reset.emi_paise !== undefined) positiveAmount(reset.emi_paise)
  }
  return { ...input, name }
}

export function calculateHomeLoan(input: HomeLoanInput, today = todayLocal()) {
  const personalLoan = 'id' in input && input.id === 'personal'
  const loan = validateHomeLoan(input, today)
  const resets = [...loan.resets].sort((a, b) => a.date.localeCompare(b.date))
  const parts = [...loan.part_payments].sort((a, b) => a.date.localeCompare(b.date))
  const rows: HomeLoanScheduleRow[] = []
  let balance = BigInt(loan.outstanding_paise)
  let rate = loan.annual_rate_bps
  let emi = loan.emi_paise
  let resetIndex = 0
  let partIndex = 0

  function applyResets(date: string) {
    while (resetIndex < resets.length && resets[resetIndex].date <= date) {
      const reset = resets[resetIndex++]
      rate = reset.annual_rate_bps
      if (reset.emi_paise !== undefined) emi = reset.emi_paise
    }
  }

  for (let month = 0; balance > 0n && month < 1200; month++) {
    const date = loanAnniversary(loan.first_emi_date, month)
    if (!isValidDate(date)) throw new Error('The projected payoff exceeds the supported calendar range.')
    while (partIndex < parts.length && parts[partIndex].date <= date) {
      const payment = parts[partIndex++]
      applyResets(payment.date)
      const amount = BigInt(payment.amount_paise)
      if (amount > balance) throw new Error(`Part payment on ${payment.date} exceeds the outstanding principal.`)
      balance -= amount
      rows.push({
        id: `part:${payment.id}`, kind: 'part', date: payment.date,
        amount_paise: payment.amount_paise, principal_paise: payment.amount_paise,
        interest_paise: 0, balance_paise: Number(balance), annual_rate_bps: rate,
      })
    }
    if (balance === 0n) break
    applyResets(date)
    const preciseInterest = (balance * BigInt(rate) + 60000n) / 120000n
    let interest = personalLoan ? ((preciseInterest + 50n) / 100n) * 100n : preciseInterest
    const payment = BigInt(emi) < balance + interest ? BigInt(emi) : balance + interest
    if (payment <= interest) {
      throw new Error(`EMI on ${date} does not cover monthly interest. Increase the EMI or correct the rate.`)
    }
    let principal = payment - interest
    const roundingBalance = balance - principal
    if (personalLoan && payment === BigInt(emi) && balance <= payment
      && roundingBalance > 0n && roundingBalance <= 100n) {
      principal = balance
      interest = payment - principal
    }
    balance -= principal
    rows.push({
      id: `emi:${date}`, kind: 'emi', date, amount_paise: Number(payment),
      principal_paise: Number(principal), interest_paise: Number(interest),
      balance_paise: Number(balance), annual_rate_bps: rate,
    })
  }
  if (balance > 0n) throw new Error('This EMI does not repay the loan within 100 years. Increase the EMI.')
  if (partIndex < parts.length) throw new Error('A part payment is dated after this loan has already been repaid.')
  const past = rows.filter((row) => row.date <= today)
  const future = rows.filter((row) => row.date > today)
  const currentResets = resets.filter((reset) => reset.date <= today)
  return {
    rows,
    outstanding_paise: past.at(-1)?.balance_paise ?? loan.outstanding_paise,
    current_rate_bps: currentResets.at(-1)?.annual_rate_bps ?? loan.annual_rate_bps,
    current_emi_paise: currentResets.filter((reset) => reset.emi_paise !== undefined).at(-1)?.emi_paise ?? loan.emi_paise,
    payoff_date: rows.at(-1)!.date,
    remaining_emis: future.filter((row) => row.kind === 'emi').length,
    total_interest_paise: rows.reduce((sum, row) => sum + BigInt(row.interest_paise), 0n),
    future_interest_paise: future.reduce((sum, row) => sum + BigInt(row.interest_paise), 0n),
    paid_paise: past.reduce((sum, row) => sum + BigInt(row.amount_paise), 0n),
  }
}
