/// <reference types="node" />
import { Blob as NodeBlob, File as NodeFile } from 'node:buffer'
import { deleteDB, openDB } from 'idb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createLoanDocumentRepository, createLoanRepository } from './db'
import { maxDocumentSize, validateDocument } from './loanDocuments'
import { exampleLoanInput } from '../test/loanFixtures'

const name = 'loan-documents-test'
beforeEach(() => {
  vi.stubGlobal('File', NodeFile)
  vi.stubGlobal('Blob', NodeBlob)
})
afterEach(async () => { await deleteDB(name) })

describe('loan document storage', () => {
  it('upgrades v2 preserving loans and persists file bytes across connections', async () => {
    const old = await openDB(name, 2, { upgrade(db) {
      db.createObjectStore('transactions', { keyPath: 'id' }).createIndex('transaction_date', 'transaction_date')
      db.createObjectStore('loans', { keyPath: 'id' })
    } })
    old.close()
    const loans = createLoanRepository(name)
    const loan = await loans.save(exampleLoanInput())
    const docs = createLoanDocumentRepository(name)
    const file = new File(['%PDF-test'], 'agreement.pdf', { type: 'application/pdf' })
    const saved = await docs.add(loan.id, file)
    const reopened = (await createLoanDocumentRepository(name).list(loan.id))[0]
    expect(reopened.id).toBe(saved.id)
    expect(await reopened.file.text()).toBe('%PDF-test')
    expect(await loans.list()).toEqual([loan])
    await docs.remove(reopened)
    expect(await docs.list(loan.id)).toEqual([])
  })
  it('cascades deletion only for the selected loan and rejects orphan uploads', async () => {
    const loans = createLoanRepository(name)
    const one = await loans.save(exampleLoanInput())
    const two = await loans.save(exampleLoanInput({ name: 'Other loan' }))
    const docs = createLoanDocumentRepository(name)
    const file = new File(['image'], 'receipt.png', { type: 'image/png' })
    await docs.add(one.id, file)
    await docs.add(two.id, file)
    await loans.remove(one)
    expect(await docs.list(one.id)).toEqual([])
    expect(await docs.list(two.id)).toHaveLength(1)
    await expect(docs.add(one.id, file)).rejects.toThrow('no longer exists')
  })
  it('rejects unsupported empty and oversized files and accepts the exact size limit', () => {
    expect(() => validateDocument(new Blob(['html'], { type: 'text/html' }))).toThrow('Choose a PDF')
    expect(() => validateDocument(new Blob(['svg'], { type: 'image/svg+xml' }))).toThrow('SVG')
    expect(() => validateDocument(new Blob([], { type: 'application/pdf' }))).toThrow('nonempty')
    expect(() => validateDocument(new Blob([new Uint8Array(maxDocumentSize + 1)], { type: 'image/png' }))).toThrow('10 MB')
    expect(() => validateDocument(new Blob([new Uint8Array(maxDocumentSize)], { type: 'image/png' }))).not.toThrow()
  })
  it('reports aborted document saves without leaving partial records', async () => {
    const loan = await createLoanRepository(name).save(exampleLoanInput())
    const originalAdd = IDBObjectStore.prototype.add
    vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementationOnce(function (this: IDBObjectStore, value: unknown) {
      const request = originalAdd.call(this, value)
      this.transaction.abort()
      return request
    })
    const docs = createLoanDocumentRepository(name)
    await expect(docs.add(loan.id, new File(['pdf'], 'file.pdf', { type: 'application/pdf' }))).rejects.toMatchObject({ name: 'AbortError' })
    expect(await docs.list(loan.id)).toEqual([])
  })
})
