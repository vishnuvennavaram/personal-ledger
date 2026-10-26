import type { LoanInput } from '../types/loan'
import { isValidDate } from './ledger'
import { calculateLoan, loanAnniversary } from './loans'

export function projectLoans(loans: LoanInput[], today: string, until: string) {
  if (!isValidDate(today) || !isValidDate(until) || until <= today) {
    throw new Error('Select a valid future date.')
  }
  const lent = loans.filter((loan) => loan.direction === 'lent')
  const forecastLoans = lent.map((loan) => {
    const finalDate = loan.commitments.reduce((latest, entry) => entry.date > latest ? entry.date : latest, '')
    return {
      loan: { ...loan, payments: loan.payments.filter((payment) => payment.date <= today) },
      payoff: finalDate >= today ? finalDate : undefined,
    }
  })
  function actualBalanceAt(date: string) {
    return lent.reduce((sum, loan) => {
      const balance = calculateLoan(loan, date)
      return {
        total: sum.total + balance.total,
        accrued: sum.accrued + balance.interest + balance.interestPaid,
      }
    }, { total: 0n, accrued: 0n })
  }
  function projectedBalanceAt(date: string) {
    return forecastLoans.reduce((sum, { loan, payoff }) => {
      const balance = calculateLoan(loan, payoff && payoff < date ? payoff : date)
      return {
        total: sum.total + balance.total,
        accrued: sum.accrued + balance.interest + balance.interestPaid,
      }
    }, { total: 0n, accrued: 0n })
  }
  const firstDate = lent.reduce((earliest, loan) => loan.start_date < earliest ? loan.start_date : earliest, today)
  const dates = new Set([firstDate, today, until])
  for (const loan of lent) {
    for (const payment of loan.payments) {
      if (payment.date > firstDate && payment.date < today) dates.add(payment.date)
    }
  }
  for (const { payoff } of forecastLoans) {
    if (payoff && payoff > today && payoff <= until) dates.add(payoff)
  }
  for (let month = 1; ; month += 1) {
    const date = loanAnniversary(firstDate, month)
    if (date >= today) break
    dates.add(date)
  }
  for (let month = 1; ; month += 1) {
    const date = loanAnniversary(today, month)
    if (date >= until) break
    dates.add(date)
  }
  let previousAccrued = 0n
  return [...dates].sort().map((date) => {
    const balance = date <= today ? actualBalanceAt(date) : projectedBalanceAt(date)
    const interest = balance.accrued - previousAccrued
    previousAccrued = balance.accrued
    return { date, interest, total: balance.total }
  })
}
