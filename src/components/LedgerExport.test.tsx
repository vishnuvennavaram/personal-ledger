import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LocalSyncRecord } from '../lib/db'
import { LedgerExport } from './LedgerExport'

const mocks = vi.hoisted(() => ({ collect: vi.fn() }))
vi.mock('../lib/ledgerExportSource', () => ({ collectLedgerExportRecords: mocks.collect }))

const records: LocalSyncRecord[] = [{
  collection: 'transactions',
  record: { id: 'tx', transaction_date: '2026-10-01', description: 'Pay', amount_paise: 1250 },
}]

afterEach(() => vi.restoreAllMocks())

describe('ledger export controls', () => {
  it('downloads a CSV report, not a restorable backup', async () => {
    mocks.collect.mockResolvedValue(records)
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:ledger')
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.download).toMatch(/^personal-ledger-\d{4}-\d{2}-\d{2}\.csv$/)
    })
    const user = userEvent.setup()
    render(<LedgerExport />)
    await user.click(screen.getByRole('button', { name: 'Download CSV' }))
    expect(click).toHaveBeenCalledOnce()
    const blob = create.mock.calls[0][0] as Blob
    expect(blob.type).toBe('text/csv;charset=utf-8')
    expect(await blob.text()).toContain('Pay')
    expect(screen.getByRole('status')).toHaveTextContent('not restorable')
  })

  it('opens a print-ready report and invokes the browser PDF print flow', async () => {
    mocks.collect.mockResolvedValue(records)
    const printWindow = {
      document: { open: vi.fn(), write: vi.fn(), close: vi.fn() },
      focus: vi.fn(), print: vi.fn(), close: vi.fn(),
    } as unknown as Window
    const open = vi.spyOn(window, 'open').mockReturnValue(printWindow)
    const user = userEvent.setup()
    render(<LedgerExport />)
    await user.click(screen.getByRole('button', { name: 'Print / Save PDF' }))
    await waitFor(() => expect(printWindow.print).toHaveBeenCalledOnce())
    expect(open).toHaveBeenCalledWith('', '_blank')
    expect(printWindow.document.write).toHaveBeenCalledWith(expect.stringContaining('Personal Ledger export'))
    expect(screen.getByRole('status')).toHaveTextContent('Choose Save as PDF')
  })

  it('explains when a print window is blocked', () => {
    vi.spyOn(window, 'open').mockReturnValue(null)
    render(<LedgerExport />)
    fireEvent.click(screen.getByRole('button', { name: 'Print / Save PDF' }))
    expect(screen.getByRole('alert')).toHaveTextContent('Allow pop-ups')
    expect(mocks.collect).not.toHaveBeenCalled()
  })
})
