import { useEffect, useState } from 'react'
import type { CardPayment, CreditCard } from '../../types/card'
import { cardRepository } from '../../lib/db'
import { cardMonthLabel, cardMonthOffset } from '../../lib/cards'
import { todayLocal } from '../../lib/ledger'
import { formatMoney } from '../../lib/money'
import { errorMessage } from '../../lib/errors'
import { LoanDialog } from '../loans/LoanForms'

export function CardPaymentPicker({ cards, initialCardId, onEdit, onDelete, onCancel }: {
  cards: CreditCard[]; initialCardId?: string; onEdit: (payment: CardPayment) => void
  onDelete: (payment: CardPayment) => void; onCancel: () => void
}) {
  const [cardId, setCardId] = useState(initialCardId ?? cards[0]?.id ?? '')
  const [months, setMonths] = useState(6)
  const [payments, setPayments] = useState<CardPayment[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const current = todayLocal().slice(0, 7)
  const from = cardMonthOffset(current, 1 - months)
  const selected = cards.find((card) => card.id === cardId) ?? cards[0]
  const selectedId = selected?.id
  useEffect(() => {
    let active = true
    if (!selectedId) return
    void cardRepository.list({ from, to: current, cardId: selectedId }).then(
      (data) => { if (active) { setPayments(data.payments); setError('') } },
      (reason: unknown) => { if (active) setError(`Could not load payments. ${errorMessage(reason)}`) },
    ).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [selectedId, from, current, retry])
  return <LoanDialog title="Choose payment to correct" busy={false} onCancel={onCancel}>
    <label htmlFor="correction-card">Card to correct</label>
    <select id="correction-card" value={selected?.id ?? ''} onChange={(event) => {
      if (event.target.value === selectedId) return
      setCardId(event.target.value); setMonths(6); setLoading(true)
    }}>
      {!cards.length && <option value="">No cards</option>}
      {cards.map((card) => <option key={card.id} value={card.id}>{card.name}</option>)}
    </select>
    <p className="loan-muted">{cardMonthLabel(from)} to {cardMonthLabel(current)}</p>
    {!selected ? <p>No cards available.</p> : loading ? <p role="status">Loading card payments...</p> : error
      ? <p className="error" role="alert">{error} <button className="text-button" onClick={() => { setLoading(true); setRetry((value) => value + 1) }}>Retry payments</button></p>
      : <>
        {!payments.length && <p>No payments in this period. Load older records to search earlier months.</p>}
        <ul className="loan-entry-list">{[...payments].sort((a, b) => b.month.localeCompare(a.month)).map((payment) => (
          <li key={payment.id}>
            <div><strong>{selected.name} · {cardMonthLabel(payment.month)}</strong><p>{formatMoney(payment.amount_paise)}</p></div>
            <div className="loan-actions">
              <button className="text-button" aria-label={`Edit payment for ${selected.name} ${cardMonthLabel(payment.month)}`} onClick={() => onEdit(payment)}>Edit</button>
              <button className="text-button danger" aria-label={`Delete payment for ${selected.name} ${cardMonthLabel(payment.month)}`} onClick={() => onDelete(payment)}>Delete</button>
            </div>
          </li>
        ))}</ul>
      </>}
    <button className="secondary" disabled={!selected || loading} onClick={() => { setLoading(true); setMonths((value) => value + 6) }}>Load older records</button>
  </LoanDialog>
}
