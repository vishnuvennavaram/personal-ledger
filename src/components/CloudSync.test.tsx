import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LedgerAuth } from '../lib/auth'
import type { SyncControl } from '../lib/db'
import { setLedgerDatabaseName, userDatabaseName } from '../lib/storageScope'
import { CloudSync } from './CloudSync'

const mocks = vi.hoisted(() => ({
  state: { enabled: false, paused: true } as SyncControl,
  get: vi.fn(), status: vi.fn(), pause: vi.fn(), setAutomatic: vi.fn(), review: vi.fn(), initialize: vi.fn(),
  retrySetup: vi.fn(), run: vi.fn(), cancelSetup: vi.fn(), transport: vi.fn(), lock: vi.fn(),
}))
vi.mock('../lib/db', () => ({
  createSyncControlRepository: () => ({ get: mocks.get, pause: mocks.pause, setAutomatic: mocks.setAutomatic }),
  syncSetupRepository: { status: mocks.status }, exportSyncBackup: vi.fn(),
}))
vi.mock('../lib/syncController', () => ({
  createSyncController: () => ({
    review: mocks.review, initialize: mocks.initialize, retrySetup: mocks.retrySetup,
    run: mocks.run, cancelSetup: mocks.cancelSetup,
  }),
  withAccountSyncLock: mocks.lock,
}))
vi.mock('../lib/sync', () => ({ createSyncTransport: mocks.transport }))

const account = { id: '00000000-0000-4000-8000-000000000001', email: 'alice@example.com' }
const auth: LedgerAuth = {
  syncToken: vi.fn(async () => 'pinned-token'), account: vi.fn(async () => account),
  deleteMyServerData: vi.fn(async () => {}),
  isAdmin: vi.fn(), listInvites: vi.fn(), setInvite: vi.fn(), isAllowed: vi.fn(),
  signIn: vi.fn(), signOut: vi.fn(), subscribe: vi.fn(),
}
const review = {
  local: [], pending: [], cloud: [], expected: { owner_id: account.id, records: [] },
  checkpoint: 'reviewed', deviceOnlyRecords: 2,
}

beforeEach(() => {
  vi.resetAllMocks()
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true })
  setLedgerDatabaseName(userDatabaseName(account.id))
  mocks.state = { enabled: false, paused: true }
  mocks.get.mockImplementation(async () => mocks.state)
  mocks.status.mockResolvedValue({ financialRecords: 0, attachments: 0, attachmentBytes: 0, pendingOperations: 3 })
  mocks.pause.mockImplementation(async (paused: boolean) => { mocks.state = { ...mocks.state, paused } })
  mocks.setAutomatic.mockImplementation(async (autoSync: boolean) => {
    mocks.state = { ...mocks.state, autoSync, ...(autoSync ? { paused: false } : {}) }
    return mocks.state
  })
  mocks.review.mockResolvedValue(review)
  mocks.lock.mockImplementation(async (_id: string, action: () => Promise<unknown>) => action())
  mocks.initialize.mockImplementation(async (_review: unknown, autoSync = false) => {
    mocks.state = { enabled: true, paused: !autoSync, autoSync }
  })
  mocks.retrySetup.mockImplementation(async (autoSync = false) => {
    mocks.state = { enabled: true, paused: !autoSync, autoSync }
  })
  mocks.run.mockResolvedValue({ uploaded: 3 })
  vi.spyOn(window, 'confirm').mockReturnValue(true)
})

