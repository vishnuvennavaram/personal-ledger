import { useId, useState } from 'react'
import type { Transaction, TransactionFilters } from '../../types/transaction'
import { formatDate, todayLocal } from '../../lib/ledger'
import { formatMoney } from '../../lib/money'
import { transactionCsv } from '../../lib/transactionCsv'
import { errorMessage } from '../../lib/errors'

interface Props {
  transactions: Transaction[]
  totalCount: number
  filters: TransactionFilters
  categories: string[]
  disabled: boolean
  onFilter: (filters: TransactionFilters) => void
  onEdit: (transaction: Transaction) => void
  onDelete: (transaction: Transaction) => void
  onAdd: () => void
}

export function TransactionHistory({
  transactions, totalCount, filters, categories, disabled, onFilter, onEdit, onDelete, onAdd,
}: Props) {
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [exportError, setExportError] = useState('')
  const filtersId = useId()
  const invalidRange = filters.startMonth && filters.endMonth && filters.startMonth > filters.endMonth
  const activeFilters = !!(filters.startMonth || filters.endMonth || filters.type || filters.category)
  function exportCsv() {
    if (!window.confirm(`Download ${transactions.length} filtered transaction${transactions.length === 1 ? '' : 's'} as CSV?`)) return
    setExportError('')
    try {
      const url = URL.createObjectURL(new Blob(['\uFEFF', transactionCsv(transactions)], { type: 'text/csv;charset=utf-8' }))
      const link = document.createElement('a')
      try {
        link.href = url
        link.download = `transactions-${todayLocal()}.csv`
        document.body.append(link)
        link.click()
      } finally {
        link.remove()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
      }
    } catch (reason) {
      setExportError(`Could not export transactions. ${errorMessage(reason)}`)
    }
  }
  return (
    <section className="card history" aria-labelledby="history-title">
      <div className="section-heading">
        <div>
          <p className="eyebrow">YOUR MONEY, AT A GLANCE</p>
          <h2 id="history-title">Transaction history</h2>
        </div>
        <div className="history-heading-actions">
          <span className="count">{transactions.length} of {totalCount}</span>
          <button className="text-button history-filter-button" aria-label="Filter transactions" title="Filter transactions"
            aria-expanded={filtersOpen} aria-controls={filtersId} data-active={activeFilters}
            onClick={() => setFiltersOpen((open) => !open)}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 5h18l-7 8v6l-4 2v-8z" /></svg>
          </button>
          <button className="text-button history-filter-button" aria-label="Export transactions as CSV"
            title="Export filtered transactions as CSV" disabled={disabled || !!invalidRange || !transactions.length} onClick={exportCsv}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3H5v18h14V8zM14 3v5h5M12 10v7m-3-3 3 3 3-3" /></svg>
          </button>
        </div>
      </div>
      <div id={filtersId} hidden={!filtersOpen}>
      <div className="filters">
        <label>Start month (optional)
          <input type="month" aria-label="Start month (optional)" value={filters.startMonth} min="1000-01" max="9999-12"
            onChange={(event) => onFilter({ ...filters, startMonth: event.target.value })} />
        </label>
        <label>End month (optional)
          <input type="month" aria-label="End month (optional)" value={filters.endMonth} min="1000-01" max="9999-12"
            onChange={(event) => onFilter({ ...filters, endMonth: event.target.value })} />
        </label>
        <label>Type
          <select aria-label="Filter by type" value={filters.type}
            onChange={(event) => onFilter({
              ...filters,
              type: event.target.value === 'income' || event.target.value === 'expense' || event.target.value === 'investment'
                ? event.target.value : '',
            })}>
            <option value="">All types</option>
            <option value="income">Income</option>
            <option value="expense">Expense</option>
            <option value="investment">Investment</option>
          </select>
        </label>
        <label>Category
          <select aria-label="Filter by category" value={filters.category}
            onChange={(event) => onFilter({ ...filters, category: event.target.value })}>
            <option value="">All categories</option>
            {categories.map((category) => <option key={category} value={category}>{category}</option>)}
          </select>
        </label>
      </div>
      <button className="text-button" onClick={() => onFilter({ startMonth: '', endMonth: '', type: '', category: '' })}>Show all</button>
      </div>
      {invalidRange && <p className="error" role="alert">End month must be on or after start month.</p>}
      {exportError && <p className="error" role="alert">{exportError}</p>}
      <div className="history-caption">
        <span>Newest transaction date first</span>
      </div>
      {!transactions.length ? (
        <div className="empty-state">
          <span className="empty-mark" aria-hidden="true">+</span>
          <h3>{totalCount ? 'No matching transactions' : 'A fresh start for your finances'}</h3>
          <p>{totalCount ? 'Open filters to change the month range, type, or category.' : 'Add your first income or expense. There are no sample records in your ledger.'}</p>
          {!totalCount && <button className="primary" disabled={disabled} onClick={onAdd}>Add your first transaction</button>}
        </div>
      ) : (
        <ul className="transaction-list">
          {transactions.map((transaction) => (
            <li key={transaction.id}>
              <div className={`transaction-mark ${transaction.type}`} aria-hidden="true">
                {transaction.type === 'income' ? '+' : transaction.type === 'expense' ? '-' : '↗'}
              </div>
              <div className="transaction-details">
                <h3>{transaction.description}</h3>
                <p>{transaction.category} <span aria-hidden="true">&middot;</span> {formatDate(transaction.transaction_date)}</p>
              </div>
              <div className="transaction-value">
                <strong className={transaction.type}>
                  {transaction.type === 'income' ? '+' : transaction.type === 'expense' ? '-' : ''}{formatMoney(transaction.amount_paise)}
                </strong>
                <span>{transaction.category}</span>
              </div>
              <div className="transaction-actions">
                {transaction.card_payment_id ? <span className="loan-muted">Manage in Credit Cards</span>
                  : transaction.equity_contribution_id ? <span className="loan-muted">Manage in SIP</span>
                    : transaction.loan_id ? <span className="loan-muted">Manage in P2P</span>
                      : transaction.chit_id ? <span className="loan-muted">Manage in Chits</span>
                      : transaction.insurance_policy_id ? <span className="loan-muted">Manage in Insurance</span>
                      : transaction.home_loan_id ? <span className="loan-muted">Manage in Loans</span> : <>
                <button className="text-button" disabled={disabled} aria-label={`Edit ${transaction.description}`} onClick={() => onEdit(transaction)}>Edit</button>
                <button className="text-button danger" disabled={disabled} aria-label={`Delete ${transaction.description}`} onClick={() => onDelete(transaction)}>Delete</button>
                </>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
