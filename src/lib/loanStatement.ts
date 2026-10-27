import type { LoanInput } from '../types/loan'
import { isValidDate } from './ledger'
import { calculateLoan, loanAnniversary } from './loans'
import { groupAmount } from './money'
import { spreadsheetCell } from './csv'

export function monthlyLoanStatement(loan: LoanInput, asOf: string) {
  if (!isValidDate(asOf) || asOf < loan.start_date) {
    throw new Error('Select a calculation date on or after the loan start date.')
  }
  let previous = { principal: BigInt(loan.principal_paise), interest: 0n, paid: 0n, principalPaid: 0n, interestPaid: 0n }
  let from = loan.start_date
  const rows = []
  for (let month = 1; ; month += 1) {
    const anniversary = loanAnniversary(loan.start_date, month)
    const to = anniversary < asOf ? anniversary : asOf
    const balance = calculateLoan(loan, to)
    const additionalPrincipal = (loan.advances ?? []).reduce((total, advance) => {
      const afterStart = from === loan.start_date ? advance.date >= from : advance.date > from
      return afterStart && advance.date <= to ? total + BigInt(advance.amount_paise) : total
    }, 0n)
    const interestPaid = balance.interestPaid - previous.interestPaid
    rows.push({
      from, to, openingPrincipal: previous.principal, openingInterest: previous.interest,
      additionalPrincipal,
      interestAccrued: balance.interest - previous.interest + interestPaid,
      payment: balance.paid - previous.paid,
      principalPaid: balance.principalPaid - previous.principalPaid, interestPaid,
      closingPrincipal: balance.principal, closingInterest: balance.interest, total: balance.total,
    })
    if (to === asOf) return rows
    previous = balance
    from = to
  }
}

export const statementColumns = [
  'From', 'Opening overall amount', 'Additional principal', 'Interest accrued', 'Repayment', 'Closure amount',
]

export function statementValues(row: ReturnType<typeof monthlyLoanStatement>[number]) {
  return [statementDate(row.from), row.openingPrincipal + row.openingInterest, row.additionalPrincipal,
    row.interestAccrued, row.payment, row.total]
    .map((value) => typeof value === 'bigint' ? groupAmount(String(value / 100n)) : value)
}

export function statementTotals(rows: ReturnType<typeof monthlyLoanStatement>) {
  return [
    'Total', '',
    groupAmount(String(rows.reduce((sum, row) => sum + row.additionalPrincipal, 0n) / 100n)),
    groupAmount(String(rows.reduce((sum, row) => sum + row.interestAccrued, 0n) / 100n)),
    groupAmount(String(rows.reduce((sum, row) => sum + row.payment, 0n) / 100n)),
    groupAmount(String((rows.at(-1)?.total ?? 0n) / 100n)),
  ]
}

export function statementDate(date: string) {
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric', month: 'short', year: '2-digit', timeZone: 'UTC',
  }).format(new Date(`${date}T00:00:00Z`))
}

export function statementText(loan: LoanInput, asOf: string, rows: ReturnType<typeof monthlyLoanStatement>, separator: ',' | '\t') {
  const metadata = [
    ['Loan', loan.name], ['Direction', loan.direction === 'lent' ? 'Lent' : 'Borrow'],
    ['Original principal (INR)', groupAmount(String(loan.principal_paise / 100))],
    ['Additional principal through as-of date (INR)', groupAmount(String((loan.advances ?? [])
      .filter((advance) => advance.date <= asOf).reduce((sum, advance) => sum + advance.amount_paise, 0) / 100))],
    ['Annual rate (%)', String(loan.annual_rate_bps / 100)], ['Start date', statementDate(loan.start_date)], ['As of', statementDate(asOf)],
    ['All amounts in INR. Boundary-date payments belong to the period ending on that date.'],
  ]
  return [...metadata, [], statementColumns, ...rows.map(statementValues), statementTotals(rows)]
    .map((row) => row.map((value) => spreadsheetCell(value, separator)).join(separator)).join('\r\n')
}
