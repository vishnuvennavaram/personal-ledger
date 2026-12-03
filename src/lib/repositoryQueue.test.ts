import { Blob as NodeBlob, File as NodeFile } from 'node:buffer'
import { deleteDB, openDB } from 'idb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createBackupRepository, createCardRepository, createChitRepository,
  createEquitySipRepository, createHomeLoanRepository, createInsuranceRepository,
  createLedgerRepository, createLoanDocumentRepository, createLoanRepository, createLocalWriteQueue,
} from './db'
import type { PendingLedgerWrite } from './db'
import { exampleInput, exampleTransaction } from '../test/fixtures'
import { exampleLoanInput } from '../test/loanFixtures'
import { homeLoanInput } from '../test/homeLoanFixtures'
import { chitInput } from '../test/chitFixtures'
import { insuranceInput } from '../test/insuranceFixtures'

const name = 'personal-ledger-repository-queue-test'
const target = `${name}-restore`
const queue = createLocalWriteQueue(name)
const ledger = createLedgerRepository(name)

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-25T12:00:00Z'))
  vi.stubGlobal('Blob', NodeBlob)
  vi.stubGlobal('File', NodeFile)
})

afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  await Promise.all([deleteDB(name), deleteDB(target)])
})

async function lastWrite(): Promise<PendingLedgerWrite> {
  const operations = await queue.list()
  const last = operations.at(-1)
  if (!last) throw new Error('Expected a queued repository operation.')
  return last
}

