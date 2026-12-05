import { deleteDB } from 'idb'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { DATABASE_NAME, ledgerRepository } from './lib/db'
import type { Account, LedgerAuth } from './lib/auth'
import { exampleInput } from './test/fixtures'
import { todayLocal } from './lib/ledger'
import { LEDGER_SYNC_APPLIED_EVENT } from './lib/useSyncRefresh'

beforeEach(async () => { await deleteDB(DATABASE_NAME) })
afterEach(async () => {
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
  await deleteDB(DATABASE_NAME)
})

async function openForm() {
  const user = userEvent.setup()
  await user.click(await screen.findByRole('button', { name: 'Transactions' }))
  await screen.findByText('A fresh start for your finances')
  await user.click(screen.getByRole('button', { name: 'Add transaction' }))
  await user.type(screen.getByLabelText('Amount (INR)'), '125.50')
  await user.type(screen.getByLabelText('Description (optional)'), 'Groceries')
  await user.selectOptions(screen.getByRole('combobox', { name: 'Category' }), 'Food & groceries')
  return user
}

describe('ledger interface', () => {
  it('shows Enable login mode only for the local-mode app', async () => {
    const enableLogin = vi.fn()
    const { rerender } = render(<App />)
    expect(screen.queryByRole('button', { name: 'Enable login mode' })).not.toBeInTheDocument()

    rerender(<App localMode={{ enableLogin }} />)
    await userEvent.click(screen.getByRole('button', { name: 'Enable login mode' }))
    expect(enableLogin).toHaveBeenCalledOnce()
  })

  it('orders the sections as requested and labels the ledger Transactions', async () => {
    render(<App />)
    const navigation = await screen.findByRole('navigation', { name: 'Ledger sections' })
    expect(within(navigation).getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Monthly Outlook', 'SIP', 'CC', 'Chits', 'Loans', 'P2P', 'Insurance', 'Transactions',
    ])
  })

  it('refreshes the open transaction section after background sync without resetting the screen', async () => {
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Transactions' }))
    await screen.findByText('A fresh start for your finances')
    await ledgerRepository.add({ ...exampleInput, description: 'Synced from cloud' })

    fireEvent(window, new Event(LEDGER_SYNC_APPLIED_EVENT))

    expect(await screen.findByText(/Synced from cloud/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Transactions' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByText('Opening your local ledger...')).not.toBeInTheDocument()
  })

  it('places Admin beside Transactions and keeps hard reset server-authorized', async () => {
    const account: Account = { id: '00000000-0000-4000-8000-000000000001', email: 'admin@example.com' }
    const auth: LedgerAuth = {
      syncToken: vi.fn(async () => 'test-token'),
      deleteMyServerData: vi.fn(async () => {}),
      isAdmin: vi.fn(async () => true),
      listInvites: vi.fn(async () => []),
      setInvite: vi.fn(async () => {}),
      account: vi.fn(async () => account),
      isAllowed: vi.fn(async () => true),
      signIn: vi.fn(async () => {}),
      signOut: vi.fn(async () => {}),
      subscribe: vi.fn(() => () => {}),
    }
    const user = userEvent.setup()
    render(<App auth={auth} account={account} />)
    const navigation = await screen.findByRole('navigation', { name: 'Ledger sections' })
    await within(navigation).findByRole('button', { name: 'Admin' })
    expect(within(navigation).getAllByRole('button').slice(-2).map((button) => button.textContent))
      .toEqual(['Transactions', 'Admin'])
    await user.click(within(navigation).getByRole('button', { name: 'Admin' }))
    expect(await screen.findByRole('button', { name: 'Approve member access' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Revoke member access' })).toBeInTheDocument()
    expect(screen.getByText(/Hard reset of another user's data is unavailable here/)).toBeInTheDocument()
  })

  it('hides the Admin tab from accounts without administrator access', async () => {
    const account: Account = { id: '00000000-0000-4000-8000-000000000002', email: 'member@example.com' }
    const auth: LedgerAuth = {
      syncToken: vi.fn(async () => 'test-token'),
      deleteMyServerData: vi.fn(async () => {}),
      isAdmin: vi.fn(async () => false),
      listInvites: vi.fn(async () => []),
      setInvite: vi.fn(async () => {}),
      account: vi.fn(async () => account),
      isAllowed: vi.fn(async () => true),
      signIn: vi.fn(async () => {}),
      signOut: vi.fn(async () => {}),
      subscribe: vi.fn(() => () => {}),
    }
    render(<App auth={auth} account={account} />)
    const navigation = await screen.findByRole('navigation', { name: 'Ledger sections' })
    await screen.findByRole('heading', { name: 'Monthly Outlook' })
    expect(within(navigation).queryByRole('button', { name: 'Admin' })).not.toBeInTheDocument()
    expect(auth.isAdmin).toHaveBeenCalledOnce()
  })

  it('opens sync settings from the pending action and hides that action when the queue is empty', async () => {
    const account: Account = { id: '00000000-0000-4000-8000-000000000001', email: 'user@example.com' }
    const auth: LedgerAuth = {
      syncToken: vi.fn(async () => 'test-token'),
      deleteMyServerData: vi.fn(async () => {}),
      isAdmin: vi.fn(async () => false),
      listInvites: vi.fn(async () => []),
      setInvite: vi.fn(async () => {}),
      account: vi.fn(async () => account),
      isAllowed: vi.fn(async () => true),
      signIn: vi.fn(async () => {}),
      signOut: vi.fn(async () => {}),
      subscribe: vi.fn(() => () => {}),
    }
    const openSync = vi.fn()
    const setAutoSync = vi.fn(async () => {})
    const user = userEvent.setup()
    const controls = {
      syncOverview: { pendingOperations: 2, enabled: true, paused: false, autoSync: false, setupPending: false, busy: false },
      openSync,
      setAutoSync,
    }
    const { rerender } = render(<App auth={auth} account={account} syncControls={controls} />)
    await user.click(screen.getByRole('button', { name: 'Auto sync: Off' }))
    expect(setAutoSync).toHaveBeenCalledWith(true)
    const syncButton = await screen.findByRole('button', { name: 'Sync needed (2 pending)' })
    expect(syncButton).toBeEnabled()
    await user.click(syncButton)
    expect(openSync).toHaveBeenCalledOnce()
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
    fireEvent(window, new Event('offline'))
    expect(await screen.findByRole('button', { name: '2 saved locally - offline' })).toBeDisabled()
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
    fireEvent(window, new Event('online'))
    expect(await screen.findByRole('button', { name: 'Sync needed (2 pending)' })).toBeEnabled()
    rerender(<App auth={auth} account={account} syncControls={{
      ...controls, syncOverview: { ...controls.syncOverview, autoSync: true, busy: true },
    }} />)
    expect(screen.queryByRole('button', { name: /Syncing|Auto sync pending/ })).not.toBeInTheDocument()
    rerender(<App auth={auth} account={account} syncControls={{
      ...controls, syncOverview: { ...controls.syncOverview, pendingOperations: 0 },
    }} />)
    expect(screen.queryByRole('button', { name: /Sync needed|saved locally - offline/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Sync settings|Set up cloud sync/ })).not.toBeInTheDocument()
  })

  it('opens first-time sync setup instead of enabling auto sync before review', async () => {
    const account: Account = { id: '00000000-0000-4000-8000-000000000001', email: 'user@example.com' }
    const auth = { account: vi.fn(async () => account), isAdmin: vi.fn(async () => false) } as unknown as LedgerAuth
    const openSync = vi.fn()
    const setAutoSync = vi.fn(async () => {})
    render(<App auth={auth} account={account} syncControls={{
      syncOverview: { pendingOperations: 1, enabled: false, paused: true, autoSync: false, setupPending: false, busy: false },
      openSync, setAutoSync,
    }} />)
    await userEvent.click(screen.getByRole('button', { name: 'Auto sync: Off' }))
    expect(openSync).toHaveBeenCalledOnce()
    expect(setAutoSync).not.toHaveBeenCalled()
    expect(screen.getByText('Complete first-time sync setup to turn it on.')).toBeInTheDocument()
  })

  it('opens export options in a popup instead of showing them above the tabs', async () => {
    const { container } = render(<App />)
    expect(screen.queryByRole('button', { name: 'Download CSV' })).not.toBeInTheDocument()
    fireEvent(window, new Event('ledger-open-export'))
    const exportDialog = await screen.findByRole('dialog', { name: 'Export ledger' })
    expect(exportDialog).toBeVisible()
    expect(screen.getByRole('button', { name: 'Download CSV' })).toBeInTheDocument()
    expect(exportDialog.querySelector('.ledger-export')).not.toBeNull()
    expect(container.querySelector('.ledger-export-dialog details')).toBeNull()
  })

  it('opens Monthly Outlook by default and keeps refresh controls out of section headers', async () => {
    const user = userEvent.setup()
    render(<App />)
    expect(await screen.findByRole('heading', { name: 'Monthly Outlook' })).toBeInTheDocument()
    const pages = ['Transactions', 'Monthly Outlook', 'P2P', 'Credit Cards', 'SIP', 'Chits', 'Insurance', 'Loans']
    for (const page of pages) {
      await user.click(screen.getByRole('button', { name: page }))
      expect(screen.queryByRole('button', { name: /^Reload/ })).not.toBeInTheDocument()
      expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument()
    }
    expect(screen.queryByRole('button', { name: 'Refresh loans' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Reminders' })).not.toBeInTheDocument()
  })

  it('requires a category and defaults it to Other', async () => {
    render(<App />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Transactions' }))
    await screen.findByText('A fresh start for your finances')
    await user.click(screen.getByRole('button', { name: 'Add transaction' }))
    const category = screen.getByRole('combobox', { name: 'Category' })
    expect(category).toHaveValue('Other')
    expect(category).toBeRequired()
    await user.type(screen.getByLabelText('Amount (INR)'), '10.00')
    await user.type(screen.getByLabelText('Description (optional)'), 'Uncategorized purchase')
    await user.click(screen.getByRole('button', { name: 'Save transaction' }))
    await screen.findByText('Transaction saved to this browser.')
    expect((await ledgerRepository.list())[0].category).toBe('Other')
  })

  it('saves a recurring passive-income transaction with an end date', async () => {
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Transactions' }))
    await screen.findByText('A fresh start for your finances')
    await user.click(screen.getByRole('button', { name: 'Add transaction' }))
    await user.click(screen.getByRole('button', { name: 'Income' }))
    const category = screen.getByRole('combobox', { name: 'Category' })
    expect(within(category).getByRole('option', { name: 'Rent' })).toBeInTheDocument()
    expect(within(category).getByRole('option', { name: 'Family transaction' })).toBeInTheDocument()
    await user.selectOptions(category, 'Rent')
    expect(screen.getByLabelText('Amount (INR)')).toHaveAttribute('inputmode', 'numeric')
    expect(screen.getByLabelText('Amount (INR)')).toHaveAttribute('placeholder', '0')
    await user.type(screen.getByLabelText('Amount (INR)'), '25000')
    await user.click(screen.getByRole('checkbox', { name: 'Repeat monthly' }))
    fireEvent.change(screen.getByLabelText('Repeat through (inclusive)'), { target: { value: '2027-01-31' } })
    await user.click(screen.getByRole('button', { name: 'Save transaction' }))
    await screen.findByText('Transaction saved to this browser.')
    expect(await ledgerRepository.list()).toMatchObject([{
      type: 'income', category: 'Rent', description: 'Rent', recurrence_end_date: '2027-01-31',
    }])
    expect(screen.getByRole('heading', { name: 'Rent' }).closest('li'))
      .toHaveTextContent(/Monthly through\s+31 Jan 2027/)
  })

  it('opens recurring inflows from the outlook edit icon and loads a series for editing', async () => {
    await ledgerRepository.add({ ...exampleInput, type: 'income', category: 'Rent', description: 'Monthly rent',
      amount_paise: 2500000, transaction_date: '2026-10-10', recurrence_end_date: '2027-10-10' })
    await ledgerRepository.add({ ...exampleInput, type: 'income', category: 'Family transaction', description: 'Family support',
      amount_paise: 1000000, transaction_date: '2026-10-15', recurrence_end_date: '2027-06-15' })
    const user = userEvent.setup()
    render(<App />)
    const totals = await screen.findByRole('region', { name: 'Monthly projection totals' })
    await user.click(within(totals).getByRole('button', { name: 'Manage recurring inflows' }))
    const dialog = screen.getByRole('dialog', { name: 'Recurring inflows' })
    expect(dialog).toHaveTextContent('Monthly rent')
    expect(dialog).toHaveTextContent('Family support')
    await user.click(within(dialog).getByRole('button', { name: 'Edit recurring inflow Monthly rent' }))
    expect(screen.getByRole('dialog', { name: 'Edit transaction' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Category' })).toHaveValue('Rent')
    expect(screen.getByLabelText('Repeat through (inclusive)')).toHaveValue('2027-10-10')
    fireEvent.change(screen.getByLabelText('Repeat through (inclusive)'), { target: { value: '2026-10-10' } })
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(async () => expect((await ledgerRepository.list()).find((transaction) => transaction.description === 'Monthly rent')?.recurrence_end_date)
      .toBe('2026-10-10'))
    await waitFor(() => expect(within(screen.getByRole('region', { name: 'Monthly projection totals' }))
      .getByText('Inflow', { exact: false }).closest('article')).toHaveTextContent('₹10,000'))
    expect(await ledgerRepository.list()).toHaveLength(2)
  })

  it('switches directly from Salary to another category when editing', async () => {
    await ledgerRepository.add({ ...exampleInput, category: 'Salary', transaction_date: todayLocal() })
    render(<App />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Transactions' }))
    await user.click(await screen.findByRole('button', { name: 'Edit Groceries' }))
    const category = screen.getByRole('combobox', { name: 'Category' })
    expect(category).toHaveValue('Salary')
    await user.selectOptions(category, 'Transport')
    await user.selectOptions(category, 'Other')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await screen.findByText('Transaction saved to this browser.')
    expect((await ledgerRepository.list())[0].category).toBe('Other')
  })

  it('preserves an existing custom category when editing without changing it', async () => {
    await ledgerRepository.add({ ...exampleInput, category: 'My custom category', transaction_date: todayLocal() })
    render(<App />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Transactions' }))
    await user.click(await screen.findByRole('button', { name: 'Edit Groceries' }))
    expect(screen.getByRole('combobox', { name: 'Category' })).toHaveValue('My custom category')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await screen.findByText('Transaction saved to this browser.')
    expect((await ledgerRepository.list())[0].category).toBe('My custom category')
  })

  it('creates, reloads, edits, and confirms deletion using real IndexedDB', async () => {
    const firstRender = render(<App />)
    const user = await openForm()
    await user.click(screen.getByRole('button', { name: 'Save transaction' }))
    await screen.findByText('Transaction saved to this browser.')
    expect(await ledgerRepository.list()).toHaveLength(1)
    firstRender.unmount()

    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Transactions' }))
    await screen.findByRole('button', { name: 'Edit Groceries' })
    expect(screen.getByText('-\u20b9126.00')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Edit Groceries' }))
    await user.clear(screen.getByLabelText('Amount (INR)'))
    await user.type(screen.getByLabelText('Amount (INR)'), '100.01')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(screen.getByText('-\u20b9100.00')).toBeInTheDocument())
    expect((await ledgerRepository.list())[0].amount_paise).toBe(10000)

    await user.click(screen.getByRole('button', { name: 'Delete Groceries' }))
    const confirmation = screen.getByRole('dialog', { name: 'Delete this transaction?' })
    await user.click(within(confirmation).getByRole('button', { name: 'Keep transaction' }))
    expect(await ledgerRepository.list()).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: 'Delete Groceries' }))
    await user.click(screen.getByRole('button', { name: 'Delete permanently' }))
    await screen.findByText('Transaction deleted from this browser.')
    expect(await ledgerRepository.list()).toEqual([])
  })

  it('validates amount input and preserves the form on a storage failure', async () => {
    render(<App />)
    const user = await openForm()
    await user.clear(screen.getByLabelText('Amount (INR)'))
    await user.type(screen.getByLabelText('Amount (INR)'), 'invalid')
    await user.click(screen.getByRole('button', { name: 'Save transaction' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Not saved')
    expect(await ledgerRepository.list()).toEqual([])
    await user.clear(screen.getByLabelText('Amount (INR)'))
    await user.type(screen.getByLabelText('Amount (INR)'), '1.01')
    vi.spyOn(ledgerRepository, 'add').mockRejectedValueOnce(new DOMException('Storage quota exceeded', 'QuotaExceededError'))
    await user.click(screen.getByRole('button', { name: 'Save transaction' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Storage quota exceeded')
    expect(screen.getByLabelText('Description (optional)')).toHaveValue('Groceries')
    expect(screen.queryByText('Transaction saved to this browser.')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Save transaction' }))
    await screen.findByText('Transaction saved to this browser.')
    expect(await ledgerRepository.list()).toHaveLength(1)
  })

  it('reports load failures, blocks entry, and supports retry', async () => {
    const list = vi.spyOn(ledgerRepository, 'list').mockRejectedValue(new Error('IndexedDB is unavailable'))
    render(<App />)
    await userEvent.click(screen.getByRole('button', { name: 'Transactions' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('IndexedDB is unavailable')
    expect(screen.getByRole('button', { name: 'Add transaction' })).toBeDisabled()
    list.mockResolvedValue([])
    await userEvent.click(screen.getByRole('button', { name: 'Retry loading' }))
    await screen.findByText('A fresh start for your finances')
    expect(screen.getByRole('button', { name: 'Add transaction' })).toBeEnabled()
  })

  it('reports failed deletion without removing the record', async () => {
    await ledgerRepository.add({ ...exampleInput, transaction_date: todayLocal() })
    vi.spyOn(ledgerRepository, 'remove').mockRejectedValueOnce(new Error('Device storage error'))
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Transactions' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Delete Groceries' }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete permanently' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Not deleted')
    expect(await ledgerRepository.list()).toHaveLength(1)
  })

  it('shows transaction records and filters without an overview or summary totals', async () => {
    await ledgerRepository.add({ ...exampleInput, transaction_date: todayLocal() })
    await ledgerRepository.add({ ...exampleInput, description: 'Salary', type: 'income', category: 'Salary', amount_paise: 1000000, transaction_date: todayLocal() })
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Transactions' }))
    await screen.findByRole('heading', { name: 'Salary' })
    expect(screen.queryByRole('button', { name: 'Edit Salary' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Transactions' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Overview' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Ledger totals' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Summary month')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add transaction' })).toBeEnabled()
    expect(screen.queryByRole('combobox', { name: 'Filter by type' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Filter transactions' }))
    await userEvent.selectOptions(screen.getByLabelText('Filter by type'), 'expense')
    expect(screen.queryByRole('button', { name: 'Edit Salary' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Edit Groceries' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Show all' }))
    expect(screen.queryByRole('button', { name: 'Edit Salary' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Edit Groceries' })).toBeInTheDocument()
  })

  it('opens optional inclusive month-range filters from the icon and preserves them when collapsed', async () => {
    await ledgerRepository.add({ ...exampleInput, description: 'August', transaction_date: '2026-08-31' })
    await ledgerRepository.add({ ...exampleInput, description: 'September', transaction_date: '2026-09-01' })
    await ledgerRepository.add({ ...exampleInput, description: 'October', transaction_date: '2026-10-31' })
    render(<App />)
    await userEvent.click(await screen.findByRole('button', { name: 'Transactions' }))
    await screen.findByRole('button', { name: 'Edit August' })
    const toggle = screen.getByRole('button', { name: 'Filter transactions' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('textbox', { name: 'Start month (optional)' })).not.toBeInTheDocument()
    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    fireEvent.change(screen.getByLabelText('Start month (optional)'), { target: { value: '2026-09' } })
    expect(screen.queryByRole('button', { name: 'Edit August' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Edit October' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('End month (optional)'), { target: { value: '2026-09' } })
    expect(screen.getByRole('button', { name: 'Edit September' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Edit October' })).not.toBeInTheDocument()
    await userEvent.click(toggle)
    expect(screen.queryByRole('combobox', { name: 'Filter by category' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Edit September' })).toBeInTheDocument()
    await userEvent.click(toggle)
    fireEvent.change(screen.getByLabelText('Start month (optional)'), { target: { value: '' } })
    expect(screen.getByRole('button', { name: 'Edit August' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Start month (optional)'), { target: { value: '2026-10' } })
    expect(screen.getByRole('alert')).toHaveTextContent('End month must be on or after start month')
    await userEvent.click(screen.getByRole('button', { name: 'Show all' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Edit August' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Edit October' })).toBeInTheDocument()
  })

  it('continues saving when offline and explains PWA reopening behavior', async () => {
    render(<App />)
    const user = await openForm()
    const onlineGetter = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    fireEvent(window, new Event('offline'))
    expect(screen.getByText(/This page and its saved records remain available/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Save transaction' }))
    await screen.findByText('Transaction saved to this browser.')
    expect(await ledgerRepository.list()).toHaveLength(1)
    onlineGetter.mockRestore()
  })

  it('preserves transaction filters while navigating and keeps saved records', async () => {
    await ledgerRepository.add({ ...exampleInput, description: 'Salary', type: 'income', category: 'Salary' })
    await ledgerRepository.add(exampleInput)
    render(<App />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Transactions' }))
    await screen.findByRole('button', { name: 'Edit Groceries' })
    await user.click(screen.getByRole('button', { name: 'Filter transactions' }))
    await user.selectOptions(screen.getByLabelText('Filter by type'), 'expense')
    expect(screen.queryByRole('button', { name: 'Edit Salary' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Monthly Outlook' }))
    await user.click(screen.getByRole('button', { name: 'Transactions' }))
    expect(screen.queryByRole('button', { name: 'Edit Salary' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Filter transactions' }))
    await user.click(screen.getByRole('button', { name: 'Show all' }))
    expect(screen.queryByRole('button', { name: 'Edit Salary' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Edit Groceries' })).toBeInTheDocument()
    expect(await ledgerRepository.list()).toHaveLength(2)
  })

  it('resets P2P filters and loan type when navigating back to each section', async () => {
    render(<App />)
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'P2P' }))
    await screen.findByLabelText('Calculate loans as of')
    await user.click(screen.getByRole('button', { name: 'Borrowed' }))
    fireEvent.change(screen.getByLabelText('Calculate loans as of'), { target: { value: '2025-01-01' } })
    expect(screen.queryByRole('button', { name: 'Projections of Lent' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Lent' }))
    await user.click(screen.getByRole('button', { name: 'Projections of Lent' }))
    await user.click(screen.getByRole('button', { name: 'Monthly Outlook' }))
    await user.click(screen.getByRole('button', { name: 'P2P' }))
    expect(screen.getByRole('button', { name: 'Lent' })).toHaveAttribute('aria-pressed', 'true')
    expect(await screen.findByRole('button', { name: 'Projections of Lent' })).toHaveAttribute('aria-pressed', 'false')
    expect(await screen.findByLabelText('Calculate loans as of')).toHaveValue(todayLocal())

    await user.click(within(screen.getByRole('navigation', { name: 'Ledger sections' })).getByRole('button', { name: 'Loans' }))
    await user.click(screen.getByRole('button', { name: /^Personal loan$/ }))
    await user.click(screen.getByRole('button', { name: 'Monthly Outlook' }))
    await user.click(within(screen.getByRole('navigation', { name: 'Ledger sections' })).getByRole('button', { name: 'Loans' }))
    expect(screen.getByRole('button', { name: /^Home loan$/ })).toHaveAttribute('aria-pressed', 'true')
  })
})
