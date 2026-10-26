import { deleteDB, openDB } from 'idb'
import { Blob as NodeBlob } from 'node:buffer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DATABASE_NAME, ledgerRepository, cardRepository, backupRepository, loanRepository, loanDocumentRepository } from './db'
import { getLedgerDatabaseName, setLedgerDatabaseName, userDatabaseName } from './storageScope'
import { exampleInput } from '../test/fixtures'
import { exampleLoanInput } from '../test/loanFixtures'

const alice = '00000000-0000-4000-8000-000000000001'
const bob = '00000000-0000-4000-8000-000000000002'

beforeEach(() => vi.stubGlobal('Blob', NodeBlob))

afterEach(async () => {
  vi.unstubAllGlobals()
  setLedgerDatabaseName(null)
  await Promise.all([DATABASE_NAME, userDatabaseName(alice), userDatabaseName(bob)].map((name) => deleteDB(name)))
})

describe('account-scoped local data', () => {
  it('keeps old dummy records separate and restores each account’s own records on switching', async () => {
    const legacy = await ledgerRepository.add({ ...exampleInput, description: 'Legacy dummy' })
    setLedgerDatabaseName(userDatabaseName(alice))
    expect(await ledgerRepository.list()).toEqual([])
    const saved = await ledgerRepository.add({ ...exampleInput, description: 'Alice only' })
    await cardRepository.addCard('Alice card')
    const loan = await loanRepository.save(exampleLoanInput())
    const database = await openDB(getLedgerDatabaseName())
    await database.add('loanDocuments', {
      id: 'alice-document', loanId: loan.id, name: 'test.pdf',
      createdAt: new Date().toISOString(), file: new Blob(['dummy'], { type: 'application/pdf' }),
    })
    database.close()

    setLedgerDatabaseName(userDatabaseName(bob))
    expect(await ledgerRepository.list()).toEqual([])
    expect(await cardRepository.list()).toEqual({ cards: [], payments: [] })
    expect(await loanRepository.list()).toEqual([])
    expect(await loanDocumentRepository.list(loan.id)).toEqual([])
    const backup = JSON.parse(await (await backupRepository.export()).text())
    expect(Object.keys(backup.stores)).toHaveLength(10)
    expect(Object.values(backup.stores).every((entries) => Array.isArray(entries) && entries.length === 0)).toBe(true)

    setLedgerDatabaseName(userDatabaseName(alice))
    expect(await ledgerRepository.list()).toContainEqual(saved)
    expect((await cardRepository.list()).cards[0].name).toBe('Alice card')
    expect(await loanDocumentRepository.list(loan.id)).toHaveLength(1)
    const aliceBackup = JSON.parse(await (await backupRepository.export()).text())
    expect(aliceBackup.stores.loanDocuments[0].file.data).toBe(btoa('dummy'))
    setLedgerDatabaseName(DATABASE_NAME)
    expect(await ledgerRepository.list()).toEqual([legacy])
  })

  it('blocks default repositories when access is locked', async () => {
    setLedgerDatabaseName(null)
    await expect(ledgerRepository.add(exampleInput)).rejects.toThrow('Sign in')
    await expect(cardRepository.list()).rejects.toThrow('Sign in')
    await expect(backupRepository.export()).rejects.toThrow('Sign in')
    expect(() => userDatabaseName('../another-user')).toThrow('invalid ID')
  })

  it('rejects an in-progress database open if access is locked before it finishes', async () => {
    setLedgerDatabaseName(userDatabaseName(alice))
    const save = ledgerRepository.add(exampleInput)
    setLedgerDatabaseName(null)
    await expect(save).rejects.toThrow('account changed')
    setLedgerDatabaseName(userDatabaseName(alice))
    expect(await ledgerRepository.list()).toEqual([])
  })
})
