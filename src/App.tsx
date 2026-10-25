import { useCallback, useEffect, useRef, useState } from 'react'
import type { Transaction, TransactionFilters, TransactionInput } from './types/transaction'
import { ledgerRepository } from './lib/db'
import { calculateSummary, filterTransactions, todayLocal } from './lib/ledger'
import { formatMoney } from './lib/money'
import { errorMessage } from './lib/errors'
import { TransactionForm } from './features/transactions/TransactionForm'
import { TransactionHistory } from './features/transactions/TransactionHistory'
import { LendingWorkspace } from './features/loans/LendingWorkspace'
import './App.css'

function App() {
  const [workspace, setWorkspace] = useState<'general' | 'loans'>('general')
  const [transactions, setTransactions] = useState<Transaction[]>([])
  const [loading, setLoading] = useState(true)
  const [storageError, setStorageError] = useState('')
  const [notice, setNotice] = useState('')
  const [online, setOnline] = useState(navigator.onLine)
  const [filters, setFilters] = useState<TransactionFilters>({ month: todayLocal().slice(0, 7), category: '', type: '' })
  const [summaryMonth, setSummaryMonth] = useState(todayLocal().slice(0, 7))
  const [editor, setEditor] = useState<Transaction | 'new' | null>(null)
  const [pendingDelete, setPendingDelete] = useState<Transaction | null>(null)
  const [busy, setBusy] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const deleteDialog = useRef<HTMLDialogElement>(null)

  const load = useCallback(() => ledgerRepository.list()
    .then(setTransactions, (reason: unknown) => {
      setStorageError(`Could not load your ledger. ${errorMessage(reason)} Your saved data has not been cleared.`)
    })
    .finally(() => {
      setLoading(false)
    }), [])

  function reload() {
    setLoading(true)
    setStorageError('')
    void load()
  }

  useEffect(() => {
    void load()
    const updateOnline = () => setOnline(navigator.onLine)
    const blocked = () => setStorageError('Storage is blocked by another tab. Close other ledger tabs, then reload.')
    window.addEventListener('online', updateOnline)
    window.addEventListener('offline', updateOnline)
    window.addEventListener('ledger-storage-blocked', blocked)
    return () => {
      window.removeEventListener('online', updateOnline)
      window.removeEventListener('offline', updateOnline)
      window.removeEventListener('ledger-storage-blocked', blocked)
    }
  }, [load])

  useEffect(() => {
    if (editor !== null) dialog.current?.showModal()
    else dialog.current?.close()
  }, [editor])

  useEffect(() => {
    if (pendingDelete) deleteDialog.current?.showModal()
    else deleteDialog.current?.close()
  }, [pendingDelete])

  async function save(input: TransactionInput) {
    const saved = editor && editor !== 'new'
      ? await ledgerRepository.update(editor, input)
      : await ledgerRepository.add(input)
    setTransactions((current) => [...current.filter((item) => item.id !== saved.id), saved])
    setNotice('Transaction saved to this browser.')
    setEditor(null)
  }

  async function remove() {
    if (!pendingDelete || busy) return
    setBusy(true)
    setDeleteError('')
    try {
      await ledgerRepository.remove(pendingDelete)
      setTransactions((current) => current.filter((item) => item.id !== pendingDelete.id))
      setNotice('Transaction deleted from this browser.')
      setPendingDelete(null)
    } catch (reason) {
      setDeleteError(`Not deleted. ${errorMessage(reason)}`)
    } finally {
      setBusy(false)
    }
  }

  const summary = calculateSummary(transactions, summaryMonth)
  const categories = [...new Set(transactions.map((item) => item.category))].sort()
  const disabled = busy || loading || !!storageError

  return (
    <div className="app-shell">
      <header className="app-header">
        <a className="brand" href="./" aria-label="Personal Ledger home">
          <img src="/ledger.svg" width="42" height="42" alt="" />
          <span>Personal Ledger<small>A little clarity, every day.</small></span>
        </a>
        <span className="local-badge"><span aria-hidden="true" />Local-only ledger</span>
      </header>

      <main>
        <nav className="workspace-nav" aria-label="Ledger sections">
          <button aria-pressed={workspace === 'general'} onClick={() => setWorkspace('general')}>General transactions</button>
          <button aria-pressed={workspace === 'loans'} onClick={() => setWorkspace('loans')}>Lending &amp; Borrowing</button>
        </nav>
        {workspace === 'general' && (
        <section className="welcome">
          <div>
            <p className="eyebrow">MAKE ROOM FOR PEACE OF MIND</p>
            <h1>Your money, made simple.</h1>
            <p>A clear picture of what comes in and what goes out.</p>
          </div>
          <button className="primary add-button" disabled={disabled} onClick={() => { setNotice(''); setEditor('new') }}>
            <span aria-hidden="true">+</span> Add transaction
          </button>
        </section>
        )}

        <aside className="storage-note">
          <strong>On this device, in this browser.</strong> No login, cloud backup, or sync yet.
          Avoid private browsing and do not clear site data. Use test records until backup is available.
          {!online && <span className="offline-label">You appear offline. Saving works while this page stays open; offline reopening is not available yet.</span>}
        </aside>

        {workspace === 'loans' ? <LendingWorkspace /> : <>
        {storageError && <div className="error" role="alert">{storageError} <button className="text-button" onClick={reload}>Retry loading</button></div>}
        {notice && <p className="notice" role="status">{notice}</p>}
        {loading ? <p className="loading" role="status">Opening your local ledger...</p> : !storageError && (
          <>
            <div className="overview-heading">
              <h2>Overview</h2>
              <label className="summary-month">Summary month
                <input aria-label="Summary month" type="month" min="1000-01" max="9999-12" value={summaryMonth}
                  onChange={(event) => { if (event.target.value) setSummaryMonth(event.target.value) }} />
              </label>
            </div>
            <section className="summary-grid" aria-label="Ledger totals">
              <article className="summary-card balance">
                <p>Current balance</p><strong>{formatMoney(summary.balance)}</strong>
                <span>All recorded income minus expenses</span>
              </article>
              <article className="summary-card">
                <p><span className="summary-symbol income" aria-hidden="true">+</span> Monthly income</p>
                <strong className="income">{formatMoney(summary.income)}</strong>
                <span>For the selected summary month</span>
              </article>
              <article className="summary-card">
                <p><span className="summary-symbol expense" aria-hidden="true">-</span> Monthly expenses</p>
                <strong>{formatMoney(summary.expenses)}</strong>
                <span>For the selected summary month</span>
              </article>
            </section>
            <TransactionHistory transactions={filterTransactions(transactions, filters)} totalCount={transactions.length}
              filters={filters} categories={categories} disabled={disabled} onFilter={setFilters}
              onEdit={(transaction) => { setNotice(''); setEditor(transaction) }}
              onDelete={(transaction) => { setDeleteError(''); setPendingDelete(transaction) }}
              onAdd={() => setEditor('new')} />
            <div className="ledger-footer">
              <p>History filters do not change the overview totals.</p>
              <button className="text-button" disabled={busy || editor !== null || !!pendingDelete} onClick={reload}>Reload ledger</button>
            </div>
          </>
        )}
        </>}
      </main>
      <footer className="app-footer">A simpler way to keep track. <span>Local-first &middot; No cloud backup yet</span></footer>

      <dialog ref={dialog} className="editor-dialog" aria-labelledby="form-title"
        onCancel={(event) => { event.preventDefault(); if (!busy) setEditor(null) }}>
        {editor !== null && <TransactionForm key={editor === 'new' ? 'new' : editor.id}
          transaction={editor === 'new' ? undefined : editor} onSave={save}
          onCancel={() => setEditor(null)} onBusy={setBusy} />}
      </dialog>
      <dialog ref={deleteDialog} className="delete-dialog" aria-labelledby="delete-title"
        onCancel={(event) => { event.preventDefault(); if (!busy) setPendingDelete(null) }}>
        <h2 id="delete-title">Delete this transaction?</h2>
        <p className="delete-description">{pendingDelete?.description}</p>
        <p>This permanently removes the record from this browser. There is no undo or cloud backup yet.</p>
        {deleteError && <p className="error" role="alert">{deleteError}</p>}
        <div className="dialog-actions">
          <button className="secondary" disabled={busy} onClick={() => setPendingDelete(null)}>Keep transaction</button>
          <button className="delete-button" disabled={busy} onClick={() => void remove()}>{busy ? 'Deleting...' : 'Delete permanently'}</button>
        </div>
      </dialog>
    </div>
  )
}

export default App
