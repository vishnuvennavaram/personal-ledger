import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { InsuranceInput, InsurancePayment, InsurancePolicy } from '../../types/insurance'
import { createId, insuranceRepository } from '../../lib/db'
import { insuranceRenewals } from '../../lib/insurance'
import { errorMessage } from '../../lib/errors'
import { useSyncRefresh } from '../../lib/useSyncRefresh'
import { formatDate, todayLocal } from '../../lib/ledger'
import { amountForInput, formatMoney, parseAmount } from '../../lib/money'
import { AmountInput } from '../../components/AmountInput'
import { RecordTile } from '../../components/RecordTile'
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
  const [policyNumber, setPolicyNumber] = useState(policy?.policy_number ?? '')
  const [insurer, setInsurer] = useState(policy?.insurer ?? '')
  const [premium, setPremium] = useState(policy ? amountForInput(policy.annual_premium_paise) : '')
  const [first, setFirst] = useState(policy?.first_due_date ?? '')
  const [error, setError] = useState('')
  async function submit(event: FormEvent) {
    event.preventDefault()
    setError('')
    try {
      await onSave({
        name, policy_number: policyNumber, insurer, annual_premium_paise: parseAmount(premium),
        first_due_date: first, last_due_date: policy?.last_due_date ?? null, payments: policy?.payments ?? [],
      })
    } catch (reason) { setError(`Not saved. ${errorMessage(reason)} Your entries are still here.`) }
  }
  return <form noValidate onSubmit={(event) => void submit(event)}>
    <fieldset disabled={busy}>
      <label htmlFor="insurance-name">Policy name</label>
      <input id="insurance-name" value={name} maxLength={100} placeholder="Car, health, term, or any insurance"
        onChange={(event) => setName(event.target.value)} />
      <label htmlFor="insurance-policy-number">Policy number (optional)</label>
      <input id="insurance-policy-number" value={policyNumber} maxLength={100}
        onChange={(event) => setPolicyNumber(event.target.value)} />
      <label htmlFor="insurance-insurer">Insurer (optional)</label>
      <input id="insurance-insurer" value={insurer} maxLength={100} onChange={(event) => setInsurer(event.target.value)} />
      <label htmlFor="insurance-premium">Annual premium (INR)</label>
      <AmountInput id="insurance-premium" inputMode="decimal" value={premium} onChange={(event) => setPremium(event.target.value)} />
      <label htmlFor="insurance-first">Next renewal date</label>
      <input id="insurance-first" type="date" min="1000-01-01" max="9999-12-31" value={first} onChange={(event) => setFirst(event.target.value)} />
      {error && <p className="error" role="alert">{error}</p>}
      <button className="primary full-width" type="submit">{busy ? 'Saving...' : 'Save policy'}</button>
    </fieldset>
  </form>
}

