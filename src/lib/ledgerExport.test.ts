import { describe, expect, it } from 'vitest'
import type { LocalSyncRecord, PendingLedgerWrite } from './db'
import type { CloudSnapshot } from './sync'
import { ledgerCsv, ledgerPrintHtml, mergeLedgerExportRecords } from './ledgerExport'

const ownerId = '00000000-0000-4000-8000-000000000001'
const transaction = (id: string, description: string) => ({
  id, description, transaction_date: '2026-10-01', amount_paise: 1234,
})

function remote(collection: string, id: string, deleted = false): CloudSnapshot['records'][number] {
  return {
    collection: collection as CloudSnapshot['records'][number]['collection'],
    record_id: id,
    data: deleted ? null : { id },
    deleted,
    revision: 1,
    updated_at: '2026-10-01T00:00:00Z',
  }
}

describe('ledger exports', () => {
  it('combines cloud records with local additions and pending edits without reviving cloud deletions', () => {
    const local: LocalSyncRecord[] = [
      { collection: 'transactions', record: transaction('shared', 'Local edit') },
      { collection: 'transactions', record: transaction('new-local', 'Browser-only record') },
      { collection: 'transactions', record: transaction('deleted-remotely', 'Stale local copy') },
    ]
    const cloud: LocalSyncRecord[] = [
      { collection: 'transactions', record: transaction('shared', 'Server version') },
      { collection: 'transactions', record: transaction('server-only', 'Server-only record') },
      { collection: 'transactions', record: transaction('pending-delete', 'Pending server copy') },
    ]
    const snapshot: CloudSnapshot = {
      owner_id: ownerId,
      records: [
        remote('transactions', 'shared'),
        remote('transactions', 'server-only'),
        remote('transactions', 'pending-delete'),
        remote('transactions', 'deleted-remotely', true),
      ],
    }
    const pending: PendingLedgerWrite[] = [{
      operationId: 'pending',
      queuedAt: '2026-10-01T00:00:00Z',
      changes: [
        { collection: 'transactions', record_id: 'shared', data: transaction('shared', 'Local edit'), deleted: false },
        { collection: 'transactions', record_id: 'pending-delete', data: null, deleted: true },
      ],
    }]

    expect(mergeLedgerExportRecords(local, cloud, snapshot, pending)
      .map(({ record }) => record.description).sort()).toEqual([
      'Browser-only record', 'Local edit', 'Server-only record',
    ])
  })

  it('writes spreadsheet-safe CSV with currency in rupees and without attachment bytes', () => {
    const document: LocalSyncRecord = {
      collection: 'loanDocuments',
      record: {
        id: 'document', name: '=HYPERLINK("x")', loanId: 'loan', createdAt: '2026-10-01',
        file: new Blob(['private attachment contents'], { type: 'application/pdf' }),
      },
    }
    const csv = ledgerCsv([
      { collection: 'transactions', record: transaction('tx', 'Salary') },
      document,
    ])

    expect(csv).toContain('12.34')
    expect(csv).toContain("'=HYPERLINK")
    expect(csv).toContain('attachmentBytesIncluded')
    expect(csv).not.toContain('private attachment contents')
    expect(csv).toContain('amount_INR')
  })

  it('builds an escaped, printable report and identifies that it is not restorable', () => {
    const html = ledgerPrintHtml([{
      collection: 'transactions',
      record: transaction('tx', '<script>alert(1)</script>'),
    }], new Date('2026-10-01T00:00:00Z'))

    expect(html).toContain('This report is not restorable')
    expect(html).toContain('&lt;script&gt;')
    expect(html).not.toContain('<script>alert(1)</script>')
  })
})
