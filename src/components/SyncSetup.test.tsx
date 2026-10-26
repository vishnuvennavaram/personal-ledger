import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SyncSetup } from './SyncSetup'
import { syncSetupRepository } from '../lib/db'

vi.mock('../lib/db', () => ({
  syncSetupRepository: { status: vi.fn(), review: vi.fn() },
}))

const counts = { financialRecords: 5, attachments: 1, attachmentBytes: 12, pendingOperations: 2 }

function backupFile(value = '{"format":"test"}') {
  const file = new File([value], 'backup.json', { type: 'application/json' })
  Object.defineProperty(file, 'text', { value: async () => value })
  return file
}

beforeEach(() => {
  vi.mocked(syncSetupRepository.status).mockReset().mockResolvedValue(counts)
  vi.mocked(syncSetupRepository.review).mockReset().mockResolvedValue({
    ...counts, records: [], pendingOperationIds: ['pending-a', 'pending-b'],
  })
})

describe('local-only sync preparation controls', () => {
  it('does not inspect financial storage until explicitly opened', async () => {
    render(<SyncSetup email="alice@example.com" />)
    expect(syncSetupRepository.status).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Prepare cloud sync' }))
    expect(await screen.findByText(/5 financial records/)).toBeInTheDocument()
    expect(screen.getByText(/Account: alice@example.com/)).toHaveTextContent('Sync is off')
    expect(syncSetupRepository.review).not.toHaveBeenCalled()
  })

  it('verifies a selected backup without restoring it or treating a download as verification', async () => {
    render(<SyncSetup email="alice@example.com" />)
    await userEvent.click(screen.getByRole('button', { name: 'Prepare cloud sync' }))
    await screen.findByText(/5 financial records/)
    expect(screen.getByRole('button', { name: 'Verify full backup' })).toBeDisabled()
    await userEvent.upload(screen.getByLabelText('Backup to verify'), backupFile())
    await userEvent.click(screen.getByRole('button', { name: 'Verify full backup' }))
    expect(await screen.findByRole('status')).toHaveTextContent('Backup matches the complete local ledger')
    expect(syncSetupRepository.review).toHaveBeenCalledWith({ format: 'test' })
    await userEvent.upload(screen.getByLabelText('Backup to verify'), backupFile('{"other":true}'))
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('makes replacement an explicit preview choice, never activation or persisted consent', async () => {
    render(<SyncSetup email="alice@example.com" />)
    await userEvent.click(screen.getByRole('button', { name: 'Prepare cloud sync' }))
    await screen.findByText(/5 financial records/)
    const local = screen.getByRole('radio', { name: /Keep this device/ })
    const cloud = screen.getByRole('radio', { name: /Keep the complete cloud/ })
    expect(local).not.toBeChecked()
    expect(cloud).not.toBeChecked()
    await userEvent.click(local)
    expect(screen.getByText(/Cloud-only records would be removed/)).toHaveTextContent('preview only')
    await userEvent.click(cloud)
    expect(screen.getByText(/Local-only records and pending saves/)).toHaveTextContent('after explicit confirmation')
    expect(syncSetupRepository.review).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Close sync preparation' }))
    await userEvent.click(screen.getByRole('button', { name: 'Prepare cloud sync' }))
    await screen.findByText(/5 financial records/)
    expect(screen.getByRole('radio', { name: /Keep the complete cloud/ })).not.toBeChecked()
  })

  it('surfaces read and verification failures with retry and clears stale verification', async () => {
    vi.mocked(syncSetupRepository.status).mockRejectedValueOnce(new Error('Storage unavailable'))
    render(<SyncSetup email="alice@example.com" />)
    await userEvent.click(screen.getByRole('button', { name: 'Prepare cloud sync' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Storage unavailable')
    await userEvent.click(screen.getByRole('button', { name: 'Refresh local status' }))
    await screen.findByText(/5 financial records/)
    await userEvent.upload(screen.getByLabelText('Backup to verify'), backupFile())
    await userEvent.click(screen.getByRole('button', { name: 'Verify full backup' }))
    await screen.findByRole('status')
    await userEvent.click(screen.getByRole('button', { name: 'Refresh local status' }))
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    vi.mocked(syncSetupRepository.review).mockRejectedValueOnce(new Error('Backup is stale'))
    await userEvent.click(screen.getByRole('button', { name: 'Verify full backup' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Backup is stale')
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('reports malformed JSON without sending it to the verifier', async () => {
    render(<SyncSetup email="alice@example.com" />)
    await userEvent.click(screen.getByRole('button', { name: 'Prepare cloud sync' }))
    await screen.findByText(/5 financial records/)
    await userEvent.upload(screen.getByLabelText('Backup to verify'), backupFile('not json'))
    await userEvent.click(screen.getByRole('button', { name: 'Verify full backup' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Backup verification failed')
    expect(syncSetupRepository.review).not.toHaveBeenCalled()
  })
})
