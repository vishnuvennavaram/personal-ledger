import type { Transaction, TransactionFilters } from '../../types/transaction'
import { formatDate } from '../../lib/ledger'
import { formatMoney } from '../../lib/money'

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
  return (
    <section className="card history" aria-labelledby="history-title">
      <div className="section-heading">
        <div>
          <p className="eyebrow">YOUR MONEY, AT A GLANCE</p>
          <h2 id="history-title">Transaction history</h2>
        </div>
        <span className="count">{transactions.length} of {totalCount}</span>
      </div>
      <div className="filters">
        <label>Month
          <input type="month" aria-label="Filter by month" value={filters.month} min="1000-01" max="9999-12"
            onChange={(event) => onFilter({ ...filters, month: event.target.value })} />
        </label>
        <label>Type
          <select aria-label="Filter by type" value={filters.type}
            onChange={(event) => onFilter({ ...filters, type: event.target.value === 'income' ? 'income' : event.target.value === 'expense' ? 'expense' : '' })}>
            <option value="">All types</option>
            <option value="income">Income</option>
            <option value="expense">Expense</option>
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
      <div className="history-caption">
        <span>Newest transaction date first</span>
        <button className="text-button" onClick={() => onFilter({ month: '', type: '', category: '' })}>Show all</button>
      </div>
      {!transactions.length ? (
        <div className="empty-state">
          <span className="empty-mark" aria-hidden="true">+</span>
          <h3>{totalCount ? 'No matching transactions' : 'A fresh start for your finances'}</h3>
          <p>{totalCount ? 'Try a different month, type, or category.' : 'Add your first income or expense. There are no sample records in your ledger.'}</p>
          {!totalCount && <button className="primary" disabled={disabled} onClick={onAdd}>Add your first transaction</button>}
        </div>
      ) : (
        <ul className="transaction-list">
          {transactions.map((transaction) => (
            <li key={transaction.id}>
              <div className={`transaction-mark ${transaction.type}`} aria-hidden="true">
                {transaction.type === 'income' ? '+' : '-'}
              </div>
              <div className="transaction-details">
                <h3>{transaction.description}</h3>
                <p>{transaction.category} <span aria-hidden="true">&middot;</span> {formatDate(transaction.transaction_date)}</p>
              </div>
              <div className="transaction-value">
                <strong className={transaction.type}>
                  {transaction.type === 'income' ? '+' : '-'}{formatMoney(transaction.amount_paise)}
                </strong>
                <span>{transaction.type === 'income' ? 'Income' : 'Expense'}</span>
              </div>
              <div className="transaction-actions">
                <button className="text-button" disabled={disabled} aria-label={`Edit ${transaction.description}`} onClick={() => onEdit(transaction)}>Edit</button>
                <button className="text-button danger" disabled={disabled} aria-label={`Delete ${transaction.description}`} onClick={() => onDelete(transaction)}>Delete</button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
