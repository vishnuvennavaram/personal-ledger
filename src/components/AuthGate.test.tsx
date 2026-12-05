import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { AuthGate } from './AuthGate'
import type { Account, LedgerAuth } from '../lib/auth'
import { getLedgerDatabaseName, userDatabaseName } from '../lib/storageScope'
import { createLedgerRepository } from '../lib/db'
import { exampleInput } from '../test/fixtures'

vi.mock('./CloudSync', () => ({
  CloudSync: ({ onBusy }: { onBusy: (busy: boolean, suspendLedger?: boolean, showStatus?: boolean) => void }) =>
    <button onClick={() => onBusy(true, false, false)}>Start background sync</button>,
}))

const alice: Account = { id: '00000000-0000-4000-8000-000000000001', email: 'alice@example.com' }
const bob: Account = { id: '00000000-0000-4000-8000-000000000002', email: 'bob@example.com' }

function authFixture(initial: Account | null = null) {
  let account = initial
  let listener: (userId: string | null) => void = () => {}
  const auth: LedgerAuth = {
    syncToken: vi.fn(async () => 'test-token'),
    deleteMyServerData: vi.fn(async () => {}),
    isAdmin: vi.fn(async () => false),
    listInvites: vi.fn(async () => []),
    setInvite: vi.fn(async () => {}),
    account: vi.fn(async () => account),
    isAllowed: vi.fn(async () => true),
    signIn: vi.fn(async () => {}),
    signOut: vi.fn(async () => { account = null; listener(null) }),
    subscribe: vi.fn((callback) => { listener = callback; return () => {} }),
  }
  return {
    auth,
    change(next: Account | null) { account = next; listener(next?.id ?? null) },
  }
}

