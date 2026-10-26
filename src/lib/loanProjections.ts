import type { LoanInput } from '../types/loan'
import { isValidDate } from './ledger'
import { calculateLoan, loanAnniversary } from './loans'

export function projectLoans(loans: LoanInput[], today: string, until: string) {
  if (!isValidDate(today) || !isValidDate(until) || until <= today) {
    throw new Error('Select a valid future date.')
  }
  const lent = loans.filter((loan) => loan.direction === 'lent').map((loan) => {
    const finalDate = loan.commitments.reduce((latest, entry) => entry.date > latest ? entry.date : latest, '')
    return {
      loan: { ...loan, payments: loan.payments.filter((payment) => payment.date <= today) },
      payoff: finalDate >= today ? finalDate : undefined,
    }
  })
  function balanceAt(date: string) {
    return lent.reduce((sum, { loan, payoff }) => {
      const balance = calculateLoan(loan, payoff && payoff < date ? payoff : date)
      const baseline = calculateLoan(loan, today)
      return {
        total: sum.total + balance.total,
        accrued: sum.accrued + balance.interest + balance.interestPaid - baseline.interest - baseline.interestPaid,
      }
    }, { total: 0n, accrued: 0n })
  }
  const dates = new Set([today, until])
  for (const { payoff } of lent) {
    if (payoff && payoff > today && payoff <= until) dates.add(payoff)
  }
  for (let month = 1; ; month += 1) {
    const date = loanAnniversary(today, month)
    if (date >= until) break
    dates.add(date)
  }
  let previousAccrued = 0n
  return [...dates].sort().map((date) => {
    const balance = balanceAt(date)
    const interest = balance.accrued - previousAccrued
    previousAccrued = balance.accrued
    return { date, interest, total: balance.total }
  })
}
