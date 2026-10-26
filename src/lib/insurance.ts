import type { InsuranceInput, InsurancePolicy } from '../types/insurance'
import { isValidDate, todayLocal } from './ledger'
import { loanAnniversary } from './loans'

export interface InsuranceRenewal {
  date: string
  amount_paise: number
}

export interface InsuranceReminder extends InsuranceRenewal {
  policy: InsurancePolicy
  daysUntilDue: number
}

export function insuranceReminders(policies: InsurancePolicy[], today = todayLocal()): InsuranceReminder[] {
  if (!isValidDate(today)) throw new Error('Choose a valid insurance reminder date.')
  const day = Date.parse(`${today}T00:00:00Z`)
  const end = new Date(Math.min(day + 60 * 86400000, Date.parse('9999-12-31T00:00:00Z'))).toISOString().slice(0, 10)
  return policies.flatMap((policy) => insuranceRenewals(policy, policy.first_due_date < end ? policy.first_due_date : end, end)
    .map((row) => ({ ...row, policy, daysUntilDue: (Date.parse(`${row.date}T00:00:00Z`) - day) / 86400000 })))
    .sort((a, b) => a.date.localeCompare(b.date) || a.policy.name.localeCompare(b.policy.name))
}

function positiveAmount(value: number) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error('Insurance amounts must be positive safe integers in paise.')
  }
}

export function insuranceDueDate(policy: Pick<InsuranceInput, 'first_due_date'>, year: number): string {
  return loanAnniversary(policy.first_due_date, (year - Number(policy.first_due_date.slice(0, 4))) * 12)
}

export function validateInsurance(input: InsuranceInput, today = todayLocal()): InsuranceInput {
  if (!isValidDate(today)) throw new Error('Choose a valid insurance calculation date.')
  const name = input.name.trim()
  const policyNumber = (input.policy_number ?? '').trim()
  const insurer = input.insurer.trim()
  if (!name || name.length > 100) throw new Error('Enter a policy name of 1 to 100 characters.')
  if (policyNumber.length > 100) throw new Error('Policy number must be at most 100 characters.')
  if (insurer.length > 100) throw new Error('Insurer must be at most 100 characters.')
  positiveAmount(input.annual_premium_paise)
  if (!isValidDate(input.first_due_date)) throw new Error('Choose a valid next renewal date: the annual premium payment deadline.')
  if (input.last_due_date !== null && (!isValidDate(input.last_due_date) || input.last_due_date < input.first_due_date)) {
    throw new Error('Final renewal date must be on or after the next renewal date.')
  }
  const ids = new Set<string>()
  const dues = new Set<string>()
  for (const payment of input.payments) {
    positiveAmount(payment.amount_paise)
    if (!payment.id || ids.has(payment.id)) throw new Error('Premium payments need unique IDs.')
    if (!isValidDate(payment.due_date) || payment.due_date < input.first_due_date
      || (input.last_due_date !== null && payment.due_date > input.last_due_date)
      || insuranceDueDate(input, Number(payment.due_date.slice(0, 4))) !== payment.due_date
      || dues.has(payment.due_date)) {
      throw new Error('Record one full payment per scheduled annual renewal. Check its due date.')
    }
    if (!isValidDate(payment.payment_date) || payment.payment_date > today) {
      throw new Error('Choose an actual premium payment date on or before today.')
    }
    ids.add(payment.id)
    dues.add(payment.due_date)
  }
  return { ...input, name, policy_number: policyNumber || undefined, insurer }
}

export function insuranceRenewals(input: InsuranceInput, from: string, to: string): InsuranceRenewal[] {
  const policy = validateInsurance(input)
  if (!isValidDate(from) || !isValidDate(to) || to < from) throw new Error('Choose a valid insurance renewal range.')
  const rows: InsuranceRenewal[] = []
  const paid = new Set(policy.payments.map((payment) => payment.due_date))
  const firstYear = Math.max(Number(from.slice(0, 4)), Number(policy.first_due_date.slice(0, 4)))
  const lastYear = Math.min(Number(to.slice(0, 4)), Number((policy.last_due_date ?? to).slice(0, 4)))
  for (let year = firstYear; year <= lastYear; year++) {
    const date = insuranceDueDate(policy, year)
    if (date >= from && date <= to && (policy.last_due_date === null || date <= policy.last_due_date) && !paid.has(date)) {
      rows.push({ date, amount_paise: policy.annual_premium_paise })
    }
  }
  return rows
}
