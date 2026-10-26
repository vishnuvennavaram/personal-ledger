import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LedgerAuth } from '../lib/auth'
import type { SyncControl } from '../lib/db'
import { setLedgerDatabaseName, userDatabaseName } from '../lib/storageScope'
import { CloudSync } from './CloudSync'

const mocks = vi.hoisted(() => ({
  state: { enabled: false, paused: true } as SyncControl,
  get: vi.fn(), status: vi.fn(), pause: vi.fn(), review: vi.fn(), initialize: vi.fn(),
  retrySetup: vi.fn(), run: vi.fn(), cancelSetup: vi.fn(), transport: vi.fn(), lock: vi.fn(),
}))
vi.mock('../lib/db', () => ({
  createSyncControlRepository: () => ({ get: mocks.get, pause: mocks.pause }),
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
vi.mock('./SyncSetup', () => ({ SyncSetup: () => null }))

const account = { id: '00000000-0000-4000-8000-000000000001', email: 'alice@example.com' }
const auth: LedgerAuth = {
  syncToken: vi.fn(async () => 'pinned-token'), account: vi.fn(async () => account),
  isAdmin: vi.fn(), listInvites: vi.fn(), setInvite: vi.fn(), isAllowed: vi.fn(),
  signIn: vi.fn(), signOut: vi.fn(), subscribe: vi.fn(),
}
const review = { local: [], cloud: [], expected: { owner_id: account.id, records: [] }, checkpoint: 'reviewed' }

function file(name: string) {
  const value = new File(['{}'], name, { type: 'application/json' })
  Object.defineProperty(value, 'text', { value: async () => '{}' })
  return value
}

beforeEach(() => {
  vi.clearAllMocks()
  setLedgerDatabaseName(userDatabaseName(account.id))
  mocks.state = { enabled: false, paused: true }
  mocks.get.mockImplementation(async () => mocks.state)
  mocks.status.mockResolvedValue({ financialRecords: 0, attachments: 0, attachmentBytes: 0, pendingOperations: 3 })
  mocks.pause.mockImplementation(async (paused: boolean) => { mocks.state = { ...mocks.state, paused } })
  mocks.review.mockResolvedValue(review)
  mocks.lock.mockImplementation(async (_id: string, action: () => Promise<unknown>) => action())
  mocks.initialize.mockImplementation(async () => { mocks.state = { enabled: true, paused: true } })
  mocks.retrySetup.mockImplementation(async () => { mocks.state = { enabled: true, paused: true } })
  mocks.run.mockResolvedValue({ uploaded: 3 })
  vi.spyOn(window, 'confirm').mockReturnValue(true)
})

describe('explicit cloud sync controls', () => {
  it('never contacts auth/cloud or uploads on mount, focus or online', async () => {
    render(<CloudSync account={account} auth={auth} onBusy={vi.fn()} onApplied={vi.fn()} />)
    await screen.findByText(/3 pending saves/)
    window.dispatchEvent(new Event('online'))
    window.dispatchEvent(new Event('focus'))
    expect(auth.syncToken).not.toHaveBeenCalled()
    expect(mocks.review).not.toHaveBeenCalled()
    expect(mocks.run).not.toHaveBeenCalled()
  })

  it('requires both backup files, an explicit source and final confirmation before activation', async () => {
    const applied = vi.fn()
    render(<CloudSync account={account} auth={auth} onBusy={vi.fn()} onApplied={applied} />)
    await userEvent.click(screen.getByRole('button', { name: 'Prepare cloud sync' }))
    const activate = await screen.findByRole('button', { name: 'Confirm replacement and enable sync' })
    expect(activate).toBeDisabled()
    await userEvent.click(screen.getByRole('radio', { name: /Keep device ledger/ }))
    await userEvent.upload(screen.getByLabelText('Reviewed device backup'), file('device.json'))
    expect(activate).toBeDisabled()
    await userEvent.upload(screen.getByLabelText('Reviewed cloud backup'), file('cloud.json'))
    vi.mocked(window.confirm).mockReturnValueOnce(false)
    await userEvent.click(activate)
    expect(mocks.initialize).not.toHaveBeenCalled()
    await userEvent.click(activate)
    await waitFor(() => expect(mocks.initialize).toHaveBeenCalledWith(review, 'local', {}, {}))
    expect(window.confirm).toHaveBeenLastCalledWith(expect.stringContaining('complete device ledger'))
    await screen.findByText(/First sync completed/)
    expect(applied).toHaveBeenCalledOnce()
    expect(mocks.run).not.toHaveBeenCalled()
  })

  it('shows persisted setup, retries the same operation, and exposes safe cancellation', async () => {
    mocks.state = {
      enabled: false, paused: true,
      setup: { operationId: 'frozen', source: 'cloud', expected: review.expected, records: [], checkpoint: 'saved', desired: null },
    }
    const blocked = vi.fn()
    render(<CloudSync account={account} auth={auth} onBusy={blocked} onApplied={vi.fn()} />)
    await screen.findByText(/Confirmed source: cloud/)
    expect(blocked).toHaveBeenCalledWith(true)
    expect(screen.getByRole('button', { name: /Cancel only if server/ })).toBeEnabled()
    mocks.retrySetup.mockRejectedValueOnce(new Error('Connection lost'))
    await userEvent.click(screen.getByRole('button', { name: 'Retry first-sync setup' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Connection lost')
    expect(blocked).toHaveBeenLastCalledWith(true)
    await userEvent.click(screen.getByRole('button', { name: 'Retry first-sync setup' }))
    await screen.findByText(/First sync completed/)
    expect(mocks.retrySetup).toHaveBeenCalledTimes(2)
    expect(mocks.initialize).not.toHaveBeenCalled()
    expect(blocked).toHaveBeenLastCalledWith(false)
  })

  it('supports resume, manual sync failure/retry, last-success display and pause without automatic uploads', async () => {
    mocks.state = { enabled: true, paused: true, lastSuccess: '2026-10-26T00:00:00Z' }
    render(<CloudSync account={account} auth={auth} onBusy={vi.fn()} onApplied={vi.fn()} />)
    await screen.findByText(/Last successful sync/)
    expect(screen.getByRole('button', { name: 'Sync now / Retry' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Resume manual sync' }))
    expect(mocks.run).not.toHaveBeenCalled()
    mocks.run.mockRejectedValueOnce(new Error('Offline'))
    await userEvent.click(screen.getByRole('button', { name: 'Sync now / Retry' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Offline')
    await userEvent.click(screen.getByRole('button', { name: 'Sync now / Retry' }))
    await screen.findByText(/Sync complete. 3 pending saves acknowledged/)
    await userEvent.click(screen.getByRole('button', { name: 'Pause sync' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Sync now / Retry' })).toBeDisabled())
    expect(mocks.run).toHaveBeenCalledTimes(2)
  })

  it('does not send a request after the active account locks', async () => {
    render(<CloudSync account={account} auth={auth} onBusy={vi.fn()} onApplied={vi.fn()} />)
    await screen.findByText(/3 pending saves/)
    setLedgerDatabaseName(null)
    await userEvent.click(screen.getByRole('button', { name: 'Prepare cloud sync' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('locked or changed')
    expect(auth.syncToken).not.toHaveBeenCalled()
    expect(mocks.review).not.toHaveBeenCalled()
  })
})
