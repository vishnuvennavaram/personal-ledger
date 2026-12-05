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

const workspaceNavItems = [
  { id: 'outlook' as const, label: 'Home', accessibleLabel: 'Home', icon: 'M3 11l9-7 9 7M5 10v10h14V10' },
  { id: 'equity' as const, label: 'Investments', accessibleLabel: 'Investments', icon: 'M4 18V6m0 12h16 M7 14l4-4 3 2 4-6' },
  { id: 'cards' as const, label: 'Cards', accessibleLabel: 'Cards', icon: 'M3 5h18v14H3z M3 10h18 M7 15h4' },
  { id: 'chits' as const, label: 'Chit', accessibleLabel: 'Chit', icon: 'M12 3 4 7v10l8 4 8-4V7z M4 7l8 4 8-4 M12 11v10' },
  { id: 'home' as const, label: 'Loans', accessibleLabel: 'Loans', icon: 'M3 11l9-7 9 7M5 10v10h14V10 M9 20v-6h6v6' },
  { id: 'loans' as const, label: 'Lending', accessibleLabel: 'Lending', icon: 'M8 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8m8 0a4 4 0 1 0 0-8 4 4 0 0 0 0 8M2 20a6 6 0 0 1 12 0m-2 0a6 6 0 0 1 12 0' },
  { id: 'insurance' as const, label: 'Insurance', accessibleLabel: 'Insurance', icon: 'M12 3l8 3v6c0 5-3.4 8-8 9-4.6-1-8-4-8-9V6z M9 12l2 2 4-4' },
  { id: 'general' as const, label: 'Activity', accessibleLabel: 'Activity', icon: 'M5 4h14v16H5z M8 8h8M8 12h8M8 16h5' },
] as const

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
  const [moreOpen, setMoreOpen] = useState(false)
  const [homeLoanKind, setHomeLoanKind] = useState<'primary' | 'personal'>('primary')
  const [adminCheck, setAdminCheck] = useState<{
    accountId?: string
    status: 'checking' | 'allowed' | 'denied' | 'error'
    error: string
  }>(() => ({ accountId: account?.id, status: auth && account ? 'checking' : 'denied', error: '' }))
  const [adminCheckRetry, setAdminCheckRetry] = useState(0)
  const dialog = useRef<HTMLDialogElement>(null)
  const deleteDialog = useRef<HTMLDialogElement>(null)
  const exportDialog = useRef<HTMLDialogElement>(null)
  const moreDialog = useRef<HTMLDialogElement>(null)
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

  useEffect(() => {
    const openAdmin = () => setWorkspace('admin')
    window.addEventListener('ledger-open-admin', openAdmin)
    return () => window.removeEventListener('ledger-open-admin', openAdmin)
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

  useEffect(() => {
    if (moreOpen && !moreDialog.current?.open) moreDialog.current?.showModal()
    else if (!moreOpen && moreDialog.current?.open) moreDialog.current.close()
  }, [moreOpen])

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
        <dialog ref={moreDialog} className="more-menu-dialog" aria-labelledby="more-menu-title"
          onCancel={(event) => { event.preventDefault(); setMoreOpen(false) }}
          onClose={() => setMoreOpen(false)}>
          <div className="more-menu-heading">
            <h2 id="more-menu-title">More sections</h2>
            <button className="text-button" aria-label="Close more sections" onClick={() => setMoreOpen(false)}>Close</button>
          </div>
          <div className="more-menu-grid">
            {workspaceNavItems.filter((item) => !['outlook', 'equity', 'cards', 'chits'].includes(item.id)).map((item) => (
              <button key={item.id} className="more-menu-item"
                aria-label={item.accessibleLabel} aria-pressed={visibleWorkspace === item.id}
                onClick={() => { setWorkspace(item.id); setMoreOpen(false) }}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d={item.icon} /></svg>
                <span>{item.label}</span>
              </button>
            ))}
          </div>
        </dialog>
        {auth && account && syncControls && (
          <div className="sync-quick-actions">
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
          {workspaceNavItems.map((item) => (
            <button key={item.id} className="workspace-nav-item"
              data-mobile-primary={['outlook', 'equity', 'cards', 'chits'].includes(item.id) ? 'true' : 'false'}
              aria-label={item.accessibleLabel} title={item.accessibleLabel}
              aria-current={visibleWorkspace === item.id ? 'page' : undefined}
              aria-pressed={visibleWorkspace === item.id}
              onClick={() => setWorkspace(item.id)}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d={item.icon} /></svg>
              <span>{item.label}</span>
            </button>
          ))}
          <button className="workspace-nav-item more-menu-button" aria-label="More sections"
            aria-expanded={moreOpen} onClick={() => setMoreOpen(true)}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></svg>
            <span className="more-menu-label">More</span>
          </button>
        </nav>
        {adminAccess === 'checking' && auth && account && <p role="status">Checking administrator access...</p>}
        {adminAccessError && <p className="error" role="alert">
          Could not verify administrator access. {adminAccessError}{' '}
          <button className="text-button" onClick={() => setAdminCheckRetry((value) => value + 1)}>Retry</button>
        </p>}
        {visibleWorkspace === 'general' && (
        <section className="welcome">
          <div className="page-heading-content">
            <div className="page-heading"><h1>Activity</h1></div>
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
            : visibleWorkspace === 'home' ? <HomeLoanWorkspace key={homeLoanKind} initialKind={homeLoanKind} onTransactionsChanged={load} />
              : visibleWorkspace === 'chits' ? <ChitWorkspace onTransactionsChanged={load} />
              : visibleWorkspace === 'insurance' ? <InsuranceWorkspace onTransactionsChanged={load} />
              : visibleWorkspace === 'outlook' ? <MonthlyOutlook revision={ledgerRevision}
                onEditRecurringIncome={(transaction) => { setNotice(''); setEditor(transaction) }}
                onNavigateTo={(workspace, target) => {
                  setHomeLoanKind(target === 'personal-loan' ? 'personal' : 'primary')
                  setWorkspace(workspace)
                }} /> : <>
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
