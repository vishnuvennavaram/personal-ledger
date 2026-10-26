import { useState } from 'react'
import type { FormEvent } from 'react'
import type { Transaction, TransactionInput, TransactionType } from '../../types/transaction'
import { amountForInput, parseAmount } from '../../lib/money'
import { suggestedCategories, todayLocal, validateInput } from '../../lib/ledger'
import { errorMessage } from '../../lib/errors'
import { AmountInput } from '../../components/AmountInput'

interface Props {
  transaction?: Transaction
  onSave: (input: TransactionInput) => Promise<void>
  onCancel: () => void
  onBusy: (busy: boolean) => void
}

export function TransactionForm({ transaction, onSave, onCancel, onBusy }: Props) {
  const [type, setType] = useState<TransactionType>(transaction?.type ?? 'expense')
  const [amount, setAmount] = useState(transaction ? amountForInput(transaction.amount_paise) : '')
  const [description, setDescription] = useState(transaction?.description ?? '')
  const [category, setCategory] = useState(transaction?.category || 'Other')
  const [date, setDate] = useState(transaction?.transaction_date ?? todayLocal())
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const categories = transaction?.category && !suggestedCategories.includes(transaction.category)
    ? [...suggestedCategories, transaction.category]
    : suggestedCategories

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    setError('')
    setSaving(true)
    onBusy(true)
    try {
      const input = validateInput({
        type, amount_paise: parseAmount(amount), description, category, transaction_date: date,
      })
      await onSave(input)
    } catch (reason) {
      setError(`Not saved. ${errorMessage(reason)} Your entries are still in this form.`)
    } finally {
      setSaving(false)
      onBusy(false)
    }
  }

  return (
    <form onSubmit={submit} noValidate aria-labelledby="form-title">
      <fieldset disabled={saving}>
        <legend className="sr-only">Transaction details</legend>
        <div className="section-heading">
          <div>
            <p className="eyebrow">KEEP IT UP TO DATE</p>
            <h2 id="form-title">{transaction ? 'Edit transaction' : 'New transaction'}</h2>
          </div>
          <button className="text-button" type="button" onClick={onCancel}>Cancel</button>
        </div>
        <div className="type-toggle" role="group" aria-label="Transaction type">
          <button type="button" aria-pressed={type === 'expense'} onClick={() => setType('expense')}>Expense</button>
          <button type="button" aria-pressed={type === 'income'} onClick={() => setType('income')}>Income</button>
        </div>
        <label htmlFor="amount">Amount (INR)</label>
        <div className="amount-input">
          <span aria-hidden="true">&#8377;</span>
          <AmountInput id="amount" inputMode="decimal" autoFocus value={amount}
            onChange={(event) => setAmount(event.target.value)} placeholder="0.00" autoComplete="off" required />
        </div>
        <label htmlFor="description">Description</label>
        <input id="description" value={description} maxLength={200} required
          onChange={(event) => setDescription(event.target.value)} placeholder="What was it for?" />
        <label htmlFor="category">Category (optional)</label>
        <select id="category" value={category}
          onChange={(event) => setCategory(event.target.value)}>
          {categories.map((item) => <option key={item} value={item}>{item}</option>)}
        </select>
        <label htmlFor="date">Transaction date</label>
        <input id="date" type="date" value={date} min="1000-01-01" max="9999-12-31" required
          onChange={(event) => setDate(event.target.value)} />
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary full-width" type="submit">{saving ? 'Saving to device...' : transaction ? 'Save changes' : 'Save transaction'}</button>
        <p className="form-note">Saved on this browser only. Nothing is sent to a server.</p>
      </fieldset>
    </form>
  )
}