describe('explicit cloud sync controls', () => {
  it('does not sync automatically after first setup when Auto sync is turned off', async () => {
    mocks.state = { enabled: true, paused: false, autoSync: false }
    render(<CloudSync account={account} auth={auth} onBusy={vi.fn()} onApplied={vi.fn()} />)
    await screen.findByText(/3 pending saves/)
    window.dispatchEvent(new Event('online'))
    window.dispatchEvent(new Event('focus'))
    expect(auth.syncToken).not.toHaveBeenCalled()
    expect(mocks.initialize).not.toHaveBeenCalled()
    expect(mocks.run).not.toHaveBeenCalled()
  })

  it('prepares cloud-first sync after login without a review confirmation', async () => {
    const applied = vi.fn()
    const onBusy = vi.fn()
    render(<CloudSync account={account} auth={auth} onBusy={onBusy} onApplied={applied} />)
    await waitFor(() => expect(mocks.initialize).toHaveBeenCalledWith(review, true), { timeout: 2000 })
    expect(window.confirm).not.toHaveBeenCalled()
    await screen.findByText(/Auto sync on/)
    expect(applied).toHaveBeenCalledOnce()
    expect(onBusy).toHaveBeenLastCalledWith(false, false, false)
  })

  it('publishes pending status without syncing on mount', async () => {
    mocks.state = { enabled: true, paused: false }
    const onOverview = vi.fn()
    render(<CloudSync account={account} auth={auth} onBusy={vi.fn()} onApplied={vi.fn()}
      onOverview={onOverview} />)
    await screen.findByText(/3 pending saves/)
    await waitFor(() => expect(onOverview).toHaveBeenCalledWith(expect.objectContaining({
      pendingOperations: 3, enabled: true, paused: false, busy: false,
    })))
    expect(mocks.run).not.toHaveBeenCalled()
  })

  it('automatically syncs pending saves when enabled without a confirmation prompt', async () => {
    mocks.state = { enabled: true, paused: false, autoSync: true }
    const onBusy = vi.fn()
    const onApplied = vi.fn()
    const syncApplied = vi.fn()
    window.addEventListener('ledger-sync-applied', syncApplied)
    render(<CloudSync account={account} auth={auth} onBusy={onBusy} onApplied={onApplied} />)
    await waitFor(() => expect(mocks.run).toHaveBeenCalledOnce(), { timeout: 2000 })
    expect(window.confirm).not.toHaveBeenCalled()
    expect(onBusy).toHaveBeenCalledWith(true, false, false)
    expect(onApplied).not.toHaveBeenCalled()
    expect(syncApplied).toHaveBeenCalledOnce()
    window.removeEventListener('ledger-sync-applied', syncApplied)
  })

  it('surfaces automatic sync failures and keeps pending saves for retry', async () => {
    mocks.state = { enabled: true, paused: false, autoSync: true }
    mocks.run.mockRejectedValueOnce(new Error('Network unavailable'))
    const onOverview = vi.fn()
    render(<CloudSync account={account} auth={auth} onBusy={vi.fn()} onApplied={vi.fn()}
      onOverview={onOverview} />)
    await waitFor(() => expect(onOverview).toHaveBeenCalledWith(expect.objectContaining({
      pendingOperations: 3, autoSync: true, autoSyncError: 'Network unavailable',
    })), { timeout: 2000 })
    expect(screen.getByRole('alert')).toHaveTextContent('Network unavailable')
  })

  it('enables automatic sync only through the explicit control after setup', async () => {
    mocks.state = { enabled: true, paused: true }
    render(<CloudSync account={account} auth={auth} onBusy={vi.fn()} onApplied={vi.fn()} />)
    await userEvent.click(await screen.findByRole('button', { name: 'Turn Auto sync on' }))
    expect(mocks.setAutomatic).toHaveBeenCalledWith(true)
    expect(await screen.findByRole('button', { name: 'Turn Auto sync off' })).toBeInTheDocument()
  })

  it('automatically retries persisted setup, retains failures and exposes safe cancellation', async () => {
    mocks.state = {
      enabled: false, paused: true,
      setup: { operationId: 'frozen', source: 'cloud', expected: review.expected, records: [], checkpoint: 'saved', desired: null },
    }
    const blocked = vi.fn()
    render(<CloudSync account={account} auth={auth} onBusy={blocked} onApplied={vi.fn()} />)
    await screen.findByText(/Setup is waiting to finish/)
    expect(blocked).toHaveBeenCalledWith(true)
    expect(screen.getByRole('button', { name: /Cancel only if server/ })).toBeEnabled()
    mocks.retrySetup.mockRejectedValueOnce(new Error('Connection lost'))
    expect(await screen.findByRole('alert')).toHaveTextContent('Connection lost')
    expect(blocked).toHaveBeenLastCalledWith(true, true, true)
    await userEvent.click(screen.getByRole('button', { name: 'Continue sync' }))
    await screen.findByText(/Auto sync on/)
    expect(mocks.retrySetup).toHaveBeenCalledTimes(2)
    expect(mocks.initialize).not.toHaveBeenCalled()
    expect(window.confirm).not.toHaveBeenCalled()
    expect(blocked).toHaveBeenLastCalledWith(false, false, false)
  })

  it('supports resume, manual sync failure/retry, last-success display and pause without automatic uploads', async () => {
    mocks.state = { enabled: true, paused: true, lastSuccess: '2026-10-26T00:00:00Z' }
    render(<CloudSync account={account} auth={auth} onBusy={vi.fn()} onApplied={vi.fn()} />)
    await screen.findByText(/Last successful sync/)
    expect(screen.getByRole('button', { name: 'Continue sync' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Resume manual sync' }))
    expect(mocks.run).not.toHaveBeenCalled()
    mocks.run.mockRejectedValueOnce(new Error('Offline'))
    await userEvent.click(screen.getByRole('button', { name: 'Continue sync' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Offline')
    await userEvent.click(screen.getByRole('button', { name: 'Continue sync' }))
    await screen.findByText(/Sync complete. 3 pending saves acknowledged/)
    await userEvent.click(screen.getByRole('button', { name: 'Pause sync' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Continue sync' })).toBeDisabled())
    expect(mocks.run).toHaveBeenCalledTimes(2)
  })

  it('does not send a request after the active account locks', async () => {
    mocks.state = { enabled: true, paused: false, autoSync: false }
    render(<CloudSync account={account} auth={auth} onBusy={vi.fn()} onApplied={vi.fn()} />)
    await screen.findByText(/3 pending saves/)
    setLedgerDatabaseName(null)
    await userEvent.click(screen.getByRole('button', { name: 'Continue sync' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('locked or changed')
    expect(auth.syncToken).not.toHaveBeenCalled()
    expect(mocks.review).not.toHaveBeenCalled()
  })
})
