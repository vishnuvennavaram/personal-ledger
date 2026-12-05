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
import { LedgerExport } from './components/LedgerExport'
import { InviteAdmin } from './components/InviteAdmin'
import type { Account, LedgerAuth } from './lib/auth'
import type { AuthGateControls } from './components/AuthGate'
import { useOutsideDismiss } from './lib/useOutsideDismiss'
import { useSyncRefresh } from './lib/useSyncRefresh'
import './App.css'

interface AppProps {
  auth?: LedgerAuth
  account?: Account
  syncControls?: AuthGateControls
  localMode?: {
    enableLogin: () => void
  }
}

function App({ auth, account, syncControls, localMode }: AppProps) {
  const [workspace, setWorkspace] = useState<'general' | 'loans' | 'cards' | 'equity' | 'outlook' | 'home' | 'chits' | 'insurance' | 'admin'>('outlook')
  const [transactions, setTransactions] = useState<Transaction[]>([])
  const [ledgerRevision, setLedgerRevision] = useState(0)
  const [loading, setLoading] = useState(true)
  const [storageError, setStorageError] = useState('')
  const [notice, setNotice] = useState('')
  const [online, setOnline] = useState(navigator.onLine)
  const [filters, setFilters] = useState<TransactionFilters>({ startMonth: '', endMonth: '', category: '', type: '' })
  const [editor, setEditor] = useState<Transaction | 'new' | null>(null)
  const [pendingDelete, setPendingDelete] = useState<Transaction | null>(null)
  const [busy, setBusy] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const [exportOpen, setExportOpen] = useState(false)
  const [adminCheck, setAdminCheck] = useState<{
    accountId?: string
    status: 'checking' | 'allowed' | 'denied' | 'error'
    error: string
  }>(() => ({ accountId: account?.id, status: auth && account ? 'checking' : 'denied', error: '' }))
  const [adminCheckRetry, setAdminCheckRetry] = useState(0)
  const dialog = useRef<HTMLDialogElement>(null)
  const deleteDialog = useRef<HTMLDialogElement>(null)
  const exportDialog = useRef<HTMLDialogElement>(null)
  useOutsideDismiss(dialog, () => setEditor(null), busy)
  useOutsideDismiss(deleteDialog, () => setPendingDelete(null), busy)

  const load = useCallback(() => equitySipRepository.list().then(() => ledgerRepository.list())
    .then((records) => {
      setTransactions(records)
      setLedgerRevision((revision) => revision + 1)
    }, (reason: unknown) => {
      setStorageError(`Could not load your ledger. ${errorMessage(reason)} Your saved data has not been cleared.`)
    })
    .finally(() => {
      setLoading(false)
    }), [])
  const refreshAfterSync = useCallback(() => { void load() }, [load])
  useSyncRefresh(refreshAfterSync)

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
    const openExport = () => {
      setExportOpen(true)
    }
    window.addEventListener('ledger-open-export', openExport)
    return () => window.removeEventListener('ledger-open-export', openExport)
  }, [])

  const accountId = account?.id
  const adminCheckMatchesAccount = !!accountId && adminCheck.accountId === accountId
  const adminAccess = adminCheckMatchesAccount ? adminCheck.status : auth && account ? 'checking' : 'denied'
  const adminAccessError = adminCheckMatchesAccount && adminCheck.status === 'error' ? adminCheck.error : ''

  useEffect(() => {
    if (!auth || !accountId) return
    let active = true
    void auth.isAdmin().then((allowed) => {
      if (active) setAdminCheck({ accountId, status: allowed ? 'allowed' : 'denied', error: '' })
    }).catch((reason: unknown) => {
      if (active) setAdminCheck({ accountId, status: 'error', error: errorMessage(reason) })
    })
    return () => { active = false }
  }, [auth, accountId, adminCheckRetry])

  useEffect(() => {
    if (editor !== null) dialog.current?.showModal()
    else dialog.current?.close()
  }, [editor])

  useEffect(() => {
    if (pendingDelete) deleteDialog.current?.showModal()
    else deleteDialog.current?.close()
  }, [pendingDelete])

  useEffect(() => {
    if (exportOpen && !exportDialog.current?.open) exportDialog.current?.showModal()
    else if (!exportOpen && exportDialog.current?.open) exportDialog.current.close()
  }, [exportOpen])

  async function save(input: TransactionInput) {
    const saved = editor && editor !== 'new'
      ? await ledgerRepository.update(editor, input)
      : await ledgerRepository.add(input)
    setTransactions((current) => [...current.filter((item) => item.id !== saved.id), saved])
    setLedgerRevision((revision) => revision + 1)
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
      setLedgerRevision((revision) => revision + 1)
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
  const visibleWorkspace = workspace === 'admin' && adminAccess !== 'allowed' ? 'outlook' : workspace

  return (
    <div className="app-shell">
      <main>
        {localMode && <div className="local-mode-actions">
          <button className="secondary" onClick={localMode.enableLogin}>Enable login mode</button>
        </div>}
        <dialog ref={exportDialog} className="account-dialog ledger-export-dialog"
          aria-labelledby="ledger-export-title"
          onCancel={(event) => { event.preventDefault(); setExportOpen(false) }}
          onClose={() => setExportOpen(false)}>
          <div className="account-dialog-heading">
            <h2 id="ledger-export-title">Export ledger</h2>
            <button className="text-button" aria-label="Close export options" onClick={() => setExportOpen(false)}>Close</button>
          </div>
          <LedgerExport auth={auth} account={account} />
        </dialog>
        {auth && account && syncControls && (
          <div className="sync-quick-actions">
            <button className="secondary sync-quick-button" aria-pressed={syncControls.syncOverview.autoSync}
              disabled={syncControls.syncOverview.busy && !syncControls.syncOverview.autoSync}
              onClick={() => {
                if (!syncControls.syncOverview.enabled || syncControls.syncOverview.setupPending) {
                  syncControls.openSync()
                  return
                }
                const enable = !syncControls.syncOverview.autoSync
                void syncControls.setAutoSync(enable).then(() => {
                  setNotice(enable
                    ? 'Auto sync is on. Saved changes upload when online; first-time setup stays manual.'
                    : syncControls.syncOverview.busy
                      ? 'Auto sync is off. The current sync may finish, but future saves will wait for manual sync.'
                      : 'Auto sync is off. Pending saves stay on this device until you sync manually.')
                }).catch((reason: unknown) => {
                  setNotice(`Could not change Auto sync. ${errorMessage(reason)}`)
                })
              }}>
              Auto sync: {syncControls.syncOverview.autoSync ? 'On' : 'Off'}
            </button>
            {(!syncControls.syncOverview.enabled || syncControls.syncOverview.setupPending)
              && <span className="sync-quick-note">Complete first-time sync setup to turn it on.</span>}
            {syncControls.syncOverview.pendingOperations > 0
              && (!syncControls.syncOverview.autoSync || !online || syncControls.syncOverview.autoSyncError)
              && <button className="primary sync-quick-button"
              disabled={!online || syncControls.syncOverview.busy}
              onClick={syncControls.openSync}>
              {syncControls.syncOverview.busy ? 'Syncing...'
                : !online ? `${syncControls.syncOverview.pendingOperations} saved locally - offline`
                  : syncControls.syncOverview.autoSyncError
                    ? `Auto sync failed (${syncControls.syncOverview.pendingOperations} pending)`
                    : syncControls.syncOverview.autoSync
                      ? `Auto sync pending (${syncControls.syncOverview.pendingOperations})`
                      : `Sync needed (${syncControls.syncOverview.pendingOperations} pending)`}
            </button>}
            {syncControls.syncOverview.autoSyncError
              && <span className="sync-quick-error" role="alert">Auto sync failed: {syncControls.syncOverview.autoSyncError}</span>}
          </div>
        )}
        <nav className="workspace-nav" aria-label="Ledger sections">
          <button aria-pressed={visibleWorkspace === 'outlook'} onClick={() => setWorkspace('outlook')}>Monthly Outlook</button>
          <button aria-pressed={visibleWorkspace === 'equity'} onClick={() => setWorkspace('equity')}>SIP</button>
          <button aria-label="Credit Cards" title="Credit Cards" aria-pressed={visibleWorkspace === 'cards'} onClick={() => setWorkspace('cards')}>CC</button>
          <button aria-pressed={visibleWorkspace === 'chits'} onClick={() => setWorkspace('chits')}>Chits</button>
          <button aria-pressed={visibleWorkspace === 'home'} onClick={() => setWorkspace('home')}>Loans</button>
          <button aria-pressed={visibleWorkspace === 'loans'} onClick={() => setWorkspace('loans')}>P2P</button>
          <button aria-pressed={visibleWorkspace === 'insurance'} onClick={() => setWorkspace('insurance')}>Insurance</button>
          <button aria-pressed={visibleWorkspace === 'general'} onClick={() => setWorkspace('general')}>Transactions</button>
          {auth && account && adminAccess === 'allowed' && <button aria-pressed={visibleWorkspace === 'admin'} onClick={() => setWorkspace('admin')}>Admin</button>}
        </nav>
        {adminAccess === 'checking' && auth && account && <p role="status">Checking administrator access...</p>}
        {adminAccessError && <p className="error" role="alert">
          Could not verify administrator access. {adminAccessError}{' '}
          <button className="text-button" onClick={() => setAdminCheckRetry((value) => value + 1)}>Retry</button>
        </p>}
        {visibleWorkspace === 'general' && (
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

        {visibleWorkspace === 'admin' && adminAccess === 'allowed' && auth && account ? <section className="admin-workspace" aria-labelledby="admin-title">
          <div className="welcome"><h1 id="admin-title">Admin</h1></div>
          <InviteAdmin auth={auth} adminAccess />
          <p className="storage-note">Hard reset of another user&apos;s data is unavailable here. It requires a server-side, administrator-authorized operation; this browser cannot safely target or delete another account&apos;s records.</p>
        </section> : visibleWorkspace === 'loans' ? <LendingWorkspace onTransactionsChanged={() => void load()} /> : visibleWorkspace === 'cards' ? <CardWorkspace onChanged={reload} />
          : visibleWorkspace === 'equity' ? <EquitySipWorkspace onTransactionsChanged={() => void load()} />
            : visibleWorkspace === 'home' ? <HomeLoanWorkspace onTransactionsChanged={load} />
              : visibleWorkspace === 'chits' ? <ChitWorkspace onTransactionsChanged={load} />
              : visibleWorkspace === 'insurance' ? <InsuranceWorkspace onTransactionsChanged={load} />
              : visibleWorkspace === 'outlook' ? <MonthlyOutlook revision={ledgerRevision}
                onEditRecurringIncome={(transaction) => { setNotice(''); setEditor(transaction) }} /> : <>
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
        {pendingDelete?.chit_id ? <p>This removes the installment payment and marks its month unpaid in Chits. Later payments remain recorded.</p>
          : pendingDelete?.insurance_policy_id ? <p>This removes the premium payment and marks its renewal unpaid in Insurance.</p>
            : <p>This permanently removes the record from this browser. There is no undo.</p>}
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
