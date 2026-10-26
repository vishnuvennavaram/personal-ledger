import type { CardPayment } from '../types/card'
import { isValidDate } from './ledger'

export const MAX_CARD_PAYMENT_PAISE = 50_000_000

export function validateCardPaymentAmount(amountPaise: number): void {
  if (!Number.isSafeInteger(amountPaise) || amountPaise < 0 || amountPaise > MAX_CARD_PAYMENT_PAISE) {
    throw new Error('Credit-card payment must be between ₹0 and ₹5,00,000.')
  }
}

export function cardMonthLabel(month: string) {
  return new Intl.DateTimeFormat('en', { month: 'short', year: '2-digit', timeZone: 'UTC' })
    .format(new Date(`${month}-01T00:00:00Z`)).replace(' ', '-')
}

export function cardMonthOffset(month: string, offset: number) {
  if (!isValidDate(`${month}-01`)) throw new Error('Choose a valid statement month.')
  const date = new Date(`${month}-01T00:00:00Z`)
  date.setUTCMonth(date.getUTCMonth() + offset)
  return date.toISOString().slice(0, 7)
}

export function cardMonthlyAverage(payments: CardPayment[], month: string) {
  if (!isValidDate(`${month}-01`)) throw new Error('Choose a valid summary month.')
  const start = new Date(`${month}-01T00:00:00Z`)
  start.setUTCMonth(start.getUTCMonth() - 11)
  const firstMonth = start.toISOString().slice(0, 7)
  const included = payments.filter((payment) => payment.month >= firstMonth && payment.month <= month)
  const months = new Set(included.map((payment) => payment.month)).size
  const total = included.reduce((sum, payment) => sum + BigInt(payment.amount_paise), 0n)
  return {
    firstMonth, months, total,
    average: months ? (total + BigInt(Math.floor(months / 2))) / BigInt(months) : 0n,
  }
}