describe('repository saves and automatic local queue', () => {
  it('queues transaction create/edit/delete as frozen ordered operations, but not stale edits', async () => {
    const saved = await ledger.add(exampleInput)
    const updated = await ledger.update(saved, { ...saved, description: 'Edited' })
    await expect(ledger.update(saved, exampleInput)).rejects.toThrow('changed')
    await ledger.remove(updated)
    expect((await queue.list()).map((operation) => operation.changes)).toEqual([
      [{ collection: 'transactions', record_id: saved.id, data: saved, deleted: false }],
      [{ collection: 'transactions', record_id: saved.id, data: updated, deleted: false }],
      [{ collection: 'transactions', record_id: saved.id, data: null, deleted: true }],
    ])
  })

  it('queues card payments and their linked expenses together on save/edit/delete', async () => {
    const cards = createCardRepository(name)
    const card = await cards.addCard('Test card')
    expect((await lastWrite()).changes).toEqual([
      { collection: 'creditCards', record_id: card.id, data: card, deleted: false },
    ])
    const payment = await cards.savePayment({
      cardId: card.id, month: '2026-10', date: '2026-10-20', amount_paise: 10000,
    })
    expect((await lastWrite()).changes).toMatchObject([
      { collection: 'cardPayments', record_id: payment.id, deleted: false },
      { collection: 'transactions', record_id: payment.id, deleted: false },
    ])
    const edited = await cards.savePayment({ ...payment, amount_paise: 12000 }, payment)
    expect((await lastWrite()).changes.map((change) => change.data?.amount_paise)).toEqual([12000, 12000])
    await cards.removePayment(edited)
    expect((await lastWrite()).changes).toEqual([
      { collection: 'cardPayments', record_id: payment.id, data: null, deleted: true },
      { collection: 'transactions', record_id: payment.id, data: null, deleted: true },
    ])
  })

  it('keeps P2P principal changes and attachment cascades in one operation', async () => {
    const loans = createLoanRepository(name)
    const documents = createLoanDocumentRepository(name)
    const loan = await loans.save(exampleLoanInput({ direction: 'lent' }))
    const created = await lastWrite()
    expect(created.changes.map((change) => change.collection)).toEqual(['loans', 'transactions'])
    const document = await documents.add(loan.id, new File(['agreement bytes'], 'agreement.pdf', { type: 'application/pdf' }))
    const attachment = await lastWrite()
    expect(attachment.changes).toEqual([])
    expect(attachment.attachments).toHaveLength(1)
    expect(attachment.attachments![0]).toMatchObject({ recordId: document.id, loanId: loan.id })
    expect(await attachment.attachments![0].document!.file.text()).toBe('agreement bytes')
    await loans.remove(loan)
    const removed = await lastWrite()
    expect(removed.changes).toEqual(created.changes.map((change) => ({ ...change, data: null, deleted: true })))
    expect(removed.attachments).toEqual([{ recordId: document.id, loanId: loan.id, document: null }])
    // Removing live bytes must not destroy the pending upload's bytes.
    expect(await (await queue.list())[1].attachments![0].document!.file.text()).toBe('agreement bytes')
  })

  it('queues individual attachment removal without treating it as JSON financial data', async () => {
    const loan = await createLoanRepository(name).save(exampleLoanInput())
    const documents = createLoanDocumentRepository(name)
    const document = await documents.add(loan.id, new File(['image'], 'receipt.png', { type: 'image/png' }))
    await documents.remove(document)
    expect(await lastWrite()).toMatchObject({
      changes: [], attachments: [{ recordId: document.id, loanId: loan.id, document: null }],
    })
  })

  it('queues SIP portfolio/contribution edits, fund removal and archived records with their history', async () => {
    const sip = createEquitySipRepository(name)
    const portfolio = await sip.savePortfolio({
      funds: [{ id: 'fund', name: 'Fund', monthly_amount_paise: 10000 }],
      current_value_paise: null, valuation_date: null, schedule_end_month: null,
    })
    expect((await lastWrite()).changes[0].collection).toBe('equityPortfolio')
    const contribution = await sip.saveContribution({
      allocations: [{ fundId: 'fund', amount_paise: 10000 }], date: '2026-10-01',
    })
    expect((await lastWrite()).changes.map((change) => change.collection)).toEqual(['equityContributions', 'transactions'])
    const edited = await sip.saveContribution({ ...contribution, allocations: [{ fundId: 'fund', amount_paise: 12000 }] }, contribution)
    expect((await lastWrite()).changes.map((change) => change.data?.amount_paise)).toEqual([12000, 12000])
    await sip.removeFund('fund', portfolio)
    expect((await lastWrite()).changes.map((change) => change.collection)).toEqual(['equityPortfolio', 'equityContributions'])
    expect((await lastWrite()).changes[1].data).toMatchObject({ archived: true, allocations: [], amount_paise: 12000 })
    const archived = (await sip.list()).contributions[0]
    await sip.removeContribution(archived)
    expect((await lastWrite()).changes.every((change) => change.deleted)).toBe(true)
    expect((await lastWrite()).changes.map((change) => change.record_id)).toEqual([edited.id, edited.transaction_id])
  })

  it('queues time-triggered SIP archiving only once', async () => {
    const sip = createEquitySipRepository(name)
    await sip.savePortfolio({
      funds: [{ id: 'fund', name: 'Fund', monthly_amount_paise: 10000 }],
      current_value_paise: null, valuation_date: null, schedule_end_month: null,
    })
    const saved = await sip.saveContribution({
      allocations: [{ fundId: 'fund', amount_paise: 10000 }], date: '2026-10-01',
    })
    vi.setSystemTime(new Date('2028-01-01T12:00:00Z'))
    await sip.list()
    expect((await lastWrite()).changes).toMatchObject([
      { collection: 'equityContributions', record_id: saved.id, data: { archived: true } },
    ])
    const count = (await queue.list()).length
    await sip.list()
    expect(await queue.list()).toHaveLength(count)
  })

  it('queues home/personal loan reconciliation, elapsed expenses and deletion without no-op reads', async () => {
    for (const id of ['primary', 'personal'] as const) {
      vi.setSystemTime(new Date('2026-10-25T12:00:00Z'))
      const loans = createHomeLoanRepository(name, id)
      const loan = await loans.save(homeLoanInput({ balance_date: '2026-10-01', first_emi_date: '2026-10-26' }))
      expect((await lastWrite()).changes).toMatchObject([{ collection: 'homeLoans', record_id: id, data: loan }])
      const count = (await queue.list()).length
      await loans.get()
      expect(await queue.list()).toHaveLength(count)
      const next = await loans.get('2026-10-26')
      expect((await lastWrite()).changes.map((change) => change.collection)).toEqual(['homeLoans', 'transactions'])
      expect((await lastWrite()).changes[1].data).toMatchObject({ home_loan_id: id, transaction_date: '2026-10-26' })
      vi.setSystemTime(new Date('2026-10-26T12:00:00Z'))
      await loans.remove(next!)
      expect((await lastWrite()).changes.every((change) => change.deleted)).toBe(true)
    }
  })

  it('queues explicit chit payments, corrections and closure with linked tombstones', async () => {
    const chits = createChitRepository(name)
    const saved = await chits.save(chitInput({ end_month: '2026-11' }))
    const count = (await queue.list()).length
    await chits.list()
    expect(await queue.list()).toHaveLength(count)
    const paid = await chits.pay(saved, '2026-08', 1000000)
    expect((await lastWrite()).changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ collection: 'transactions', record_id: `chit:${saved.id}:2026-08`, deleted: false }),
    ]))
    const edited = await chits.save({ ...paid, overrides: [{ month: '2026-08', amount_paise: 1200000 }] }, paid)
    expect((await lastWrite()).changes).toEqual(expect.arrayContaining([
      expect.objectContaining({
        collection: 'transactions', record_id: `chit:${saved.id}:2026-08`, deleted: false,
        data: expect.objectContaining({ amount_paise: 1200000 }),
      }),
    ]))
    vi.setSystemTime(new Date('2026-11-30T12:00:00Z'))
    const stillUnpaid = (await chits.list())[0]
    expect(stillUnpaid).toEqual(edited)
    const payout = await chits.close(stillUnpaid, 6000000, '2026-11-30')
    const closed = await lastWrite()
    expect(closed.changes).toEqual(expect.arrayContaining([
      { collection: 'chits', record_id: saved.id, data: null, deleted: true },
      { collection: 'transactions', record_id: payout.id, data: payout, deleted: false },
    ]))
    expect(closed.changes).toEqual(expect.arrayContaining([
      { collection: 'transactions', record_id: `chit:${saved.id}:2026-08`, data: null, deleted: true },
    ]))
  })

  it('queues insurance premium edits and removed linked expenses atomically', async () => {
    vi.setSystemTime(new Date('2026-11-01T12:00:00Z'))
    const insurance = createInsuranceRepository(name)
    const saved = await insurance.save(insuranceInput())
    const paid = await insurance.save({
      ...saved, payments: [{ id: 'premium', due_date: '2026-11-15', payment_date: '2026-10-20', amount_paise: 1400001 }],
    }, saved)
    expect((await lastWrite()).changes.map((change) => change.collection)).toEqual(['insurancePolicies', 'transactions'])
    const edited = await insurance.save({
      ...paid, payments: paid.payments.map((payment) => ({ ...payment, amount_paise: 1500000 })),
    }, paid)
    expect((await lastWrite()).changes[1].data?.amount_paise).toBe(1500000)
    const expense = (await ledger.list()).find((entry) => entry.insurance_payment_id === 'premium')!
    await ledger.remove(expense)
    expect((await lastWrite()).changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ collection: 'insurancePolicies', record_id: saved.id, data: expect.objectContaining({ payments: [] }) }),
      { collection: 'transactions', record_id: expense.id, data: null, deleted: true },
    ]))
    expect(edited.payments).toHaveLength(1)
  })

  it('queues a reversed chit installment and its updated chit together', async () => {
    const chits = createChitRepository(name)
    const chit = await chits.save(chitInput())
    const august = await chits.pay(chit, '2026-08', 1000000)
    await chits.pay(august, '2026-09', 1000000)
    const expense = (await ledger.list()).find((entry) => entry.transaction_date === '2026-08-01')!
    await ledger.remove(expense)
    expect((await lastWrite()).changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ collection: 'chits', record_id: chit.id, data: expect.objectContaining({ reversed_months: ['2026-08'] }) }),
      { collection: 'transactions', record_id: expense.id, data: null, deleted: true },
    ]))
    const backup = JSON.parse(await (await createBackupRepository(name).export()).text())
    await createBackupRepository(target).restore(backup)
    expect((await createChitRepository(target).list())[0].reversed_months).toEqual(['2026-08'])
    expect(await createLedgerRepository(target).list()).toHaveLength(1)
  })

  it('queues full restore additions together, skips identical retries, and preserves queue separation', async () => {
    const sip = createEquitySipRepository(name)
    await sip.savePortfolio({
      funds: [{ id: 'fund', name: 'Fund', monthly_amount_paise: 10000 }],
      current_value_paise: null, valuation_date: null, schedule_end_month: null,
    })
    await sip.saveContribution({ allocations: [{ fundId: 'fund', amount_paise: 10000 }], date: '2024-01-01' })
    await createHomeLoanRepository(name).save(homeLoanInput())
    const loan = await createLoanRepository(name).save(exampleLoanInput())
    await createLoanDocumentRepository(name).add(loan.id, new File(['bytes'], 'agreement.pdf', { type: 'application/pdf' }))
    const backup = JSON.parse(await (await createBackupRepository(name).export()).text())
    const restored = await createBackupRepository(target).restore(backup)
    const operations = await createLocalWriteQueue(target).list()
    expect(operations).toHaveLength(1)
    expect(operations[0].changes.length + operations[0].attachments!.length).toBe(restored.added)
    expect(await operations[0].attachments![0].document!.file.text()).toBe('bytes')
    await createBackupRepository(target).restore(backup)
    expect(await createLocalWriteQueue(target).list()).toEqual(operations)
  })

  it('rolls back both linked records and the outbox when queue persistence fails', async () => {
    const cards = createCardRepository(name)
    const card = await cards.addCard('Test card')
    const before = await queue.list()
    const add = IDBObjectStore.prototype.add
    const spy = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(function (
      this: IDBObjectStore, value: unknown, key?: IDBValidKey,
    ) {
      if (this.name === 'syncOutbox') throw new DOMException('Storage is full', 'QuotaExceededError')
      return add.call(this, value, key)
    })
    await expect(cards.savePayment({ cardId: card.id, month: '2026-10', date: '2026-10-20', amount_paise: 10000 }))
      .rejects.toThrow('Storage is full')
    spy.mockRestore()
    expect(await queue.list()).toEqual(before)
    expect((await cards.list()).payments).toEqual([])
    expect(await ledger.list()).toEqual([])
  })

  it('rejects an oversized atomic restore with no partial records or queued operations', async () => {
    const backup = JSON.parse(await (await createBackupRepository(name).export()).text())
    backup.stores.transactions = Array.from({ length: 1001 }, (_, index) => exampleTransaction({ id: `restore-${index}` }))
    await expect(createBackupRepository(target).restore(backup)).rejects.toThrow('1000')
    expect(await createLedgerRepository(target).list()).toEqual([])
    expect(await createLocalWriteQueue(target).list()).toEqual([])
  })

  it('queues exactly one winning revision for competing tab edits', async () => {
    const saved = await ledger.add(exampleInput)
    const results = await Promise.allSettled([
      ledger.update(saved, { ...saved, description: 'First tab' }),
      ledger.update(saved, { ...saved, description: 'Second tab' }),
    ])
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1)
    const operations = await queue.list()
    expect(operations).toHaveLength(2)
    expect((await ledger.list())[0]).toEqual(operations[1].changes[0].data)
  })

  it('rolls back partial automatic writes if a later saved contribution is corrupt', async () => {
    const sip = createEquitySipRepository(name)
    await sip.savePortfolio({
      funds: [{ id: 'fund', name: 'Fund', monthly_amount_paise: 10000 }],
      current_value_paise: null, valuation_date: null, schedule_end_month: null,
    })
    await sip.saveContribution({ allocations: [{ fundId: 'fund', amount_paise: 10000 }], date: '2026-10-01' })
    await sip.saveContribution({ allocations: [{ fundId: 'fund', amount_paise: 10000 }], date: '2026-10-02' })
    const database = await openDB(name)
    const contributions = await database.getAll('equityContributions')
    await database.delete('transactions', contributions[1].transaction_id)
    database.close()
    const before = await queue.list()
    vi.setSystemTime(new Date('2028-01-01T12:00:00Z'))
    await expect(sip.list()).rejects.toThrow('missing')
    expect(await queue.list()).toEqual(before)
    const reopened = await openDB(name)
    expect(await reopened.getAll('equityContributions')).toEqual(contributions)
    reopened.close()
  })
})
