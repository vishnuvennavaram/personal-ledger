import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { InsuranceInput, InsurancePayment, InsurancePolicy } from '../../types/insurance'
import { createId, insuranceRepository } from '../../lib/db'
import { insuranceRenewals } from '../../lib/insurance'
import { errorMessage } from '../../lib/errors'
import { formatDate, todayLocal } from '../../lib/ledger'
import { amountForInput, formatCompactRupees, formatMoney, parseAmount } from '../../lib/money'
import { AmountInput } from '../../components/AmountInput'
import { InfoDisclosure } from '../../components/InfoDisclosure'
import { ReloadButton } from '../../components/ReloadButton'
import { InsuranceReminders } from './InsuranceReminders'
import { LoanDialog } from '../loans/LoanForms'
import '../loans/loans.css'
import '../equity/equity.css'
import './insurance.css'

type Editor =
  | { kind: 'policy'; policy?: InsurancePolicy }
  | { kind: 'payment'; policy: InsurancePolicy; payment?: InsurancePayment }
  | { kind: 'removePayment'; policy: InsurancePolicy; payment: InsurancePayment }

function PolicyForm({ policy, busy, onSave }: {
  policy?: InsurancePolicy; busy: boolean; onSave: (input: InsuranceInput) => Promise<void>
}) {
  const [name, setName] = useState(policy?.name ?? '')
  const [insurer, setInsurer] = useState(policy?.insurer ?? '')
  const [premium, setPremium] = useState(policy ? amountForInput(policy.annual_premium_paise) : '')
  const [first, setFirst] = useState(policy?.first_due_date ?? '')
  const [last, setLast] = useState(policy?.last_due_date ?? '')
  const [error, setError] = useState('')
  async function submit(event: FormEvent) {
    event.preventDefault()
    setError('')
    try {
      await onSave({
        name, insurer, annual_premium_paise: parseAmount(premium),
        first_due_date: first, last_due_date: last || null, payments: policy?.payments ?? [],
      })
    } catch (reason) { setError(`Not saved. ${errorMessage(reason)} Your entries are still here.`) }
  }
  return <form noValidate onSubmit={(event) => void submit(event)}>
    <fieldset disabled={busy}>
      <label htmlFor="insurance-name">Policy name</label>
      <input id="insurance-name" value={name} maxLength={100} placeholder="Car, health, term, or any insurance"
        onChange={(event) => setName(event.target.value)} />
      <label htmlFor="insurance-insurer">Insurer (optional)</label>
      <input id="insurance-insurer" value={insurer} maxLength={100} onChange={(event) => setInsurer(event.target.value)} />
      <label htmlFor="insurance-premium">Annual premium (INR)</label>
      <AmountInput id="insurance-premium" inputMode="decimal" value={premium} onChange={(event) => setPremium(event.target.value)} />
      <label htmlFor="insurance-first">Renewal final date</label>
      <input id="insurance-first" type="date" min="1000-01-01" max="9999-12-31" value={first} onChange={(event) => setFirst(event.target.value)} />
      <label htmlFor="insurance-last">Stop renewals after (optional)</label>
      <input id="insurance-last" type="date" min="1000-01-01" max="9999-12-31" value={last} onChange={(event) => setLast(event.target.value)} />
      <p className="form-note">Renewal final date is the last day to pay this year's premium, not the date you register or pay.
        Premiums repeat yearly on that deadline. Record its payment when paid; the following year's renewal is then tracked automatically.
        Reminders start 60 days before each unpaid deadline. Leave Stop renewals after blank for ongoing policies.
        February 29 renewals fall on February 28 in non-leap years. Saving a policy does not record a payment.
        Premium edits change future estimates, not recorded payment amounts.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary full-width" type="submit">{busy ? 'Saving...' : 'Save policy'}</button>
    </fieldset>
  </form>
}

