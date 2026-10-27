import { useState } from 'react'
import type { Loan } from '../../types/loan'
import { errorMessage } from '../../lib/errors'
import { formatLoanMoney } from '../../lib/money'
import { monthlyLoanStatement, statementColumns, statementDate, statementText, statementTotals, statementValues } from '../../lib/loanStatement'

export function LoanStatement({ loan, asOf }: { loan: Loan; asOf: string }) {
  const [rows, setRows] = useState<ReturnType<typeof monthlyLoanStatement> | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  function generate() {
    setError('')
    setNotice('')
    try {
      setRows(monthlyLoanStatement(loan, asOf))
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }
  async function share(action: 'csv' | 'copy' | 'print') {
    if (!rows) return
    if (action !== 'copy' && !window.confirm(action === 'csv'
      ? 'Download this loan statement as CSV?'
      : 'Open the print dialog to print or save this loan statement as PDF?')) return
    setError('')
    setNotice('')
    try {
      if (action === 'copy') {
        await navigator.clipboard.writeText(statementText(loan, asOf, rows, '\t'))
        setNotice('Statement copied. Paste it into a message or spreadsheet.')
      } else if (action === 'print') {
        window.print()
      } else {
        const url = URL.createObjectURL(new Blob(['\uFEFF', statementText(loan, asOf, rows, ',')], { type: 'text/csv;charset=utf-8' }))
        const link = document.createElement('a')
        link.href = url
        link.download = `loan-statement-${asOf}.csv`
        document.body.append(link)
        link.click()
        link.remove()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
        setNotice('CSV download requested.')
      }
    } catch (reason) {
      setError(`Could not ${action === 'csv' ? 'download' : action} statement. ${errorMessage(reason)}`)
    }
  }
  return <>
      <button className="primary loan-statement-trigger" onClick={generate}>
        {rows ? 'Regenerate monthly statement' : 'Generate monthly statement'}
      </button>
      {(error || notice || rows) && <section className="loan-statement-panel" aria-label="Monthly loan statement">
      <h2 className="sr-only">Statement details</h2>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="notice" role="status">{notice}</p>}
      {rows && <>
        <div className="loan-actions statement-actions">
          <button className="text-button" onClick={() => void share('csv')}>Download CSV</button>
          <button className="text-button" onClick={() => void share('print')}>Print / Save as PDF</button>
          <button className="text-button" onClick={() => void share('copy')}>Copy table</button>
        </div>
        <div className="loan-statement">
          <h3>{loan.name} — Monthly statement</h3>
          <p className="loan-muted">{loan.direction === 'lent' ? 'Lent' : 'Borrow'} · Original principal {formatLoanMoney(loan.principal_paise)}
            {' · '}Additional principal {formatLoanMoney((loan.advances ?? []).filter((advance) => advance.date <= asOf)
              .reduce((total, advance) => total + BigInt(advance.amount_paise), 0n))}
            {' · '}Combined principal {formatLoanMoney(BigInt(loan.principal_paise) + (loan.advances ?? [])
              .filter((advance) => advance.date <= asOf).reduce((total, advance) => total + BigInt(advance.amount_paise), 0n))}
            {' · '}Annual rate {loan.annual_rate_bps / 100}% · Started {statementDate(loan.start_date)} · As of {statementDate(asOf)}</p>
          <div className="loan-table-scroll" role="region" aria-label="Monthly loan statement amounts" tabIndex={0}>
            <table className="loan-table">
              <thead><tr>{statementColumns.map((column) => <th scope="col" key={column}>{column}</th>)}</tr></thead>
              <tbody>{rows.map((row) => <tr key={row.to}>{statementValues(row).map((value, index) =>
                <td key={index}>{value}</td>)}</tr>)}</tbody>
              <tfoot><tr>{statementTotals(rows).map((value, index) => index === 0
                ? <th scope="row" key={index}>{value}</th> : <td key={index}>{value}</td>)}</tr></tfoot>
            </table>
          </div>
        </div>
      </>}
      </section>}
  </>
}
