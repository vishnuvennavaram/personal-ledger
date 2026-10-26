import { Blob as NodeBlob } from 'node:buffer'
import { deleteDB, openDB } from 'idb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBackupRepository, createLedgerRepository, createLocalWriteQueue, createSyncSetupRepository } from './db'
import { exampleInput } from '../test/fixtures'
import { exampleLoan } from '../test/loanFixtures'
import { setLedgerDatabaseName } from './storageScope'

const name = 'personal-ledger-sync-setup-test'
const other = `${name}-other`
const ledger = createLedgerRepository(name)
const backup = createBackupRepository(name)
const setup = createSyncSetupRepository(name)
const queue = createLocalWriteQueue(name)

async function exported(): Promise<unknown> {
  return JSON.parse(await (await backup.export()).text())
}

beforeEach(() => { vi.stubGlobal('Blob', NodeBlob) })
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  await Promise.all([deleteDB(name), deleteDB(other)])
})

describe('read-only first-sync review', () => {
  it('reviews an empty device without creating a pending operation', async () => {
    expect(await setup.review(await exported())).toEqual({
      financialRecords: 0, attachments: 0, attachmentBytes: 0, pendingOperations: 0,
      records: [], pendingOperationIds: [],
    })
    expect(await queue.list()).toEqual([])
  })

  it('uses only the active account namespace and refuses access while locked', async () => {
    await ledger.add(exampleInput)
    const scoped = createSyncSetupRepository()
    setLedgerDatabaseName(name)
    expect(await scoped.status()).toMatchObject({ financialRecords: 1, pendingOperations: 1 })
    setLedgerDatabaseName(other)
    expect(await scoped.status()).toMatchObject({ financialRecords: 0, pendingOperations: 0 })
    setLedgerDatabaseName(null)
    await expect(scoped.status()).rejects.toThrow('Sign in')
    expect(await ledger.list()).toHaveLength(1)
    expect(await queue.list()).toHaveLength(1)
  })

  it('includes unchanged records absent from the queue and preserves exact pending operation IDs and payloads', async () => {
    const legacy = await ledger.add(exampleInput)
    const database = await openDB(name)
    await database.clear('syncOutbox')
    database.close()
    const recent = await ledger.add({ ...exampleInput, description: 'New queued record' })
    const pending = await queue.list()
    const review = await setup.review(await exported())
    expect(review.financialRecords).toBe(2)
    expect(review.records).toEqual(expect.arrayContaining([
      { collection: 'transactions', record: legacy },
      { collection: 'transactions', record: recent },
    ]))
    expect(review.pendingOperationIds).toEqual(pending.map((operation) => operation.operationId))
    expect(await queue.list()).toEqual(pending)
    expect(await ledger.list()).toHaveLength(2)
  })

  it('rejects stale, incomplete and foreign backups without changing local records or the queue', async () => {
    const empty = await exported()
    const saved = await ledger.add(exampleInput)
    const complete = await exported()
    const pending = await queue.list()
    await expect(setup.review(empty)).rejects.toThrow('does not match')
    await ledger.update(saved, { ...saved, description: 'Updated after backup' })
    const latest = await queue.list()
    await expect(setup.review(complete)).rejects.toThrow('does not match')
    expect(await queue.list()).toEqual(latest)
    expect(latest[0]).toEqual(pending[0])
    await expect(setup.review({ format: 'foreign' })).rejects.toThrow('not a supported')
    expect((await ledger.list())[0].description).toBe('Updated after backup')
  })

  it('verifies attachment bytes, not just filenames, sizes or MIME types', async () => {
    await ledger.list()
    const database = await openDB(name)
    const loan = exampleLoan({ direction: 'borrowed' })
    await database.add('loans', loan)
    await database.add('loanDocuments', {
      id: 'document-1', loanId: loan.id, name: 'agreement.pdf',
      createdAt: '2026-01-10T00:00:00.000Z',
      file: new Blob(['original'], { type: 'application/pdf' }),
    })
    database.close()
    const good = await exported()
    const review = await setup.review(good)
    expect(review).toMatchObject({ financialRecords: 1, attachments: 1, attachmentBytes: 8, pendingOperations: 0 })
    const altered = JSON.parse(JSON.stringify(good)) as {
      stores: { loanDocuments: { file: { data: string } }[] }
    }
    altered.stores.loanDocuments[0].file.data = btoa('modified')
    await expect(setup.review(altered)).rejects.toThrow('including attachment bytes')
    expect(await queue.list()).toEqual([])
  })

  it('rejects a matching backup with broken financial links', async () => {
    const saved = await ledger.add(exampleInput)
    const database = await openDB(name)
    await database.put('transactions', { ...saved, loan_id: 'missing-loan' })
    database.close()
    await expect(setup.review(await exported())).rejects.toThrow('orphaned module link')
    expect(await queue.list()).toHaveLength(1)
  })

  it('rejects a save committed while attachment bytes are being verified', async () => {
    await ledger.add(exampleInput)
    const input = await exported()
    const original = NodeBlob.prototype.arrayBuffer
    // A loan attachment makes verification await a byte read outside the read transaction.
    const database = await openDB(name)
    const loan = exampleLoan({ direction: 'borrowed' })
    await database.add('loans', loan)
    await database.add('loanDocuments', {
      id: 'document-1', loanId: loan.id, name: 'agreement.pdf',
      createdAt: '2026-01-10T00:00:00.000Z',
      file: new Blob(['bytes'], { type: 'application/pdf' }),
    })
    database.close()
    const withFile = await exported()
    let changed = false
    vi.spyOn(NodeBlob.prototype, 'arrayBuffer').mockImplementation(async function (this: NodeBlob) {
      if (!changed) {
        changed = true
        await ledger.add({ ...exampleInput, description: 'Concurrent edit' })
      }
      return original.call(this)
    })
    await expect(setup.review(withFile)).rejects.toThrow('changed during backup verification')
    expect(await ledger.list()).toHaveLength(2)
    expect(await queue.list()).toHaveLength(2)
    await expect(setup.review(input)).rejects.toThrow('does not match')
  })
})