function PaymentForm({ policy, payment, busy, onSave }: {
  policy: InsurancePolicy; payment?: InsurancePayment; busy: boolean; onSave: (input: InsuranceInput) => Promise<void>
}) {
  const today = todayLocal()
  const initialDue = insuranceRenewals(policy, policy.first_due_date, policy.last_due_date ?? '9999-12-31')[0]?.date
    ?? policy.first_due_date
  const [due, setDue] = useState(payment?.due_date ?? initialDue)
  const [date, setDate] = useState(payment?.payment_date ?? today)
  const [amount, setAmount] = useState(amountForInput(payment?.amount_paise ?? policy.annual_premium_paise))
  const [error, setError] = useState('')
  async function submit(event: FormEvent) {
    event.preventDefault()
    setError('')
    try {
      const entry: InsurancePayment = {
        id: payment?.id ?? createId(), due_date: due, payment_date: date, amount_paise: parseAmount(amount),
      }
      await onSave({ ...policy, payments: [...policy.payments.filter((record) => record.id !== entry.id), entry] })
    } catch (reason) { setError(`Not saved. ${errorMessage(reason)} Your entries are still here.`) }
  }
  return <form noValidate onSubmit={(event) => void submit(event)}>
    <fieldset disabled={busy}>
      <p>{policy.name}</p>
      <label htmlFor="insurance-payment-due">Renewal final date</label>
      <input id="insurance-payment-due" type="date" min={policy.first_due_date} max={policy.last_due_date ?? '9999-12-31'}
        value={due} onChange={(event) => setDue(event.target.value)} />
      <label htmlFor="insurance-payment-date">Actual payment date</label>
      <input id="insurance-payment-date" type="date" min="1000-01-01" max={today} value={date} onChange={(event) => setDate(event.target.value)} />
      <label htmlFor="insurance-payment-amount">Premium paid (INR)</label>
      <AmountInput id="insurance-payment-amount" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} />
      <p className="form-note">One full payment per annual renewal, recorded as an Insurance expense on the actual payment date.
        Early and late payments are supported. Do not also enter this premium in Transactions or Credit Cards.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary full-width" type="submit">{busy ? 'Saving...' : 'Save premium payment'}</button>
    </fieldset>
  </form>
}

