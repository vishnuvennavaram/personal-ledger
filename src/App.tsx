import { useCallback, useEffect, useRef, useState } from 'react'
import type { Transaction, TransactionFilters, TransactionInput } from './types/transaction'
import { equitySipRepository, ledgerRepository } from './lib/db'
import { filterTransactions } from './lib/ledger'
import { errorMessage } from './lib/errors'
import { TransactionForm } from './features/transactions/TransactionForm'
import { TransactionHistory } from './features/transactions/TransactionHistory'
import { LendingWorkspace } from './features/loans/LendingWorkspace'
import { CardWorkspace } from './features/cards/CardWorkspace'
import { EquitySipWorkspace } from './features/equity/EquitySipWorkspace'
import { MonthlyOutlook } from './features/equity/MonthlyOutlook'
import { HomeLoanWorkspace } from './features/homeLoan/HomeLoanWorkspace'
import { ChitWorkspace } from './features/chits/ChitWorkspace'
import { InsuranceWorkspace } from './features/insurance/InsuranceWorkspace'
import { BackupRestore } from './components/BackupRestore'
import { InviteAdmin } from './components/InviteAdmin'
import type { Account, LedgerAuth } from './lib/auth'
import { useOutsideDismiss } from './lib/useOutsideDismiss'
import './App.css'

interface AppProps {
  auth?: LedgerAuth
  account?: Account
}

function App({ auth, account }: AppProps) {
  const [workspace, setWorkspace] = useState<'general' | 'loans' | 'cards' | 'equity' | 'outlook' | 'home' | 'chits' | 'insurance' | 'admin'>('outlook')
  const [transactions, setTransactions] = useState<Transaction[]>([])
  const [loading, setLoading] = useState(true)
  const [storageError, setStorageError] = useState('')
  const [notice, setNotice] = useState('')
  const [online, setOnline] = useState(navigator.onLine)
  const [filters, setFilters] = useState<TransactionFilters>({ startMonth: '', endMonth: '', category: '', type: '' })
  const [editor, setEditor] = useState<Transaction | 'new' | null>(null)
  const [pendingDelete, setPendingDelete] = useState<Transaction | null>(null)
  const [busy, setBusy] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const deleteDialog = useRef<HTMLDialogElement>(null)
  useOutsideDismiss(dialog, () => setEditor(null), busy)
  useOutsideDismiss(deleteDialog, () => setPendingDelete(null), busy)

  const load = useCallback(() => equitySipRepository.list().then(() => ledgerRepository.list())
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

  const categories = [...new Set(transactions.map((item) => item.category))].sort()
  const disabled = busy || loading || !!storageError

  return (
    <div className="app-shell">
      <main>
        <BackupRestore onRestored={() => window.location.reload()} />
        <nav className="workspace-nav" aria-label="Ledger sections">
          <button aria-pressed={workspace === 'outlook'} onClick={() => setWorkspace('outlook')}>Monthly Outlook</button>
          <button aria-pressed={workspace === 'equity'} onClick={() => setWorkspace('equity')}>SIP</button>
          <button aria-label="Credit Cards" title="Credit Cards" aria-pressed={workspace === 'cards'} onClick={() => setWorkspace('cards')}>CC</button>
          <button aria-pressed={workspace === 'chits'} onClick={() => setWorkspace('chits')}>Chits</button>
          <button aria-pressed={workspace === 'home'} onClick={() => setWorkspace('home')}>Loans</button>
          <button aria-pressed={workspace === 'loans'} onClick={() => setWorkspace('loans')}>P2P</button>
          <button aria-pressed={workspace === 'insurance'} onClick={() => setWorkspace('insurance')}>Insurance</button>
          <button aria-pressed={workspace === 'general'} onClick={() => setWorkspace('general')}>Transactions</button>
          {auth && account && <button aria-pressed={workspace === 'admin'} onClick={() => setWorkspace('admin')}>Admin</button>}
        </nav>
        {workspace === 'general' && (
        <section className="welcome">
          <div className="page-heading-content">
            <div className="page-heading"><h1>Transactions</h1></div>
          </div>
          <button className="primary add-button" disabled={disabled} onClick={() => { setNotice(''); setEditor('new') }}>
            <span aria-hidden="true">+</span> Add transaction
          </button>
        </section>
        )}

        {!online && <aside className="storage-note offline-label">You appear offline. This page and its saved records remain available. Offline reopening works after the app has loaded online at least once.</aside>}

        {workspace === 'admin' && auth && account ? <section className="admin-workspace" aria-labelledby="admin-title">
          <div className="welcome"><h1 id="admin-title">Admin</h1></div>
          <InviteAdmin auth={auth} email={account.email} />
          <p className="storage-note">Hard reset of another user&apos;s data is unavailable here. It requires a server-side, administrator-authorized operation; this browser cannot safely target or delete another account&apos;s records.</p>
        </section> : workspace === 'loans' ? <LendingWorkspace onTransactionsChanged={() => void load()} /> : workspace === 'cards' ? <CardWorkspace onChanged={reload} />
          : workspace === 'equity' ? <EquitySipWorkspace onTransactionsChanged={() => void load()} />
            : workspace === 'home' ? <HomeLoanWorkspace onTransactionsChanged={load} />
              : workspace === 'chits' ? <ChitWorkspace onTransactionsChanged={load} />
              : workspace === 'insurance' ? <InsuranceWorkspace onTransactionsChanged={load} />
              : workspace === 'outlook' ? <MonthlyOutlook /> : <>
        {storageError && <div className="error" role="alert">{storageError} <button className="text-button" onClick={reload}>Retry loading</button></div>}
        {notice && <p className="notice" role="status">{notice}</p>}
        {loading ? <p className="loading" role="status">Opening your local ledger...</p> : !storageError && (
          <>
            <TransactionHistory transactions={filterTransactions(transactions, filters)} totalCount={transactions.length}
              filters={filters} categories={categories} disabled={disabled} onFilter={setFilters}
              onEdit={(transaction) => { setNotice(''); setEditor(transaction) }}
              onDelete={(transaction) => { setDeleteError(''); setPendingDelete(transaction) }}
              onAdd={() => setEditor('new')} />
          </>
        )}
        </>}
      </main>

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
