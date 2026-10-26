import { deleteDB, openDB } from 'idb'
import { Blob as NodeBlob } from 'node:buffer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBackupRepository, createLedgerRepository } from './db'
import { exampleInput } from '../test/fixtures'
import { exampleLoan } from '../test/loanFixtures'

const sourceName = 'personal-ledger-backup-source-test'
const targetName = 'personal-ledger-backup-target-test'
const sourceBackup = createBackupRepository(sourceName)
const targetBackup = createBackupRepository(targetName)

beforeEach(async () => {
  vi.stubGlobal('Blob', NodeBlob)
  await deleteDB(sourceName)
  await deleteDB(targetName)
})

afterEach(async () => {
  vi.unstubAllGlobals()
  await deleteDB(sourceName)
  await deleteDB(targetName)
})

describe('full ledger backup', () => {
  it('restores all records and attachments, then skips identical duplicates', async () => {
    const transaction = await createLedgerRepository(sourceName).add(exampleInput)
    const database = await openDB(sourceName, 12)
    const file = new Blob(['agreement contents'], { type: 'application/pdf' })
    const loan = exampleLoan()
    await Promise.all([
      database.add('loans', loan),
      database.add('loanDocuments', {
        id: 'document-1', loanId: loan.id, name: 'agreement.pdf',
        createdAt: '2026-01-10T00:00:00.000Z', file,
      }),
    ])
    database.close()

    const backup = JSON.parse(await (await sourceBackup.export()).text()) as unknown
    expect(await targetBackup.restore(backup)).toEqual({ added: 3, skipped: 0 })
    expect(await createLedgerRepository(targetName).list()).toEqual([transaction])
    const restoredDb = await openDB(targetName, 12)
    const restoredDocument = await restoredDb.get('loanDocuments', 'document-1')
    if (!restoredDocument) throw new Error('Expected restored loan attachment.')
    expect(restoredDocument.file.type).toBe('application/pdf')
    expect(await restoredDocument.file.text()).toBe('agreement contents')
    restoredDb.close()
    expect(await targetBackup.restore(backup)).toEqual({ added: 0, skipped: 3 })
  })

  it('rejects unsupported backups without changing the ledger', async () => {
    const record = await createLedgerRepository(targetName).add(exampleInput)
    await expect(targetBackup.restore({ format: 'other', version: 1 })).rejects.toThrow('not a supported')
    expect(await createLedgerRepository(targetName).list()).toEqual([record])
  })

  it('rejects malformed records before writing anything', async () => {
    await createLedgerRepository(sourceName).add(exampleInput)
    const backup = JSON.parse(await (await sourceBackup.export()).text()) as {
      stores: { transactions: Array<{ amount_paise: number }> }
    }
    backup.stores.transactions[0].amount_paise = 0

    await expect(targetBackup.restore(backup)).rejects.toThrow('positive, safe integer')
    expect(await createLedgerRepository(targetName).list()).toEqual([])
  })

  it('rejects conflicting IDs before adding any other records', async () => {
    const source = createLedgerRepository(sourceName)
    const first = await source.add(exampleInput)
    await source.add({ ...exampleInput, description: 'Second record' })
    const backup = JSON.parse(await (await sourceBackup.export()).text()) as {
      stores: { transactions: typeof first[] }
    }

    await createLedgerRepository(targetName).list()
    const targetDb = await openDB(targetName, 12)
    try {
      await targetDb.put('transactions', { ...first, description: 'Different saved value' })
    } finally {
      targetDb.close()
    }

    await expect(targetBackup.restore(backup)).rejects.toThrow('differs from the saved record')
    const records = await createLedgerRepository(targetName).list()
    expect(records).toHaveLength(1)
    expect(records[0].description).toBe('Different saved value')
  })
})
