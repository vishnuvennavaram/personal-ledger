import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { CardPayment, CreditCard } from '../../types/card'
import { cardRepository } from '../../lib/db'
import { errorMessage } from '../../lib/errors'
import { todayLocal } from '../../lib/ledger'
import { amountForInput, formatMoney, groupAmount, parseAmount } from '../../lib/money'
import { AmountInput } from '../../components/AmountInput'
import { LoanDialog } from '../loans/LoanForms'
import { cardMonthlyAverage, cardMonthLabel, cardMonthOffset, MAX_CARD_PAYMENT_PAISE } from '../../lib/cards'
import { useSyncRefresh } from '../../lib/useSyncRefresh'

export function CardWorkspace({ onChanged }: { onChanged: () => void }) {
  const [data, setData] = useState<{ cards: CreditCard[]; payments: CardPayment[] }>({ cards: [], payments: [] })
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [editor, setEditor] = useState<'card' | 'payment' | null>(null)
  const [paymentLoading, setPaymentLoading] = useState(false)
  const [paymentReady, setPaymentReady] = useState(false)
  const [removing, setRemoving] = useState<CardPayment | null>(null)
  const [name, setName] = useState('')
  const [activeCardId, setActiveCardId] = useState('')
  const month = todayLocal().slice(0, 7)
  const [paymentMonth, setPaymentMonth] = useState(month)
  const [visibleMonths, setVisibleMonths] = useState(6)
  const [historyBusy, setHistoryBusy] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const [paymentAmounts, setPaymentAmounts] = useState<Record<string, string>>({})
  const paymentLoadSequence = useRef(0)
  useEffect(() => {
    let active = true
    void cardRepository.list({ from: cardMonthOffset(month, -11), to: month }).then(
      (records) => { if (active) setData(records) },
      (reason: unknown) => { if (active) setLoadError(`Could not load cards. ${errorMessage(reason)}`) },
    ).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [month])
  const reload = useCallback(async (reset = false, silent = false) => {
    if (reset) {
      setVisibleMonths(6)
      setHistoryError('')
      setNotice('')
      setError('')
    }
    if (!silent) setLoading(true)
    setLoadError('')
    try { setData(await cardRepository.list({ from: cardMonthOffset(month, 1 - (reset ? 12 : Math.max(12, visibleMonths))), to: month })) }
    catch (reason) { setLoadError(`Could not load cards. ${errorMessage(reason)}`) }
    finally { if (!silent) setLoading(false) }
  }, [month, visibleMonths])
  const refreshAfterSync = useCallback(() => { void reload(false, true) }, [reload])
  useSyncRefresh(refreshAfterSync)
  async function loadPaymentMonth(selectedMonth: string) {
    if (!/^\d{4}-\d{2}$/.test(selectedMonth) || selectedMonth > month) return
    const sequence = ++paymentLoadSequence.current
    setPaymentMonth(selectedMonth)
    setPaymentLoading(true)
    setPaymentReady(false)
    setError('')
    try {
      const records = await cardRepository.list({ from: selectedMonth, to: selectedMonth })
      if (sequence !== paymentLoadSequence.current) return
      setData((current) => ({
        cards: current.cards,
        payments: [...current.payments.filter((payment) => payment.month !== selectedMonth), ...records.payments],
      }))
      setPaymentAmounts(Object.fromEntries(data.cards.map((card) => {
        const payment = records.payments.find((item) => item.cardId === card.id)
        return [card.id, payment ? amountForInput(payment.amount_paise) : '0']
      })))
      setPaymentReady(true)
    } catch (reason) {
      if (sequence !== paymentLoadSequence.current) return
      setError(`Could not load payments for this month. ${errorMessage(reason)}`)
    } finally {
      if (sequence === paymentLoadSequence.current) setPaymentLoading(false)
    }
  }
  function openPayment() {
    setNotice('')
    setEditor('payment')
    void loadPaymentMonth(month)
  }
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      if (editor === 'card') {
        const card = await cardRepository.addCard(name)
        setData((current) => ({ ...current, cards: [...current.cards, card] }))
        setActiveCardId(card.id)
        setNotice('Card saved to this browser.')
      } else {
        const changes = data.cards.map((card) => {
            const original = data.payments.find((item) => item.cardId === card.id && item.month === paymentMonth)
            return {
              input: {
                cardId: card.id,
                month: paymentMonth,
                date: original?.date ?? `${paymentMonth}-01`,
                amount_paise: parseAmount(paymentAmounts[card.id] ?? '0', { allowZero: true, maxRupees: MAX_CARD_PAYMENT_PAISE / 100 }),
              },
              ...(original ? { original } : {}),
            }
          })
        if (!changes.length) throw new Error('All cards already have a payment for this month. Choose Edit to update them.')
        const payments = await cardRepository.savePayments(changes)
        setData((current) => ({
          ...current,
          payments: [...current.payments.filter((item) => !payments.some((saved) => saved.id === item.id)), ...payments],
        }))
        onChanged()
        setNotice(`Payments saved and linked transaction entries updated.`)
      }
      setEditor(null)
    } catch (reason) { setError(`Not saved. ${errorMessage(reason)} Your entries are still here.`) }
    finally { setBusy(false) }
  }
  async function remove() {
    if (!removing || busy) return
    setBusy(true)
    setError('')
    try {
      await cardRepository.removePayment(removing)
      setData((current) => ({ ...current, payments: current.payments.filter((item) => item.id !== removing.id) }))
      setRemoving(null)
      setEditor(null)
      onChanged()
      setNotice('Payment and linked expense removed.')
    } catch (reason) { setError(`Not removed. ${errorMessage(reason)}`) }
    finally { setBusy(false) }
  }
  async function loadOlder() {
    setHistoryBusy(true)
    setHistoryError('')
    try {
      const next = visibleMonths + 6
      const records = await cardRepository.list({
        from: cardMonthOffset(month, 1 - next), to: cardMonthOffset(month, -visibleMonths),
      })
      setData((current) => ({
        cards: current.cards,
        payments: [...current.payments.filter((payment) => !records.payments.some((item) => item.id === payment.id)), ...records.payments],
      }))
      setVisibleMonths(next)
    } catch (reason) { setHistoryError(`Could not load older records. ${errorMessage(reason)}`) }
    finally { setHistoryBusy(false) }
  }
  const firstMonth = cardMonthOffset(month, 1 - visibleMonths)
  const activeCard = data.cards.find((card) => card.id === activeCardId)
  const cardPayments = activeCard
    ? data.payments.filter((payment) => payment.cardId === activeCard.id)
    : data.payments
  const months = [...new Set(cardPayments.filter((payment) => payment.month >= firstMonth && payment.month <= month)
    .map((payment) => payment.month))].sort().reverse()
  const average = cardMonthlyAverage(cardPayments, month)
  return <section aria-labelledby="cards-title" className="cards-workspace">
    <div className="welcome page-heading">
      <h1 id="cards-title">Credit Cards</h1>
    </div>
    {notice && <p className="notice" role="status">{notice}</p>}
    <div className="card-tabs-toolbar">
      <div className="card-tabs" role="tablist" aria-label="Credit cards">
        <button
          id="card-tab-all"
          className="card-tab"
          role="tab"
          aria-selected={!activeCard}
          aria-controls="card-payments-panel"
          onClick={() => setActiveCardId('')}
        >All</button>
        {data.cards.map((card) => <button
          key={card.id}
          id={`card-tab-${card.id}`}
          className="card-tab"
          role="tab"
          aria-selected={card.id === activeCard?.id}
          aria-controls="card-payments-panel"
          onClick={() => setActiveCardId(card.id)}
        >{card.name}</button>)}
      </div>
      <button className="secondary card-add-button" disabled={loading || !!loadError}
        onClick={() => { setName(''); setError(''); setEditor('card') }}>Add card</button>
    </div>
    <section className="card-average-info" aria-label="Credit card summary">
      <span>Avg monthly CC exp: {average.months ? <strong>Rs: {groupAmount(String((average.average + 50n) / 100n))}</strong> : 'No data yet'}</span>
    </section>
    {loading ? <p role="status">Opening cards...</p> : loadError ? <p className="error" role="alert">
      {loadError} <button className="text-button" onClick={() => void reload(true)}>Retry loading</button>
    </p> : <>
      <div className="card-payment-actions card-payment-toolbar">
        <button className="primary" disabled={!data.cards.length} onClick={() => openPayment()}>Pay / Edit</button>
      </div>
      <section className="card" id="card-payments-panel" role="tabpanel"
        aria-labelledby={activeCard ? `card-tab-${activeCard.id}` : 'card-tab-all'} tabIndex={0}>
        <div className="section-heading">
          <h2>Monthly card payments</h2>
        </div>
        <p className="loan-muted">{cardMonthLabel(firstMonth)} to {cardMonthLabel(month)}</p>
        {!data.cards.length && <p>No cards yet. Add a card nickname to get started.</p>}
        {!months.length ? <p>No payments recorded yet{activeCard ? ` for ${activeCard.name}` : ''}.</p> : <div className="loan-table-scroll" role="region" aria-label="Card payments by month" tabIndex={0}>
          <table className="loan-table">
            <thead><tr><th scope="col">Month</th>{(activeCard ? [activeCard] : data.cards).map((card) =>
              <th scope="col" key={card.id}>{card.name}</th>)}{!activeCard && <th scope="col">Total</th>}</tr></thead>
            <tbody>{months.map((period) => {
              const payments = cardPayments.filter((item) => item.month === period)
              const cards = activeCard ? [activeCard] : data.cards
              return <tr key={period}><th scope="row">{cardMonthLabel(period)}</th>
                {cards.map((card) => {
                  const payment = payments.find((item) => item.cardId === card.id)
                  return <td key={card.id}>{payment ? formatMoney(payment.amount_paise) : '—'}</td>
                })}
                {!activeCard && <td><strong>{formatMoney(payments.reduce((sum, payment) => sum + BigInt(payment.amount_paise), 0n))}</strong></td>}
              </tr>
            })}</tbody>
          </table>
        </div>}
        {historyError && <p className="error" role="alert">{historyError}</p>}
        <button className="text-button" disabled={historyBusy} onClick={() => void loadOlder()}>
          {historyBusy ? 'Loading older records...' : 'Load older months'}
        </button>
      </section>
    </>}
    {editor && <LoanDialog title={editor === 'card' ? 'Add card' : 'Card payments'} busy={busy} onCancel={() => setEditor(null)}>
      <form onSubmit={submit} noValidate><fieldset disabled={busy}>
        {editor === 'card' ? <>
          <label htmlFor="card-name">Card nickname</label>
          <input id="card-name" maxLength={80} value={name} onChange={(event) => setName(event.target.value)} />
          <p className="form-note">Use a nickname, not a full card number, PIN, or security code.</p>
        </> : <>
          <label htmlFor="card-month">Statement month</label>
          <input id="card-month" type="month" min="1000-01" max={month} value={paymentMonth}
            onChange={(event) => void loadPaymentMonth(event.target.value)} />
          {paymentLoading ? <p role="status">Loading this month's payments...</p> : <div className="card-bulk-payment-list">
            {data.cards.map((card) => {
              const existing = data.payments.find((item) => item.cardId === card.id && item.month === paymentMonth)
              return <div className="card-bulk-payment-row" key={card.id}>
                <label htmlFor={`payment-amount-${card.id}`}>{card.name}</label>
                <AmountInput id={`payment-amount-${card.id}`} inputMode="decimal"
                  value={paymentAmounts[card.id] ?? '0'}
                  onChange={(event) => setPaymentAmounts((current) => ({ ...current, [card.id]: event.target.value }))} />
                {existing && <button type="button" className="text-button danger"
                  onClick={() => setRemoving(existing)}>Delete payment</button>}
              </div>
            })}
          </div>}
          <p className="form-note">Maximum ₹5,00,000 per card; decimal inputs round to the nearest rupee. New expenses use the first day of the statement month, and existing expense dates are preserved.</p>
        </>}
        {error && <p role="alert" className="error">{error}
          {editor === 'payment' && !paymentReady && <button type="button" className="text-button"
            onClick={() => void loadPaymentMonth(paymentMonth)}>Retry loading</button>}
        </p>}
        <button className="primary full-width" type="submit" disabled={paymentLoading || (editor === 'payment' && !paymentReady)}>{busy ? 'Saving...' : editor === 'card' ? 'Save card' : 'Save payments'}</button>
      </fieldset></form>
    </LoanDialog>}
    {removing && <LoanDialog title="Delete card payment?" busy={busy} onCancel={() => setRemoving(null)}>
      <p>Permanently delete this payment and its linked transaction entry? There is no undo.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="delete-button" disabled={busy} onClick={() => void remove()}>Confirm delete</button>
    </LoanDialog>}
  </section>
}