function PaymentForm({ policy, payment, busy, onSave }: {
  policy: InsurancePolicy; payment?: InsurancePayment; busy: boolean; onSave: (input: InsuranceInput) => Promise<void>
}) {
  const today = todayLocal()
  const [year, month] = today.slice(0, 7).split('-').map(Number)
  const lastCurrentMonth = `${today.slice(0, 7)}-${new Date(Date.UTC(year, month, 0)).getUTCDate()}`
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
      <label htmlFor="insurance-payment-due">Next renewal date</label>
      <input id="insurance-payment-due" type="date" min={policy.first_due_date}
        max={payment && payment.due_date > lastCurrentMonth ? payment.due_date
          : policy.last_due_date && policy.last_due_date < lastCurrentMonth ? policy.last_due_date : lastCurrentMonth}
        value={due} onChange={(event) => setDue(event.target.value)} />
      <label htmlFor="insurance-payment-date">Actual payment date</label>
      <input id="insurance-payment-date" type="date" min="1000-01-01" max={today} value={date} onChange={(event) => setDate(event.target.value)} />
      <label htmlFor="insurance-payment-amount">Premium paid (INR)</label>
      <AmountInput id="insurance-payment-amount" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} />
      <p className="form-note">One full payment per annual renewal, recorded as an Insurance expense on the actual payment date.
        Payments can be recorded from the renewal month onward. Do not also enter this premium in Transactions or Credit Cards.</p>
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
  const [copyNotice, setCopyNotice] = useState('')
  const [copyError, setCopyError] = useState('')
  const [editPolicyOpen, setEditPolicyOpen] = useState(false)
  const [editPolicyId, setEditPolicyId] = useState('')
  const [deletePolicyOpen, setDeletePolicyOpen] = useState(false)
  const [deletePolicyId, setDeletePolicyId] = useState('')
  const load = useCallback(() => insuranceRepository.list().then(setPolicies).catch((reason: unknown) => {
    setLoadError(`Could not load Insurance. ${errorMessage(reason)} Saved records have not been cleared.`)
  }).finally(() => setLoading(false)), [])
  useEffect(() => { void load() }, [load])
  const refreshAfterSync = useCallback(() => { void load() }, [load])
  useSyncRefresh(refreshAfterSync)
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
  async function copyPolicyNumber(policy: InsurancePolicy) {
    setCopyNotice('')
    setCopyError('')
    if (!policy.policy_number) return
    try {
      await navigator.clipboard.writeText(policy.policy_number)
      setCopyNotice(`Policy number for ${policy.name} copied.`)
    } catch (reason) {
      setCopyError(`Could not copy the policy number. ${errorMessage(reason)}`)
    }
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
  async function removePolicy() {
    const policy = policies.find((item) => item.id === deletePolicyId)
    if (busy || !policy) return
    setBusy(true)
    setActionError('')
    try {
      await insuranceRepository.remove(policy)
      setPolicies((current) => current.filter((item) => item.id !== policy.id))
      setDeletePolicyId('')
      setDeletePolicyOpen(false)
      onTransactionsChanged()
    } catch (reason) { setActionError(`Not deleted. ${errorMessage(reason)}`) }
    finally { setBusy(false) }
  }
  return <section className="equity-workspace insurance-workspace" aria-labelledby="insurance-title">
    <div className="welcome insurance-heading">
      <div className="page-heading-content">
        <h1 id="insurance-title">Your policies</h1>
        <p className="insurance-category-note">Car · Bike · Health · Term · LIC · NPS · Insurance</p>
      </div>
    </div>
    <div className="insurance-heading-actions" role="group" aria-label="Policy management actions">
      <button className="primary" disabled={loading || !!loadError || busy || editor !== null}
        onClick={() => open({ kind: 'policy' })}>Add</button>
      <button className="secondary" disabled={loading || !!loadError || busy || !policies.length || editor !== null}
        onClick={() => { setActionError(''); setEditPolicyId(''); setEditPolicyOpen(true) }}>Edit</button>
      <button className="secondary record-delete-trigger" disabled={loading || !!loadError || busy || !policies.length || editor !== null}
        onClick={() => { setActionError(''); setDeletePolicyId(''); setDeletePolicyOpen(true) }}>Delete</button>
    </div>
    {copyNotice && <p className="notice" role="status">{copyNotice}</p>}
    {copyError && <p className="error" role="alert">{copyError}</p>}
    {loading ? <p role="status">Opening insurance...</p> : loadError ? <p className="error" role="alert">
      {loadError} <button className="text-button" onClick={reload}>Retry loading</button>
    </p> : <>
      {policies.length === 0 && <p>No policies yet. Add car, health, term, or any other annual insurance.</p>}
      {!!policies.length && <div className="record-tile-list" aria-label="Insurance policies">
        {policies.map((policy) => {
          const next = insuranceRenewals(policy, policy.first_due_date, '9999-12-31')[0]
          return <RecordTile key={policy.id} className="insurance-record-tile" title={policy.name}
            amountLabel="Annual premium" amount={formatMoney(policy.annual_premium_paise)}
            actions={<>
              <button className="primary record-pay-button" disabled={!next || next.date.slice(0, 7) > todayLocal().slice(0, 7)}
                aria-label={`Pay premium for ${policy.name}`} onClick={() => open({ kind: 'payment', policy })}>Pay</button>
            </>}
            metadata={<>
              <div className="record-tile-metadata-item"><span>Insurer:</span><strong>{policy.insurer || 'Not provided'}</strong></div>
            </>}
            details={<>
              <div className="record-tile-detail"><span>Next renewal</span><strong>{next ? formatDate(next.date) : 'No unpaid renewal'}</strong></div>
              {next && next.date.slice(0, 7) > todayLocal().slice(0, 7)
                && <p className="form-note">Payment opens in the renewal month.</p>}
              <div className="record-tile-detail"><span className="insurance-policy-number-label">Policy No
                {policy.policy_number && <button className="text-button insurance-copy-button" aria-label={`Copy policy number for ${policy.name}`}
                  title="Copy policy number" onClick={() => void copyPolicyNumber(policy)}>
                  <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3" /></svg>
                </button>}
              </span><strong>{policy.policy_number || '—'}</strong></div>
            </>} />
        })}
      </div>}
      {policies.map((policy) => policy.payments.length > 0 && <details key={`${policy.id}-history`} className="insurance-history">
        <summary>Premium payment history · {policy.name}</summary>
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
      </details>)}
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
    {deletePolicyOpen && <LoanDialog title="Delete insurance policy?" busy={busy} onCancel={() => setDeletePolicyOpen(false)}
      className="insurance-delete-dialog">
      <label htmlFor="delete-policy">Choose policy</label>
      <select id="delete-policy" className="insurance-delete-policy-select" value={deletePolicyId}
        onChange={(event) => setDeletePolicyId(event.target.value)}>
        <option value="">Select a policy</option>
        {policies.map((policy) => <option key={policy.id} value={policy.id}>{policy.name}</option>)}
      </select>
      {deletePolicyId && <div className="insurance-delete-warning" role="note">
        <strong>This action cannot be undone</strong>
        <span>The policy, its premium history, and linked insurance expenses will be permanently deleted.</span>
      </div>}
      {actionError && <p className="error" role="alert">{actionError}</p>}
      <button className="delete-button" disabled={busy || !deletePolicyId} onClick={() => void removePolicy()}>
        {busy ? 'Deleting...' : 'Delete permanently'}
      </button>
    </LoanDialog>}
    {editPolicyOpen && <LoanDialog title="Edit insurance policy" busy={busy} onCancel={() => setEditPolicyOpen(false)}
      className="record-select-dialog">
      <label htmlFor="edit-policy">Choose policy</label>
      <select id="edit-policy" className="record-select-item" value={editPolicyId}
        onChange={(event) => setEditPolicyId(event.target.value)}>
        <option value="">Select a policy</option>
        {policies.map((policy) => <option key={policy.id} value={policy.id}>{policy.name}</option>)}
      </select>
      <button className="primary full-width" disabled={!editPolicyId} onClick={() => {
        const policy = policies.find((item) => item.id === editPolicyId)
        if (!policy) return
        setEditPolicyOpen(false)
        open({ kind: 'policy', policy })
      }}>Edit selected policy</button>
    </LoanDialog>}
  </section>
}