describe('invite-only login gate', () => {
  async function openAccountMenu() {
    await userEvent.click(await screen.findByRole('button', { name: 'Open account menu' }))
  }

  it('hides all financial UI until sign-in and server verification succeed', async () => {
    const { auth } = authFixture()
    render(<AuthGate auth={auth}><p>Private ledger</p></AuthGate>)
    await screen.findByRole('button', { name: 'Sign in with Google' })
    expect(screen.queryByText('Private ledger')).not.toBeInTheDocument()
    expect(() => getLedgerDatabaseName()).toThrow('Sign in')
    await userEvent.click(screen.getByRole('button', { name: 'Sign in with Google' }))
    expect(auth.signIn).toHaveBeenCalledOnce()
  })

  it('shows Admin in the account menu with an inactive-invite badge', async () => {
    const { auth } = authFixture(alice)
    vi.mocked(auth.isAdmin).mockResolvedValue(true)
    vi.mocked(auth.listInvites).mockResolvedValue([
      { email: 'one@example.com', active: false, status: 'pending' },
      { email: 'two@example.com', active: false, status: 'pending' },
      { email: 'three@example.com', active: true, status: 'approved' },
    ])
    render(<AuthGate auth={auth}><p>Private ledger</p></AuthGate>)
    await screen.findByText('Private ledger')
    expect(await screen.findByLabelText('2 inactive invitations')).toBeInTheDocument()
    await openAccountMenu()
    expect(screen.getByRole('button', { name: 'Open admin' })).toHaveTextContent('Admin2')
  })

  it('opens an approved account in its own database', async () => {
    const { auth } = authFixture(alice)
    render(<AuthGate auth={auth}><p>Private ledger</p></AuthGate>)
    await screen.findByText('Private ledger')
    expect(getLedgerDatabaseName()).toBe(userDatabaseName(alice.id))
    expect(screen.getAllByText('alice@example.com').length).toBeGreaterThan(0)
    await openAccountMenu()
    await userEvent.click(screen.getByRole('button', { name: 'Open access controls' }))
    expect(await screen.findByRole('dialog', { name: 'Access' })).toHaveTextContent('First cloud sync starts automatically')
    expect(screen.queryByText('Private ledger')).toBeInTheDocument()
  })

  it('shows a compact Auto sync toggle beside the account menu', async () => {
    const { auth } = authFixture(alice)
    render(<AuthGate auth={auth}><p>Private ledger</p></AuthGate>)
    await screen.findByText('Private ledger')
    const toggle = await screen.findByRole('button', { name: 'Auto sync: Off' })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await userEvent.click(toggle)
    expect(await screen.findByRole('dialog', { name: 'Sync' })).toBeVisible()
  })

  it('warns and erases the account local data before explicit sign-out', async () => {
    const logoutAccount: Account = {
      id: '00000000-0000-4000-8000-000000000009', email: 'logout@example.com',
    }
    const { auth } = authFixture(logoutAccount)
    const repository = createLedgerRepository(userDatabaseName(logoutAccount.id))
    render(<AuthGate auth={auth}><p>Private ledger</p></AuthGate>)
    await screen.findByText('Private ledger')
    await repository.add(exampleInput)
    vi.spyOn(window, 'confirm').mockReturnValueOnce(false)
    await openAccountMenu()
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(window.confirm).toHaveBeenLastCalledWith(expect.stringContaining('records that have never been uploaded'))
    expect(window.confirm).toHaveBeenLastCalledWith(expect.stringContaining('Cancel to keep this browser data and stay signed in'))
    expect(auth.signOut).not.toHaveBeenCalled()
    expect(await repository.list()).toHaveLength(1)

    vi.mocked(window.confirm).mockReturnValueOnce(true)
    await openAccountMenu()
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    await waitFor(() => expect(auth.signOut).toHaveBeenCalledOnce())
    expect(await repository.list()).toEqual([])
  })

  it('opens backup export from the account bar and sync controls from the app action', async () => {
    const { auth } = authFixture(alice)
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    const openExport = vi.fn()
    window.addEventListener('ledger-open-export', openExport)
    render(<AuthGate auth={auth}>{(_account, controls) => <>
      <button onClick={controls.openSync}>Open sync action</button>
      <input aria-label="Draft" defaultValue="initial" />
    </>}</AuthGate>)
    await screen.findByLabelText('Draft')
    await openAccountMenu()
    await userEvent.click(screen.getByRole('button', { name: 'Open backup and export' }))
    await waitFor(() => expect(openExport).toHaveBeenCalledOnce())
    window.removeEventListener('ledger-open-export', openExport)
    await userEvent.click(screen.getByRole('button', { name: 'Open sync action' }))
    expect(await screen.findByRole('dialog', { name: 'Sync' })).toBeVisible()
    await userEvent.click(screen.getByRole('button', { name: 'Close sync controls' }))
    await userEvent.clear(screen.getByLabelText('Draft'))
    await userEvent.type(screen.getByLabelText('Draft'), 'unsaved')
    await openAccountMenu()
    await userEvent.click(screen.getByRole('button', { name: 'Refresh ledger' }))
    expect(screen.getByLabelText('Draft')).toHaveValue('initial')
  })

  it('keeps the current ledger visible during background sync', async () => {
    const { auth } = authFixture(alice)
    render(<AuthGate auth={auth}>{(_account, controls) => <>
      <p>Current ledger screen</p>
      <button onClick={controls.openSync}>Open sync controls</button>
    </>}</AuthGate>)
    await screen.findByText('Current ledger screen')
    await userEvent.click(screen.getByRole('button', { name: 'Open sync controls' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Start background sync' }))

    expect(screen.getByText('Current ledger screen')).toBeInTheDocument()
    expect(screen.queryByText(/Ledger is syncing with cloud/)).not.toBeInTheDocument()
    await openAccountMenu()
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeDisabled()
  })

  it('deletes only server data after explicit confirmation and leaves the account signed in', async () => {
    const { auth } = authFixture(alice)
    render(<AuthGate auth={auth}><p>Private ledger</p></AuthGate>)
    await screen.findByText('Private ledger')
    await openAccountMenu()
    await userEvent.click(screen.getByRole('button', { name: 'Open access controls' }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete my server data' }))
    expect(screen.getByText(/does not delete this browser’s local records, your sign-in/)).toBeInTheDocument()
    const confirmation = screen.getByLabelText('Confirmation')
    const remove = screen.getByRole('button', { name: 'Permanently delete server data' })
    expect(remove).toBeDisabled()
    await userEvent.type(confirmation, 'DELETE')
    await userEvent.click(remove)
    expect(auth.deleteMyServerData).toHaveBeenCalledWith(alice.id)
    expect(await screen.findByRole('status')).toHaveTextContent('Browser-local records and sign-in were not changed')
    expect(screen.getByText('Private ledger')).toBeInTheDocument()
  })

  it('erases only browser-local data after explicit confirmation', async () => {
    const { auth } = authFixture(alice)
    render(<AuthGate auth={auth}><p>Private ledger</p></AuthGate>)
    await screen.findByText('Private ledger')
    await openAccountMenu()
    await userEvent.click(screen.getByRole('button', { name: 'Open access controls' }))
    await userEvent.click(screen.getByRole('button', { name: /^Erase$/ }))
    expect(screen.getByText(/does not change cloud data, your sign-in or downloaded exports/)).toBeInTheDocument()
    const confirmation = screen.getByLabelText('Confirmation', { selector: '#erase-local-data-confirmation' })
    const erase = screen.getByRole('button', { name: 'Erase local data' })
    expect(erase).toBeDisabled()
    await userEvent.type(confirmation, 'ERASE')
    await userEvent.click(erase)
    expect(await screen.findByRole('status')).toHaveTextContent('pending saves and sync setup were erased')
    expect(auth.deleteMyServerData).not.toHaveBeenCalled()
    expect(screen.getByText('Private ledger')).toBeInTheDocument()
  })

  it('denies uninvited users and locks on RPC/network failure with a retry action', async () => {
    const { auth } = authFixture(bob)
    vi.mocked(auth.isAllowed).mockResolvedValueOnce(false)
    render(<AuthGate auth={auth}><p>Private ledger</p></AuthGate>)
    await screen.findByText('Invitation required')
    expect(screen.queryByText('Private ledger')).not.toBeInTheDocument()
    expect(() => getLedgerDatabaseName()).toThrow('Sign in')
    vi.mocked(auth.isAllowed).mockRejectedValueOnce(new Error('Network unavailable'))
    act(() => window.dispatchEvent(new Event('focus')))
    expect(await screen.findByRole('alert')).toHaveTextContent('Network unavailable')
    await userEvent.click(screen.getByRole('button', { name: 'Retry access check' }))
    await screen.findByText('Private ledger')
  })

  it('unmounts a former account immediately and requires a new page before opening another account', async () => {
    const fixture = authFixture(alice)
    render(<AuthGate auth={fixture.auth}><p>Private ledger</p></AuthGate>)
    await screen.findByText('Private ledger')
    vi.mocked(fixture.auth.isAllowed).mockResolvedValueOnce(false)
    act(() => fixture.change(bob))
    expect(screen.queryByText('Private ledger')).not.toBeInTheDocument()
    expect(() => getLedgerDatabaseName()).toThrow('Sign in')
    await screen.findByRole('button', { name: 'Reload to switch account' })
    expect(fixture.auth.isAllowed).toHaveBeenCalledTimes(1)
  })

  it('keeps an open draft mounted when refreshing the same approved account', async () => {
    const fixture = authFixture(alice)
    render(<AuthGate auth={fixture.auth}><input aria-label="Draft" /></AuthGate>)
    await userEvent.type(await screen.findByLabelText('Draft'), 'Unsaved')
    act(() => fixture.change(alice))
    await waitFor(() => expect(fixture.auth.isAllowed).toHaveBeenCalledTimes(2))
    expect(screen.getByLabelText('Draft')).toHaveValue('Unsaved')
  })

  it('ignores approval arriving after sign-out and cleans up subscriptions', async () => {
    const fixture = authFixture(alice)
    let approve: (allowed: boolean) => void = () => {}
    vi.mocked(fixture.auth.isAllowed).mockReturnValueOnce(new Promise((resolve) => { approve = resolve }))
    const unsubscribe = vi.fn()
    vi.mocked(fixture.auth.subscribe).mockReturnValue(unsubscribe)
    const view = render(<AuthGate auth={fixture.auth}><p>Private ledger</p></AuthGate>)
    await waitFor(() => expect(fixture.auth.isAllowed).toHaveBeenCalledOnce())
    act(() => window.dispatchEvent(new Event('ledger-lock')))
    await act(async () => approve(true))
    expect(screen.queryByText('Private ledger')).not.toBeInTheDocument()
    expect(() => getLedgerDatabaseName()).toThrow('Sign in')
    view.unmount()
    expect(unsubscribe).toHaveBeenCalledOnce()
  })

  it('ignores a stale approval when a different identity replaces the initial session', async () => {
    const fixture = authFixture(alice)
    let approve: (allowed: boolean) => void = () => {}
    vi.mocked(fixture.auth.isAllowed)
      .mockReturnValueOnce(new Promise((resolve) => { approve = resolve }))
      .mockResolvedValueOnce(false)
    render(<AuthGate auth={fixture.auth}><p>Private ledger</p></AuthGate>)
    await waitFor(() => expect(fixture.auth.isAllowed).toHaveBeenCalledOnce())
    act(() => fixture.change(bob))
    await screen.findByText('Invitation required')
    await act(async () => approve(true))
    expect(screen.queryByText('Private ledger')).not.toBeInTheDocument()
    expect(() => getLedgerDatabaseName()).toThrow('Sign in')
    expect(screen.getByText(/bob@example.com/)).toBeInTheDocument()
  })

  it('locks immediately on sign-out failure and offers a retry without exposing records', async () => {
    const { auth } = authFixture(alice)
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    vi.mocked(auth.signOut).mockRejectedValueOnce(new Error('Network failed'))
    render(<AuthGate auth={auth}><p>Private ledger</p></AuthGate>)
    await screen.findByText('Private ledger')
    await openAccountMenu()
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Local data was erased, but sign-out failed')
    expect(screen.queryByText('Private ledger')).not.toBeInTheDocument()
    expect(() => getLedgerDatabaseName()).toThrow('Sign in')
    await userEvent.click(screen.getByRole('button', { name: 'Retry sign out' }))
    await screen.findByRole('button', { name: 'Sign in with Google' })
  })

  it('surfaces errors starting OAuth and preserves the login screen', async () => {
    const { auth } = authFixture()
    vi.mocked(auth.signIn).mockRejectedValueOnce(new Error('Provider unavailable'))
    render(<AuthGate auth={auth}><p>Private ledger</p></AuthGate>)
    await userEvent.click(await screen.findByRole('button', { name: 'Sign in with Google' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Provider unavailable')
  })
})