export function InsuranceWorkspace({ onTransactionsChanged }: { onTransactionsChanged: () => void }) {
  const [policies, setPolicies] = useState<InsurancePolicy[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [busy, setBusy] = useState(false)
  const [editor, setEditor] = useState<Editor | null>(null)
  const [actionError, setActionError] = useState('')
  const load = useCallback(() => insuranceRepository.list().then(setPolicies).catch((reason: unknown) => {
    setLoadError(`Could not load Insurance. ${errorMessage(reason)} Saved records have not been cleared.`)
  }).finally(() => setLoading(false)), [])
  useEffect(() => { void load() }, [load])
  function reload() {
    setActionError('')
    setLoading(true)
    setLoadError('')
    void load()
  }
  function open(next: Editor) {
    setActionError('')
    setEditor(next)
  }
  async function save(input: InsuranceInput) {
    if (busy) return
    setBusy(true)
    try {
      const saved = await insuranceRepository.save(input, editor?.policy)
      setPolicies((current) => [...current.filter((policy) => policy.id !== saved.id), saved].sort((a, b) => a.name.localeCompare(b.name)))
      setEditor(null)
      onTransactionsChanged()
    } finally { setBusy(false) }
  }
  async function removePayment() {
    if (busy || editor?.kind !== 'removePayment') return
    setActionError('')
    try {
      await save({ ...editor.policy, payments: editor.policy.payments.filter((payment) => payment.id !== editor.payment.id) })
    } catch (reason) { setActionError(`Not removed. ${errorMessage(reason)}`) }
  }
  return <section className="equity-workspace insurance-workspace" aria-labelledby="insurance-title">
    <div className="welcome"><div className="page-heading-content">
      <div className="page-heading">
        <div className="insurance-title-info"><h1 id="insurance-title">Your policies</h1>
          <InfoDisclosure className="compact-info"><summary>About Insurance</summary>
            <div className="info-content">
              <p>Car, health, term, and any other insurance use the same annual-premium workflow. All premium payments are expenses, never investments.</p>
              <p>Record actual payments yourself; due dates do not create expenses automatically. Renewals are annual estimates, not coverage or bank confirmation.</p>
              <p>Monthly Outlook includes the full unpaid premium in its renewal month and excludes linked insurance payments from the historical expense average.
                Do not also record the same premium as a general expense or card payment.</p>
            </div>
          </InfoDisclosure>
        </div>
        <ReloadButton label="Reload insurance" disabled={loading || busy || editor !== null} onClick={reload} />
        <button className="primary" disabled={loading || !!loadError || busy || editor !== null}
          onClick={() => open({ kind: 'policy' })}>Add policy</button>
      </div>
    </div></div>
    <InsuranceReminders revision={policies} />
    {loading ? <p role="status">Opening insurance...</p> : loadError ? <p className="error" role="alert">{loadError}</p> : <>
      {policies.length === 0 && <p>No policies yet. Add car, health, term, or any other annual insurance.</p>}
      {policies.map((policy) => {
        const pending = insuranceRenewals(policy, policy.first_due_date, '9999-12-31')
        const next = pending[0]
        return <section className="insurance-policy" key={policy.id} aria-label={policy.name}>
          <div className="insurance-policy-row">
            <strong className="insurance-policy-name">{policy.name}</strong><span>-</span>
            <strong>{formatCompactRupees(policy.annual_premium_paise)}</strong>
            <div className="insurance-policy-actions">
            <button className="text-button insurance-icon-button" aria-label={`Edit policy ${policy.name}`}
              title={`Edit ${policy.name}`} onClick={() => open({ kind: 'policy', policy })}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5 4 4M4 20l4-1L20 7a2.8 2.8 0 0 0-4-4L4 15z" /></svg>
            </button>
            <button className="text-button insurance-icon-button" disabled={!next} aria-label={`Record premium for ${policy.name}`}
              title={`Record payment for ${policy.name}`} onClick={() => open({ kind: 'payment', policy })}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2" /><path d="M3 9h18m-9 3v4m-2-2h4" /></svg>
            </button>
          </div></div>
          {policy.payments.length > 0 && <details><summary>Premium payment history</summary>
            <ul className="insurance-payments">{[...policy.payments].sort((a, b) => b.payment_date.localeCompare(a.payment_date)).map((payment) => <li key={payment.id}>
              <div><strong>{formatMoney(payment.amount_paise)}</strong> - {formatDate(payment.payment_date)}
                <small>Renewal: {formatDate(payment.due_date)}</small></div>
              <div className="loan-actions">
                <button className="text-button" aria-label={`Edit premium for ${policy.name} due ${payment.due_date}`}
                  onClick={() => open({ kind: 'payment', policy, payment })}>Edit</button>
                <button className="text-button danger" aria-label={`Delete premium for ${policy.name} due ${payment.due_date}`}
                  onClick={() => open({ kind: 'removePayment', policy, payment })}>Delete</button>
              </div>
            </li>)}</ul>
          </details>}
        </section>
      })}
    </>}
    {editor && <LoanDialog busy={busy} onCancel={() => setEditor(null)} title={editor.kind === 'policy'
      ? editor.policy ? 'Edit insurance policy' : 'Add insurance policy' : editor.kind === 'payment'
        ? editor.payment ? 'Edit premium payment' : 'Record premium payment' : 'Delete premium payment?'}>
      {editor.kind === 'policy' ? <PolicyForm policy={editor.policy} busy={busy} onSave={save} />
        : editor.kind === 'payment' ? <PaymentForm policy={editor.policy} payment={editor.payment} busy={busy} onSave={save} />
          : <>
            <p>This permanently removes this premium payment and its linked expense. Its renewal will appear unpaid again.</p>
            {actionError && <p className="error" role="alert">{actionError}</p>}
            <button className="delete-button" disabled={busy} onClick={() => void removePayment()}>{busy ? 'Deleting...' : 'Delete permanently'}</button>
          </>}
    </LoanDialog>}
  </section>
}
