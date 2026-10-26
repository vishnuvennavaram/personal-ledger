import { openDB } from 'idb'
import type { DBSchema, IDBPTransaction } from 'idb'
import type { Transaction, TransactionInput } from '../types/transaction'
import { sortTransactions, validateInput } from './ledger'
import type { Loan, LoanInput } from '../types/loan'
import { validateLoan } from './loans'
import { validateDocument } from './loanDocuments'
import type { LoanDocument } from './loanDocuments'
import type { CardPayment, CardPaymentInput, CreditCard } from '../types/card'
import type { EquityContribution, EquityContributionInput, EquityPortfolio, EquityPortfolioInput } from '../types/equitySip'
import {
  contributionTotal,
  normalizeEquityContributions,
  normalizeEquityPortfolio,
  recentContributionDetailCutoff,
  validateEquityContribution,
  validateEquityPortfolio,
} from './equitySip'
import { isValidDate, todayLocal } from './ledger'
import type { HomeLoan, HomeLoanInput } from '../types/homeLoan'
import { calculateHomeLoan, validateHomeLoan } from './homeLoan'
import type { Chit, ChitInput } from '../types/chit'
import { chitNetPayout, chitSchedule, validateChit, validateChitClosure } from './chits'
import { formatMoney } from './money'
import type { InsuranceInput, InsurancePolicy } from '../types/insurance'
import { validateInsurance } from './insurance'
import { getLedgerDatabaseName, isCurrentLedgerDatabaseName } from './storageScope'

interface LedgerDatabase extends DBSchema {
  insurancePolicies: { key: string; value: InsurancePolicy }
  chits: { key: string; value: Chit }
  homeLoans: { key: HomeLoan['id']; value: HomeLoan }
  creditCards: { key: string; value: CreditCard }
  cardPayments: {
    key: string
    value: CardPayment
    indexes: { cardMonth: [string, string] }
  }
  equityContributions: {
    key: string
    value: EquityContribution
  }
  equityPortfolio: {
    key: 'primary'
    value: EquityPortfolio
  }
  loanDocuments: {
    key: string
    value: LoanDocument
    indexes: { loanId: string }
  }
  loans: {
    key: string
    value: Loan
  }
  transactions: {
    key: string
    value: Transaction
    indexes: { transaction_date: string }
  }
}

export const DATABASE_NAME = 'personal-ledger'
const conflictMessage = 'This transaction changed in another tab. Cancel this edit and reload the ledger before trying again.'

export function createId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  // getRandomValues also works on HTTP LAN origins used for iPhone testing.
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

async function connect(databaseName: string) {
  const resolvedName = databaseName === DATABASE_NAME ? getLedgerDatabaseName() : databaseName
  const database = await openDB<LedgerDatabase>(resolvedName, 12, {
    async upgrade(database, oldVersion, _newVersion, transaction) {
      if (oldVersion < 1) {
        const store = database.createObjectStore('transactions', { keyPath: 'id' })
        store.createIndex('transaction_date', 'transaction_date')
      }

      if (oldVersion < 2) database.createObjectStore('loans', { keyPath: 'id' })
      if (oldVersion < 3) database.createObjectStore('loanDocuments', { keyPath: 'id' }).createIndex('loanId', 'loanId')
      if (oldVersion < 4) {
        database.createObjectStore('creditCards', { keyPath: 'id' })
        database.createObjectStore('cardPayments', { keyPath: 'id' }).createIndex('cardMonth', ['cardId', 'month'], { unique: true })
      }
      if (oldVersion < 5) {
        database.createObjectStore('equityContributions', { keyPath: 'id' })
        database.createObjectStore('equityPortfolio', { keyPath: 'id' })
      }
      if (oldVersion < 10) database.createObjectStore('homeLoans', { keyPath: 'id' })
      if (oldVersion < 11) database.createObjectStore('chits', { keyPath: 'id' })
      if (oldVersion < 12) database.createObjectStore('insurancePolicies', { keyPath: 'id' })
      if (oldVersion < 6) {
        const contributions = transaction.objectStore('equityContributions')
        let hasLegacyContributions = false
        let contributionCursor = await contributions.openCursor()
        while (contributionCursor) {
          const cursor = contributionCursor
          const value = cursor.value as EquityContribution & { allocations?: EquityContribution['allocations'] }
          if (!value.allocations?.length) {
            hasLegacyContributions = true
            await cursor.update({
              ...value,
              allocations: [{ fundId: 'legacy-equity', amount_paise: value.amount_paise }],
            })
          }
          contributionCursor = await cursor.continue()
        }
        const portfolios = transaction.objectStore('equityPortfolio')
        let portfolioCursor = await portfolios.openCursor()
        while (portfolioCursor) {
          const cursor = portfolioCursor
          const value = cursor.value as EquityPortfolio & { funds?: EquityPortfolio['funds'] }
          if (!value.funds) {
            await cursor.update({
              ...value,
              funds: value.monthly_amount_paise || hasLegacyContributions
                ? [{ id: 'legacy-equity', name: 'Existing SIP', monthly_amount_paise: value.monthly_amount_paise ?? null }]
                : [],
            })
          }
          portfolioCursor = await cursor.continue()
        }
      }
      if (oldVersion < 7) {
        const transactions = transaction.objectStore('transactions')
        const contributions = transaction.objectStore('equityContributions')
        const portfolio = await transaction.objectStore('equityPortfolio').get('primary')
        const fundNames = new Map<string, string>(portfolio?.funds.map((fund) => [fund.id, fund.name]) ?? [])
        let cursor = await contributions.openCursor()
        while (cursor) {
          const contribution = cursor.value as EquityContribution
          const allocations: EquityContribution['allocations'] = []
          for (const allocation of contribution.allocations) {
            const transactionId = allocation.transaction_id ?? createId()
            const linkedTransaction: Transaction = {
              id: transactionId,
              type: 'investment',
              amount_paise: allocation.amount_paise,
              description: `${fundNames.get(allocation.fundId) ?? 'Equity'} SIP contribution`,
              category: 'Equity SIP',
              transaction_date: contribution.date,
              equity_contribution_id: contribution.id,
              equity_fund_id: allocation.fundId,
              created_at: contribution.created_at,
              updated_at: contribution.updated_at,
            }
            await transactions.put(linkedTransaction)
            allocations.push({ ...allocation, transaction_id: transactionId })
          }
          await cursor.update({ ...contribution, allocations })
          cursor = await cursor.continue()
        }
      }
      if (oldVersion < 9) {
        const transactions = transaction.objectStore('transactions')
        const contributions = transaction.objectStore('equityContributions')
        let contributionCursor = await contributions.openCursor()
        while (contributionCursor) {
          const contribution = contributionCursor.value as EquityContribution & { transaction_id?: string }
          if (!contribution.archived && contribution.allocations?.length) {
            const allocationTransactions = await Promise.all(contribution.allocations.map((allocation) =>
              allocation.transaction_id ? transactions.get(allocation.transaction_id) : undefined))
            if (allocationTransactions.some((linked) => !linked
              || linked.equity_contribution_id !== contribution.id)) {
              throw new Error('A SIP transaction-history entry is missing or invalid. Recovery is needed before updating this ledger.')
            }
          }
          const investment: Transaction = {
            id: createId(),
            type: 'investment',
            amount_paise: contribution.amount_paise,
            description: 'SIP contribution',
            category: 'SIP',
            transaction_date: contribution.date,
            equity_contribution_id: contribution.id,
            created_at: contribution.created_at,
            updated_at: contribution.updated_at,
          }
          await transactions.add(investment)
          for (const allocation of contribution.allocations ?? []) {
            if (allocation.transaction_id) await transactions.delete(allocation.transaction_id)
          }
          await contributionCursor.update({
            ...contribution,
            transaction_id: investment.id,
            allocations: (contribution.allocations ?? []).map(({ transaction_id: _transactionId, ...allocation }) => allocation),
          })
          contributionCursor = await contributionCursor.continue()
        }

        if (database.objectStoreNames.contains('loans')) {
          const loans = transaction.objectStore('loans')
          let loanCursor = await loans.openCursor()
          while (loanCursor) {
            const loan = loanCursor.value as Loan
            if (loan.direction === 'lent') {
              const investment: Transaction = {
                id: createId(),
                type: 'investment',
                amount_paise: loan.principal_paise,
                description: `${loan.name} principal lent`,
                category: 'P2P lending',
                transaction_date: loan.start_date,
                loan_id: loan.id,
                created_at: loan.created_at,
                updated_at: loan.updated_at,
              }
              await transactions.add(investment)
            }
            loanCursor = await loanCursor.continue()
          }
        }
      }
    },
    blocked() {
      window.dispatchEvent(new CustomEvent('ledger-storage-blocked'))
    },
  })
  if (databaseName === DATABASE_NAME && !isCurrentLedgerDatabaseName(resolvedName)) {
    database.close()
    throw new Error('The signed-in account changed. Reopen the ledger before continuing.')
  }
  return database
}

export function createLedgerRepository(databaseName = DATABASE_NAME) {
  return {
    async list(): Promise<Transaction[]> {
      await createHomeLoanRepository(databaseName).get()
      await createHomeLoanRepository(databaseName, 'personal').get()
      await createChitRepository(databaseName).list()
      const database = await connect(databaseName)
      try {
        const records = await database.getAll('transactions')
        for (const record of records) {
          validateInput(record)
          if (!record.id || !Number.isFinite(Date.parse(record.created_at))
            || !Number.isFinite(Date.parse(record.updated_at))) {
            throw new Error('A saved transaction is invalid. Do not clear browser data; recovery is needed.')
          }
        }
        return sortTransactions(records)
      } finally {
        database.close()
      }
    },

    async add(input: TransactionInput): Promise<Transaction> {
      const validated = validateInput(input)
      if (validated.type === 'investment') throw new Error('Record investment transactions from their owning section.')
      const timestamp = new Date().toISOString()
      const transaction: Transaction = {
        ...validated, id: createId(), created_at: timestamp, updated_at: timestamp,
      }
      const database = await connect(databaseName)
      try {
        await database.add('transactions', transaction)
        return transaction
      } finally {
        database.close()
      }
    },

    async update(original: Transaction, input: TransactionInput): Promise<Transaction> {
      const validated = validateInput(input)
      if (validated.type === 'investment') throw new Error('Investment transactions are managed from their owning section.')
      const database = await connect(databaseName)
      try {
        const transaction = database.transaction('transactions', 'readwrite')
        const current = await transaction.store.get(original.id)
        if (!current || current.updated_at !== original.updated_at) {
          await transaction.done
          throw new Error(conflictMessage)
        }
        if (current.card_payment_id) {
          await transaction.done
          throw new Error('Edit linked card payments from Credit Cards.')
        }
        if (current.home_loan_id) {
          await transaction.done
          throw new Error('Edit linked loan expenses from Loans.')
        }
        if (current.chit_id) {
          await transaction.done
          throw new Error('Edit linked chit investments from Chits.')
        }
        if (current.insurance_policy_id) {
          await transaction.done
          throw new Error('Edit linked premium payments from Insurance.')
        }
        if (current.equity_contribution_id) {
          await transaction.done
          throw new Error('Edit linked SIP contributions from SIP.')
        }
        if (current.loan_id) {
          await transaction.done
          throw new Error('Edit linked P2P investments from P2P.')
        }
        const updated: Transaction = {
          ...current, ...validated,
          updated_at: new Date(Math.max(Date.now(), Date.parse(current.updated_at) + 1)).toISOString(),
        }
        await Promise.all([transaction.store.put(updated), transaction.done])
        return updated
      } finally {
        database.close()
      }
    },

    async remove(original: Transaction): Promise<void> {
      const database = await connect(databaseName)
      try {
        const transaction = database.transaction('transactions', 'readwrite')
        const current = await transaction.store.get(original.id)
        if (!current || current.updated_at !== original.updated_at) {
          await transaction.done
          throw new Error(conflictMessage)
        }
        if (current.card_payment_id) {
          await transaction.done
          throw new Error('Delete linked card payments from Credit Cards.')
        }
        if (current.home_loan_id) {
          await transaction.done
          throw new Error('Delete linked loan expenses from Loans.')
        }
        if (current.chit_id) {
          await transaction.done
          throw new Error('Delete linked chit investments from Chits.')
        }
        if (current.insurance_policy_id) {
          await transaction.done
          throw new Error('Delete linked premium payments from Insurance.')
        }
        if (current.equity_contribution_id) {
          await transaction.done
          throw new Error('Delete linked SIP contributions from SIP.')
        }
        if (current.loan_id) {
          await transaction.done
          throw new Error('Delete linked P2P investments from P2P.')
        }
        await Promise.all([transaction.store.delete(original.id), transaction.done])
      } finally {
        database.close()
      }
    },
  }
}

export const ledgerRepository = createLedgerRepository()

export function createLoanRepository(databaseName = DATABASE_NAME) {
  return {
    async list(): Promise<Loan[]> {
      const database = await connect(databaseName)
      try {
        const loans = await database.getAll('loans')
        for (const loan of loans) {
          validateLoan(loan)
          if (!loan.id || !Number.isFinite(Date.parse(loan.updated_at)) || !Number.isFinite(Date.parse(loan.created_at))) {
            throw new Error('Invalid saved loan. Do not clear browser data; recovery is needed.')
          }
        }
        return loans.sort((a, b) => b.start_date.localeCompare(a.start_date))
      } finally {
        database.close()
      }
    },
    async save(input: LoanInput, original?: Loan): Promise<Loan> {
      const validated = validateLoan(input)
      const database = await connect(databaseName)
      try {
        const transaction = database.transaction(['loans', 'transactions'], 'readwrite')
        const loanStore = transaction.objectStore('loans')
        const transactionStore = transaction.objectStore('transactions')
        const current = original ? await loanStore.get(original.id) : undefined
        if (original && (!current || current.updated_at !== original.updated_at)) {
          await transaction.done
          throw new Error('This loan changed in another tab. Cancel and reload loans before trying again.')
        }
        const linkedInvestments = current
          ? (await transactionStore.getAll()).filter((item) => item.loan_id === current.id) : []
        if (linkedInvestments.length > 1
          || (current?.direction === 'lent' && (linkedInvestments.length !== 1
            || linkedInvestments[0].type !== 'investment'
            || linkedInvestments[0].category !== 'P2P lending'
            || linkedInvestments[0].amount_paise !== current.principal_paise
            || linkedInvestments[0].transaction_date !== current.start_date))
          || (current?.direction === 'borrowed' && linkedInvestments.length)) {
          await transaction.done
          throw new Error('The linked P2P investment is missing or invalid. Recovery is needed before changing this loan.')
        }
        const linkedInvestment = linkedInvestments[0]
        const timestamp = new Date().toISOString()
        const loan: Loan = {
          ...validated, id: current?.id ?? createId(),
          created_at: current?.created_at ?? timestamp,
          updated_at: current ? new Date(Math.max(Date.now(), Date.parse(current.updated_at) + 1)).toISOString() : timestamp,
        }
        const writes: Promise<unknown>[] = []
        try {
          writes.push(current ? loanStore.put(loan) : loanStore.add(loan))
          if (validated.direction === 'lent') {
            writes.push(transactionStore.put({
              id: linkedInvestment?.id ?? createId(),
              type: 'investment',
              amount_paise: validated.principal_paise,
              description: `${validated.name} principal lent`,
              category: 'P2P lending',
              transaction_date: validated.start_date,
              loan_id: loan.id,
              created_at: linkedInvestment?.created_at ?? timestamp,
              updated_at: loan.updated_at,
            } satisfies Transaction))
          } else if (linkedInvestment) {
            writes.push(transactionStore.delete(linkedInvestment.id))
          }
        } catch (reason) {
          const results = await Promise.allSettled([...writes, transaction.done])
          throw results.find((result): result is PromiseRejectedResult => result.status === 'rejected')?.reason ?? reason
        }
        await Promise.all([...writes, transaction.done])
        return loan
      } finally {
        database.close()
      }
    },
    async remove(original: Loan) {
      const database = await connect(databaseName)
      try {
        const transaction = database.transaction(['loans', 'loanDocuments', 'transactions'], 'readwrite')
        const loanStore = transaction.objectStore('loans')
        const transactionStore = transaction.objectStore('transactions')
        const current = await loanStore.get(original.id)
        if (!current || current.updated_at !== original.updated_at) {
          await transaction.done
          throw new Error('This loan changed in another tab. Cancel and reload loans before trying again.')
        }
        const linkedInvestments = (await transactionStore.getAll()).filter((item) => item.loan_id === current.id)
        if (linkedInvestments.length > 1
          || (current.direction === 'lent' && (linkedInvestments.length !== 1
            || linkedInvestments[0].type !== 'investment'
            || linkedInvestments[0].category !== 'P2P lending'
            || linkedInvestments[0].amount_paise !== current.principal_paise
            || linkedInvestments[0].transaction_date !== current.start_date))
          || (current.direction === 'borrowed' && linkedInvestments.length)) {
          await transaction.done
          throw new Error('The linked P2P investment is missing or invalid. Recovery is needed before deleting this loan.')
        }
        const documents = await transaction.objectStore('loanDocuments').index('loanId').getAllKeys(original.id)
        const writes: Promise<unknown>[] = []
        try {
          writes.push(loanStore.delete(original.id))
          for (const id of documents) writes.push(transaction.objectStore('loanDocuments').delete(id))
          for (const item of linkedInvestments) writes.push(transactionStore.delete(item.id))
        } catch (reason) {
          const results = await Promise.allSettled([...writes, transaction.done])
          throw results.find((result): result is PromiseRejectedResult => result.status === 'rejected')?.reason ?? reason
        }
        await Promise.all([...writes, transaction.done])
      } finally {
        database.close()
      }
    },
  }
}

export const loanRepository = createLoanRepository()

export function createLoanDocumentRepository(databaseName = DATABASE_NAME) {
  return {
    async list(loanId: string) {
      const database = await connect(databaseName)
      try {
        return await database.getAllFromIndex('loanDocuments', 'loanId', loanId)
      } finally {
        database.close()
      }
    },
    async add(loanId: string, file: File): Promise<LoanDocument> {
      validateDocument(file)
      const record: LoanDocument = {
        id: createId(), loanId, name: file.name, createdAt: new Date().toISOString(),
        file: file.slice(0, file.size, file.type),
      }
      const database = await connect(databaseName)
      try {
        const transaction = database.transaction(['loans', 'loanDocuments'], 'readwrite')
        if (!await transaction.objectStore('loans').get(loanId)) {
          await transaction.done
          throw new Error('This loan no longer exists. Reload loans before attaching a file.')
        }
        await Promise.all([transaction.objectStore('loanDocuments').add(record), transaction.done])
        return record
      } finally {
        database.close()
      }
    },
    async remove(record: LoanDocument) {
      const database = await connect(databaseName)
      try {
        const transaction = database.transaction('loanDocuments', 'readwrite')
        const current = await transaction.store.get(record.id)
        if (!current || current.loanId !== record.loanId) {
          await transaction.done
          throw new Error('This document was already removed. Reload documents.')
        }
        await Promise.all([transaction.store.delete(record.id), transaction.done])
      } finally {
        database.close()
      }
    },
  }
}

export const loanDocumentRepository = createLoanDocumentRepository()

export function createCardRepository(databaseName = DATABASE_NAME) {
  return {
    async list(range?: { from: string; to: string; cardId?: string }) {
      if (range && (!isValidDate(`${range.from}-01`) || !isValidDate(`${range.to}-01`) || range.from > range.to)) {
        throw new Error('Choose a valid card history range.')
      }
      const db = await connect(databaseName)
      try {
        const cards = await db.getAll('creditCards')
        const payments = range
          ? (await Promise.all(cards.filter((card) => !range.cardId || card.id === range.cardId).map((card) =>
            db.getAllFromIndex('cardPayments', 'cardMonth', IDBKeyRange.bound([card.id, range.from], [card.id, range.to])),
          ))).flat()
          : await db.getAll('cardPayments')
        return { cards, payments }
      } finally { db.close() }
    },
    async addCard(name: string) {
      const trimmed = name.trim()
      if (!trimmed || trimmed.length > 80) throw new Error('Enter a card name of 1 to 80 characters. Do not enter full card numbers or security codes.')
      const db = await connect(databaseName)
      try {
        const tx = db.transaction('creditCards', 'readwrite')
        const cards = await tx.store.getAll()
        if (cards.some((card) => card.name.toLowerCase() === trimmed.toLowerCase())) {
          await tx.done
          throw new Error('A card with that name already exists.')
        }
        const card = { id: createId(), name: trimmed }
        await Promise.all([tx.store.add(card), tx.done])
        return card
      } finally { db.close() }
    },
    async savePayment(input: CardPaymentInput, original?: CardPayment) {
      if (!isValidDate(`${input.month}-01`) || input.month > todayLocal().slice(0, 7)) throw new Error('Choose a valid month, not in the future.')
      if (!isValidDate(input.date) || input.date > todayLocal()) throw new Error('Choose a valid payment date on or before today.')
      validateInput({ type: 'expense', amount_paise: input.amount_paise, description: 'Card payment', category: 'Credit Card', transaction_date: input.date })
      const db = await connect(databaseName)
      try {
        const tx = db.transaction(['creditCards', 'cardPayments', 'transactions'], 'readwrite')
        const card = await tx.objectStore('creditCards').get(input.cardId)
        const current = original ? await tx.objectStore('cardPayments').get(original.id) : undefined
        const duplicate = await tx.objectStore('cardPayments').index('cardMonth').get([input.cardId, input.month])
        const linked = original ? await tx.objectStore('transactions').get(original.id) : undefined
        let error = ''
        if (!card) error = 'Card no longer exists. Reload cards.'
        else if (original && (!current || current.updated_at !== original.updated_at)) error = 'This payment changed in another tab. Cancel and reload cards.'
        else if (duplicate && duplicate.id !== original?.id) error = 'This card already has a payment for that month. Edit the existing payment.'
        else if (original && (!linked || linked.card_payment_id !== original.id)) error = 'Linked expense is missing or invalid. Recovery is needed before editing.'
        if (error || !card) { await tx.done; throw new Error(error) }
        const timestamp = new Date(Math.max(Date.now(), current ? Date.parse(current.updated_at) + 1 : 0)).toISOString()
        const payment: CardPayment = { ...input, id: original?.id ?? createId(), updated_at: timestamp }
        const expense: Transaction = {
          id: payment.id, card_payment_id: payment.id, type: 'expense',
          amount_paise: input.amount_paise, category: 'Credit Card',
          description: `${card.name} card payment - ${input.month}`,
          transaction_date: input.date, created_at: linked?.created_at ?? timestamp, updated_at: timestamp,
        }
        await Promise.all([
          tx.done,
          Promise.resolve().then(() => tx.objectStore('cardPayments').put(payment)),
          Promise.resolve().then(() => tx.objectStore('transactions').put(expense)),
        ])
        return payment
      } finally { db.close() }
    },
    async removePayment(original: CardPayment) {
      const db = await connect(databaseName)
      try {
        const tx = db.transaction(['cardPayments', 'transactions'], 'readwrite')
        const current = await tx.objectStore('cardPayments').get(original.id)
        const linked = await tx.objectStore('transactions').get(original.id)
        if (!current || current.updated_at !== original.updated_at) {
          await tx.done
          throw new Error('This payment changed in another tab. Cancel and reload cards.')
        }
        if (!linked || linked.card_payment_id !== current.id) {
          await tx.done
          throw new Error('Linked expense is missing or invalid. Recovery is needed before deleting.')
        }
        await Promise.all([
          tx.done,
          Promise.resolve().then(() => tx.objectStore('cardPayments').delete(current.id)),
          Promise.resolve().then(() => tx.objectStore('transactions').delete(current.id)),
        ])
      } finally { db.close() }
    },
  }
}

export const cardRepository = createCardRepository()

export function createEquitySipRepository(databaseName = DATABASE_NAME) {
  function validateSavedContribution(contribution: EquityContribution) {
    if (!contribution.archived) validateEquityContribution(contribution)
    if (!Number.isSafeInteger(contribution.amount_paise) || contribution.amount_paise <= 0
      || contribution.amount_paise !== contributionTotal(contribution.allocations)
        + (contribution.unallocated_amount_paise ?? 0)) {
      throw new Error('Invalid saved SIP contribution total. Do not clear browser data; recovery is needed.')
    }
    if (!contribution.id || !Number.isFinite(Date.parse(contribution.created_at))
      || !Number.isFinite(Date.parse(contribution.updated_at))) {
      throw new Error('Invalid saved SIP contribution. Do not clear browser data; recovery is needed.')
    }
  }

  function validateLinkedInvestment(contribution: EquityContribution, transaction?: Transaction) {
    if (!contribution.transaction_id || !transaction
      || transaction.id !== contribution.transaction_id
      || transaction.equity_contribution_id !== contribution.id
      || transaction.type !== 'investment'
      || transaction.amount_paise !== contribution.amount_paise
      || transaction.category !== 'SIP'
      || transaction.transaction_date !== contribution.date) {
      throw new Error('A SIP investment-history entry is missing or invalid. Recovery is needed before changing this contribution.')
    }
  }

  function validateSavedPortfolio(portfolio: EquityPortfolio) {
    validateEquityPortfolio(normalizeEquityPortfolio(portfolio, [])!)
    if (portfolio.id !== 'primary' || !Number.isFinite(Date.parse(portfolio.created_at))
      || !Number.isFinite(Date.parse(portfolio.updated_at))) {
      throw new Error('Invalid saved SIP portfolio. Do not clear browser data; recovery is needed.')
    }
  }

  return {
    async list(): Promise<{ portfolio: EquityPortfolio | null; contributions: EquityContribution[] }> {
      const db = await connect(databaseName)
      try {
        const tx = db.transaction(['equityPortfolio', 'equityContributions', 'transactions'], 'readwrite')
        const portfolio = await tx.objectStore('equityPortfolio').get('primary')
        const contributions = normalizeEquityContributions(await tx.objectStore('equityContributions').getAll())
        const transactionStore = tx.objectStore('transactions')
        const cutoff = recentContributionDetailCutoff()
        for (const contribution of contributions) {
          if (contribution.date >= cutoff || contribution.archived) continue
          if (contribution.transaction_id) {
            const linked = await transactionStore.get(contribution.transaction_id)
            validateLinkedInvestment(contribution, linked)
          } else {
            throw new Error('A SIP investment-history entry is missing. Recovery is needed before archiving this contribution.')
          }
          await tx.objectStore('equityContributions').put({
            ...contribution,
            allocations: [],
            archived: true,
            unallocated_amount_paise: contribution.amount_paise,
            updated_at: new Date().toISOString(),
          })
        }
        await tx.done
        const transactions = await db.getAll('transactions')
        const normalizedContributions = normalizeEquityContributions(
          await db.getAll('equityContributions'),
        )
        const normalizedPortfolio = normalizeEquityPortfolio(portfolio ?? null, normalizedContributions)
        const transactionsById = new Map(transactions.map((transaction) => [transaction.id, transaction]))
        if (normalizedPortfolio) validateSavedPortfolio(normalizedPortfolio)
        for (const contribution of normalizedContributions) {
          validateSavedContribution(contribution)
          if (contribution.transaction_id) validateLinkedInvestment(contribution, transactionsById.get(contribution.transaction_id))
        }
        for (const transaction of transactions) {
          if (transaction.equity_contribution_id
            && !normalizedContributions.some((contribution) => contribution.id === transaction.equity_contribution_id
              && contribution.transaction_id === transaction.id)) {
            throw new Error('A SIP investment-history entry has no contribution record. Recovery is needed.')
          }
        }
        return {
          portfolio: normalizedPortfolio,
          contributions: normalizedContributions.sort((a, b) => b.date.localeCompare(a.date) || b.created_at.localeCompare(a.created_at)),
        }
      } finally {
        db.close()
      }
    },

    async saveContribution(input: EquityContributionInput, original?: EquityContribution): Promise<EquityContribution> {
      const validated = validateEquityContribution(input)
      const db = await connect(databaseName)
      try {
        const tx = db.transaction(['equityContributions', 'equityPortfolio', 'transactions'], 'readwrite')
        const contributionStore = tx.objectStore('equityContributions')
        const transactionStore = tx.objectStore('transactions')
        const current = original ? await contributionStore.get(original.id) : undefined
        const portfolio = await tx.objectStore('equityPortfolio').get('primary')
        const normalizedPortfolio = normalizeEquityPortfolio(portfolio ?? null, original ? [original] : [])
        const activeFundIds = new Set(normalizedPortfolio?.funds
          .filter((fund) => fund.monthly_amount_paise !== null).map((fund) => fund.id) ?? [])
        const configuredFundIds = new Set(normalizedPortfolio?.funds.map((fund) => fund.id) ?? [])
        if (original && (!current || current.updated_at !== original.updated_at)) {
          await tx.done
          throw new Error('This contribution changed in another tab. Cancel and reload SIP.')
        }
        if (current?.archived) {
          await tx.done
          throw new Error('Only SIP details from the past 12 months can be edited.')
        }
        const eligibleFundIds = original ? configuredFundIds : activeFundIds
        if (!validated.allocations.every((allocation) => eligibleFundIds.has(allocation.fundId))) {
          await tx.done
          throw new Error('Contributions can only be recorded for funds with a planned monthly SIP. Update portfolio settings and reload.')
        }
        const timestamp = new Date(Math.max(Date.now(), current ? Date.parse(current.updated_at) + 1 : 0)).toISOString()
        const createdAt = current?.created_at ?? timestamp
        const hiddenAmount = current?.unallocated_amount_paise ?? 0
        const totalAmount = hiddenAmount + contributionTotal(validated.allocations)
        if (!Number.isSafeInteger(totalAmount)) {
          await tx.done
          throw new Error('Combined contribution exceeds the safe storage limit.')
        }
        const archived = validated.date < recentContributionDetailCutoff()
        const allocations = archived ? [] : validated.allocations
        const contribution: EquityContribution = {
          ...validated, allocations,
          transaction_id: current?.transaction_id ?? createId(),
          id: current?.id ?? createId(),
          amount_paise: totalAmount,
          archived,
          unallocated_amount_paise: archived ? totalAmount : hiddenAmount || undefined,
          created_at: createdAt, updated_at: timestamp,
        }
        const currentTransaction = current?.transaction_id
          ? await transactionStore.get(current.transaction_id) : undefined
        if (current?.transaction_id) validateLinkedInvestment(current, currentTransaction)
        const linkedTransaction: Transaction = {
          id: contribution.transaction_id!,
          type: 'investment',
          amount_paise: totalAmount,
          description: 'SIP contribution',
          category: 'SIP',
          transaction_date: validated.date,
          equity_contribution_id: contribution.id,
          created_at: currentTransaction?.created_at ?? timestamp,
          updated_at: timestamp,
        }
        await transactionStore.put(linkedTransaction)
        await Promise.all([contributionStore.put(contribution), tx.done])
        return contribution
      } finally {
        db.close()
      }
    },

    async removeContribution(original: EquityContribution): Promise<void> {
      const db = await connect(databaseName)
      try {
        const tx = db.transaction(['equityContributions', 'transactions'], 'readwrite')
        const current = await tx.objectStore('equityContributions').get(original.id)
        if (!current || current.updated_at !== original.updated_at) {
          await tx.done
          throw new Error('This contribution changed in another tab. Cancel and reload SIP.')
        }
        const transactionStore = tx.objectStore('transactions')
        const linked = current.transaction_id ? await transactionStore.get(current.transaction_id) : undefined
        if (current.transaction_id) validateLinkedInvestment(current, linked)
        await Promise.all([
          tx.objectStore('equityContributions').delete(current.id),
          ...(current.transaction_id ? [transactionStore.delete(current.transaction_id)] : []),
          tx.done,
        ])
      } finally {
        db.close()
      }
    },

    async savePortfolio(input: EquityPortfolioInput, original?: EquityPortfolio): Promise<EquityPortfolio> {
      const validated = validateEquityPortfolio(input)
      const db = await connect(databaseName)
      try {
        const tx = db.transaction('equityPortfolio', 'readwrite')
        const current = await tx.store.get('primary')
        if (original && (!current || current.updated_at !== original.updated_at)) {
          await tx.done
          throw new Error('This portfolio changed in another tab. Cancel and reload SIP.')
        }
        if (!original && current) {
          await tx.done
          throw new Error('The portfolio was saved in another tab. Reload SIP before saving again.')
        }
        const timestamp = new Date(Math.max(Date.now(), current ? Date.parse(current.updated_at) + 1 : 0)).toISOString()
        const portfolio: EquityPortfolio = {
          ...validated, id: 'primary',
          created_at: current?.created_at ?? timestamp, updated_at: timestamp,
        }
        await Promise.all([tx.store.put(portfolio), tx.done])
        return portfolio
      } finally {
        db.close()
      }
    },

    async removeFund(fundId: string, original: EquityPortfolio): Promise<EquityPortfolio> {
      const db = await connect(databaseName)
      try {
        const tx = db.transaction(['equityPortfolio', 'equityContributions', 'transactions'], 'readwrite')
        const store = tx.objectStore('equityPortfolio')
        const current = await store.get('primary')
        if (!current || current.updated_at !== original.updated_at) {
          await tx.done
          throw new Error('This portfolio changed in another tab. Reload SIP before removing a fund.')
        }
        if (!original.funds.some((fund) => fund.id === fundId)) {
          await tx.done
          throw new Error('This fund no longer exists. Reload SIP.')
        }
        const timestamp = new Date(Math.max(Date.now(), Date.parse(current.updated_at) + 1)).toISOString()
        const portfolio: EquityPortfolio = {
          ...normalizeEquityPortfolio(current, [])!,
          funds: original.funds.filter((fund) => fund.id !== fundId),
          schedule_end_month: original.funds.filter((fund) => fund.id !== fundId)
            .some((fund) => fund.monthly_amount_paise !== null) ? original.schedule_end_month : null,
          updated_at: timestamp,
        }
        const contributions = normalizeEquityContributions(await tx.objectStore('equityContributions').getAll())
        const affected = contributions.filter((item) => item.allocations.some((allocation) => allocation.fundId === fundId))
        const updates = affected.map((item) => {
          const allocations = item.allocations.filter((allocation) => allocation.fundId !== fundId)
          const removedAmount = item.allocations
            .filter((allocation) => allocation.fundId === fundId)
            .reduce((total, allocation) => total + allocation.amount_paise, 0)
          return {
            ...item,
            allocations,
            archived: item.archived || allocations.length === 0,
            unallocated_amount_paise: (item.unallocated_amount_paise ?? 0) + removedAmount,
            updated_at: timestamp,
          }
        })
        const transactionStore = tx.objectStore('transactions')
        for (const item of affected) {
          if (item.transaction_id) {
            validateLinkedInvestment(item, await transactionStore.get(item.transaction_id))
          }
        }
        await Promise.all([
          store.put(portfolio),
          ...updates.map((item) => tx.objectStore('equityContributions').put(item)),
          tx.done,
        ])
        return portfolio
      } finally {
        db.close()
      }
    },
  }
}

export const equitySipRepository = createEquitySipRepository()

type HomeLoanTransaction = IDBPTransaction<LedgerDatabase, ['homeLoans', 'transactions'], 'readwrite'>

function homeLoanExpenses(loan: HomeLoan, through: string) {
  return calculateHomeLoan(loan, through).rows.filter((row) => row.date <= through).map((row) => ({
    id: `home-loan:${loan.id}:${row.id}`,
    home_loan_id: loan.id,
    type: 'expense' as const,
    amount_paise: row.amount_paise,
    category: loan.id === 'personal' ? 'Personal Loan' : 'Home Loan',
    description: `${loan.name} ${row.kind === 'emi' ? 'EMI (assumed paid)' : 'part payment'}`,
    transaction_date: row.date,
  }))
}

async function reconcileHomeLoan(tx: HomeLoanTransaction, current: HomeLoan | undefined, next: HomeLoan | null, id: HomeLoan['id']) {
  const store = tx.objectStore('transactions')
  const linked = (await store.getAll()).filter((record) => record.home_loan_id === id)
  const expected = current ? homeLoanExpenses(current, current.expenses_through) : []
  if (linked.length !== expected.length || expected.some((entry) => !linked.some((record) =>
    record.id === entry.id && record.home_loan_id === id && record.type === 'expense'
      && record.amount_paise === entry.amount_paise && record.category === entry.category
      && record.transaction_date === entry.transaction_date && record.description === entry.description))) {
    await tx.done
    throw new Error('Linked home-loan expenses are missing or invalid. Recovery is needed before changing this loan.')
  }
  const entries = next ? homeLoanExpenses(next, next.expenses_through) : []
  const nextIds = new Set(entries.map((entry) => entry.id))
  const timestamp = next?.updated_at ?? new Date().toISOString()
  await Promise.all([
    tx.done,
    ...linked.filter((entry) => !nextIds.has(entry.id)).map((entry) =>
      Promise.resolve().then(() => store.delete(entry.id))),
    ...entries.map((entry) => Promise.resolve().then(() => {
      const existing = linked.find((record) => record.id === entry.id)
      if (existing && existing.description === entry.description && existing.amount_paise === entry.amount_paise
        && existing.transaction_date === entry.transaction_date) return
      return store.put({
        ...entry, created_at: existing?.created_at ?? timestamp, updated_at: timestamp,
      })
    })),
    Promise.resolve().then(async () => {
      if (next) {
        if (next.updated_at !== current?.updated_at) await tx.objectStore('homeLoans').put(next)
      } else if (current) await tx.objectStore('homeLoans').delete(id)
    }),
  ])
}

function validateSavedHomeLoan(loan: HomeLoan, today: string) {
  validateHomeLoan(loan, today)
  if (!['primary', 'personal'].includes(loan.id) || !isValidDate(loan.expenses_through) || loan.expenses_through > today
    || !Number.isFinite(Date.parse(loan.created_at)) || !Number.isFinite(Date.parse(loan.updated_at))) {
    throw new Error('Invalid saved home loan. Do not clear browser data; recovery is needed.')
  }
}

export function createHomeLoanRepository(databaseName = DATABASE_NAME, id: HomeLoan['id'] = 'primary') {
  return {
    async get(today = todayLocal()): Promise<HomeLoan | null> {
      const db = await connect(databaseName)
      try {
        const tx = db.transaction(['homeLoans', 'transactions'], 'readwrite')
        const current = await tx.objectStore('homeLoans').get(id)
        if (current) validateSavedHomeLoan(current, today)
        const next = current ? {
          ...current, expenses_through: today,
          updated_at: today === current.expenses_through ? current.updated_at
            : new Date(Math.max(Date.now(), Date.parse(current.updated_at) + 1)).toISOString(),
        } : null
        await reconcileHomeLoan(tx, current, next, id)
        return next
      } finally { db.close() }
    },
    async save(input: HomeLoanInput, original?: HomeLoan, today = todayLocal()): Promise<HomeLoan> {
      const validated = validateHomeLoan(input, today)
      calculateHomeLoan(validated, today)
      const db = await connect(databaseName)
      try {
        const tx = db.transaction(['homeLoans', 'transactions'], 'readwrite')
        const current = await tx.objectStore('homeLoans').get(id)
        if (current ? !original || original.id !== id || original.updated_at !== current.updated_at : !!original) {
          await tx.done
          throw new Error('This loan changed in another tab. Cancel and reload Loans.')
        }
        if (current) validateSavedHomeLoan(current, today)
        const timestamp = new Date(Math.max(Date.now(), current ? Date.parse(current.updated_at) + 1 : 0)).toISOString()
        const saved: HomeLoan = {
          ...validated, id, expenses_through: today,
          created_at: current?.created_at ?? timestamp, updated_at: timestamp,
        }
        await reconcileHomeLoan(tx, current, saved, id)
        return saved
      } finally { db.close() }
    },
    async remove(original: HomeLoan): Promise<void> {
      const db = await connect(databaseName)
      try {
        const tx = db.transaction(['homeLoans', 'transactions'], 'readwrite')
        const current = await tx.objectStore('homeLoans').get(id)
        if (!current || original.id !== id || current.updated_at !== original.updated_at) {
          await tx.done
          throw new Error('This loan changed in another tab. Cancel and reload Loans.')
        }
        validateSavedHomeLoan(current, todayLocal())
        await reconcileHomeLoan(tx, current, null, id)
      } finally { db.close() }
    },
  }
}

export const homeLoanRepository = createHomeLoanRepository()
export const personalLoanRepository = createHomeLoanRepository(DATABASE_NAME, 'personal')

type ChitTransaction = IDBPTransaction<LedgerDatabase, ['chits', 'transactions'], 'readwrite'>

function chitInvestments(chit: Chit) {
  return chitSchedule(chit).filter((entry) => entry.month <= chit.posted_through && entry.amount_paise > 0)
    .map((entry) => ({
      id: `chit:${chit.id}:${entry.month}`, chit_id: chit.id, type: 'investment' as const,
      category: 'Chit fund', description: `${chit.name} installment (assumed paid)`,
      transaction_date: `${entry.month}-01`, amount_paise: entry.amount_paise,
    }))
}

function validateSavedChit(chit: Chit, today: string) {
  validateChit(chit, today)
  if (!chit.id || !isValidDate(`${chit.posted_through}-01`) || chit.posted_through > today.slice(0, 7)
    || !Number.isFinite(Date.parse(chit.created_at)) || !Number.isFinite(Date.parse(chit.updated_at))) {
    throw new Error('Invalid saved chit. Do not clear browser data; recovery is needed.')
  }
}

async function reconcileChits(tx: ChitTransaction, current: Chit[], next: Chit[], payout?: Transaction) {
  const store = tx.objectStore('transactions')
  const linked = (await store.getAll()).filter((record) => record.chit_id)
  const expected = current.flatMap(chitInvestments)
  if (linked.length !== expected.length || expected.some((entry) => !linked.some((record) =>
    record.id === entry.id && record.chit_id === entry.chit_id && record.type === entry.type
      && record.category === entry.category && record.description === entry.description
      && record.transaction_date === entry.transaction_date && record.amount_paise === entry.amount_paise))) {
    await tx.done
    throw new Error('Linked chit investments are missing or invalid. Recovery is needed before changing chits.')
  }
  const desired = next.flatMap(chitInvestments)
  const desiredIds = new Set(desired.map((entry) => entry.id))
  const timestamp = new Date().toISOString()
  await Promise.all([
    tx.done,
    ...linked.filter((entry) => !desiredIds.has(entry.id)).map((entry) =>
      Promise.resolve().then(() => store.delete(entry.id))),
    ...desired.map((entry) => Promise.resolve().then(() => {
      const existing = linked.find((record) => record.id === entry.id)
      if (existing && existing.amount_paise === entry.amount_paise && existing.description === entry.description) return
      return store.put({ ...entry, created_at: existing?.created_at ?? timestamp, updated_at: timestamp })
    })),
    ...current.filter((chit) => !next.some((record) => record.id === chit.id)).map((chit) =>
      Promise.resolve().then(() => tx.objectStore('chits').delete(chit.id))),
    ...next.filter((chit) => !current.some((record) => record.id === chit.id && record.updated_at === chit.updated_at))
      .map((chit) => Promise.resolve().then(() => tx.objectStore('chits').put(chit))),
    Promise.resolve().then(() => payout ? store.add(payout) : undefined),
  ])
}

export function createChitRepository(databaseName = DATABASE_NAME) {
  return {
    async list(today = todayLocal()): Promise<Chit[]> {
      if (!isValidDate(today)) throw new Error('Choose a valid chit posting date.')
      const db = await connect(databaseName)
      try {
        const tx = db.transaction(['chits', 'transactions'], 'readwrite')
        const current = await tx.objectStore('chits').getAll()
        for (const chit of current) validateSavedChit(chit, today)
        const month = today.slice(0, 7)
        const next = current.map((chit) => chit.posted_through === month ? chit : {
          ...chit, posted_through: month,
          updated_at: new Date(Math.max(Date.now(), Date.parse(chit.updated_at) + 1)).toISOString(),
        })
        await reconcileChits(tx, current, next)
        return next.sort((a, b) => a.start_month.localeCompare(b.start_month) || a.name.localeCompare(b.name))
      } finally { db.close() }
    },
    async save(input: ChitInput, original?: Chit): Promise<Chit> {
      const validated = validateChit(input)
      const db = await connect(databaseName)
      try {
        const tx = db.transaction(['chits', 'transactions'], 'readwrite')
        const all = await tx.objectStore('chits').getAll()
        for (const chit of all) validateSavedChit(chit, todayLocal())
        const current = original ? all.find((chit) => chit.id === original.id) : undefined
        if (original && (!current || current.updated_at !== original.updated_at)) {
          await tx.done
          throw new Error('This chit changed in another tab. Cancel and reload Chits.')
        }
        const timestamp = new Date(Math.max(Date.now(), current ? Date.parse(current.updated_at) + 1 : 0)).toISOString()
        const saved: Chit = {
          ...validated, id: current?.id ?? createId(), posted_through: todayLocal().slice(0, 7),
          created_at: current?.created_at ?? timestamp, updated_at: timestamp,
        }
        await reconcileChits(tx, all, [...all.filter((chit) => chit.id !== saved.id), saved])
        return saved
      } finally { db.close() }
    },
    async close(original: Chit, totalPayout: number, date: string, charges = 0, earlyApproved = false): Promise<Transaction> {
      validateChitClosure(original, date, totalPayout, todayLocal(), earlyApproved)
      const netPayout = chitNetPayout(totalPayout, charges)
      const db = await connect(databaseName)
      try {
        const tx = db.transaction(['chits', 'transactions'], 'readwrite')
        const all = await tx.objectStore('chits').getAll()
        for (const chit of all) validateSavedChit(chit, todayLocal())
        const current = all.find((chit) => chit.id === original.id)
        if (!current || current.updated_at !== original.updated_at) {
          await tx.done
          throw new Error('This chit changed in another tab. Cancel and reload Chits.')
        }
        validateChitClosure(current, date, totalPayout, todayLocal(), earlyApproved)
        const timestamp = new Date().toISOString()
        const income: Transaction = {
          id: `chit-payout:${current.id}`, type: 'income', category: 'Chit payout',
          description: `${current.name} final payout${charges ? ` (gross ${formatMoney(totalPayout)}, charges ${formatMoney(charges)})` : ''}`,
          amount_paise: netPayout, transaction_date: date,
          created_at: timestamp, updated_at: timestamp,
        }
        await reconcileChits(tx, all, all.filter((chit) => chit.id !== current.id), income)
        return income
      } finally { db.close() }
    },
  }
}

export const chitRepository = createChitRepository()

function insuranceExpenses(policy: InsurancePolicy) {
  return policy.payments.map((payment) => ({
    id: `insurance:${policy.id}:${payment.id}`, insurance_policy_id: policy.id,
    insurance_payment_id: payment.id, type: 'expense' as const, category: 'Insurance',
    description: `${policy.name} annual premium (${payment.due_date})`,
    amount_paise: payment.amount_paise, transaction_date: payment.payment_date,
  }))
}

function validateSavedInsurance(policy: InsurancePolicy) {
  validateInsurance(policy)
  if (!policy.id || !Number.isFinite(Date.parse(policy.created_at)) || !Number.isFinite(Date.parse(policy.updated_at))) {
    throw new Error('Invalid saved insurance policy. Do not clear browser data; recovery is needed.')
  }
}

function verifyInsuranceExpenses(policies: InsurancePolicy[], records: Transaction[]) {
  const linked = records.filter((record) => record.insurance_policy_id || record.insurance_payment_id)
  const expected = policies.flatMap(insuranceExpenses)
  if (linked.length !== expected.length || expected.some((entry) => !linked.some((record) =>
    record.id === entry.id && record.insurance_policy_id === entry.insurance_policy_id
      && record.insurance_payment_id === entry.insurance_payment_id && record.type === 'expense'
      && record.category === entry.category && record.description === entry.description
      && record.amount_paise === entry.amount_paise && record.transaction_date === entry.transaction_date))) {
    throw new Error('Linked insurance expenses are missing or invalid. Recovery is needed before changing policies.')
  }
}

export function createInsuranceRepository(databaseName = DATABASE_NAME) {
  return {
    async list(): Promise<InsurancePolicy[]> {
      const db = await connect(databaseName)
      try {
        const tx = db.transaction(['insurancePolicies', 'transactions'], 'readonly')
        const [policies, records] = await Promise.all([
          tx.objectStore('insurancePolicies').getAll(), tx.objectStore('transactions').getAll(), tx.done,
        ])
        policies.forEach(validateSavedInsurance)
        verifyInsuranceExpenses(policies, records)
        return policies.sort((a, b) => a.name.localeCompare(b.name))
      } finally { db.close() }
    },
    async save(input: InsuranceInput, original?: InsurancePolicy): Promise<InsurancePolicy> {
      const validated = validateInsurance(input)
      const db = await connect(databaseName)
      try {
        const tx = db.transaction(['insurancePolicies', 'transactions'], 'readwrite')
        const policies = await tx.objectStore('insurancePolicies').getAll()
        const records = await tx.objectStore('transactions').getAll()
        policies.forEach(validateSavedInsurance)
        verifyInsuranceExpenses(policies, records)
        const current = original ? policies.find((policy) => policy.id === original.id) : undefined
        if (original && (!current || current.updated_at !== original.updated_at)) {
          await tx.done
          throw new Error('This policy changed in another tab. Cancel and reload Insurance.')
        }
        const timestamp = new Date(Math.max(Date.now(), current ? Date.parse(current.updated_at) + 1 : 0)).toISOString()
        const saved: InsurancePolicy = {
          ...validated, id: current?.id ?? createId(), created_at: current?.created_at ?? timestamp, updated_at: timestamp,
        }
        const store = tx.objectStore('transactions')
        const linked = records.filter((record) => record.insurance_policy_id === saved.id)
        const desired = insuranceExpenses(saved)
        const desiredIds = new Set(desired.map((entry) => entry.id))
        await Promise.all([
          tx.done,
          ...linked.filter((entry) => !desiredIds.has(entry.id)).map((entry) =>
            Promise.resolve().then(() => store.delete(entry.id))),
          ...desired.map((entry) => Promise.resolve().then(() => {
            const existing = linked.find((record) => record.id === entry.id)
            if (existing && existing.amount_paise === entry.amount_paise
              && existing.transaction_date === entry.transaction_date && existing.description === entry.description) return
            return store.put({ ...entry, created_at: existing?.created_at ?? timestamp, updated_at: timestamp })
          })),
          Promise.resolve().then(() => tx.objectStore('insurancePolicies').put(saved)),
        ])
        return saved
      } finally { db.close() }
    },
  }
}

export const insuranceRepository = createInsuranceRepository()

const BACKUP_FORMAT = 'personal-ledger-backup'
const BACKUP_VERSION = 1
const BACKUP_STORE_NAMES = [
  'transactions',
  'loans',
  'loanDocuments',
  'creditCards',
  'cardPayments',
  'equityContributions',
  'equityPortfolio',
  'homeLoans',
  'chits',
  'insurancePolicies',
] as const

type BackupStoreName = typeof BACKUP_STORE_NAMES[number]
type BackupRecord = Record<string, unknown>
type BackupStores = Record<BackupStoreName, BackupRecord[]>

function isObject(value: unknown): value is BackupRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isBlob(value: unknown): value is Blob {
  return isObject(value) && typeof value.type === 'string' && typeof value.size === 'number'
}

function readBlob(file: Blob): Promise<ArrayBuffer> {
  if (typeof file.arrayBuffer === 'function') return file.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.addEventListener('load', () => {
      if (reader.result instanceof ArrayBuffer) resolve(reader.result)
      else reject(new Error('Could not read a saved loan attachment.'))
    })
    reader.addEventListener('error', () => reject(reader.error ?? new Error('Could not read a saved loan attachment.')))
    reader.readAsArrayBuffer(file)
  })
}

function toBase64(bytes: Uint8Array) {
  let binary = ''
  const chunkSize = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return btoa(binary)
}

function fromBase64(value: string) {
  let binary: string
  try {
    binary = atob(value)
  } catch {
    throw new Error('The backup contains an invalid attachment.')
  }
  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}

async function encodeBackupRecord(storeName: BackupStoreName, value: unknown): Promise<BackupRecord> {
  if (!isObject(value)) throw new Error(`The backup contains an invalid ${storeName} record.`)
  if (storeName !== 'loanDocuments') return value
  const file = value.file
  if (!isBlob(file)) throw new Error('A saved loan attachment is invalid. Backup was not created.')
  return {
    ...value,
    file: { type: file.type, data: toBase64(new Uint8Array(await readBlob(file))) },
  }
}

function decodeBackupRecord(storeName: BackupStoreName, value: unknown): BackupRecord {
  if (!isObject(value)) throw new Error(`The backup contains an invalid ${storeName} record.`)
  if (storeName !== 'loanDocuments') return value
  if (!isObject(value.file) || typeof value.file.type !== 'string' || typeof value.file.data !== 'string') {
    throw new Error('The backup contains an invalid loan attachment.')
  }
  const file = new Blob([fromBase64(value.file.data)], { type: value.file.type })
  validateDocument(file)
  return { ...value, file }
}

function validateBackupRecord(storeName: BackupStoreName, record: BackupRecord) {
  const requireTimestamps = (...keys: string[]) => {
    for (const key of keys) {
      if (typeof record[key] !== 'string' || !Number.isFinite(Date.parse(record[key]))) {
        throw new Error(`The backup contains an invalid ${storeName} timestamp.`)
      }
    }
  }
  const validateDomain = <T>(validator: (input: T) => unknown) => validator(record as unknown as T)

  switch (storeName) {
    case 'transactions':
      validateDomain<TransactionInput>(validateInput)
      requireTimestamps('created_at', 'updated_at')
      break
    case 'loans':
      validateDomain<LoanInput>(validateLoan)
      requireTimestamps('created_at', 'updated_at')
      break
    case 'loanDocuments':
      if (typeof record.loanId !== 'string' || typeof record.name !== 'string'
        || !record.name || typeof record.createdAt !== 'string' || !Number.isFinite(Date.parse(record.createdAt))) {
        throw new Error('The backup contains an invalid loan attachment record.')
      }
      break
    case 'creditCards':
      if (typeof record.name !== 'string' || !record.name.trim() || record.name.length > 80) {
        throw new Error('The backup contains an invalid credit card.')
      }
      break
    case 'cardPayments':
      if (typeof record.cardId !== 'string' || typeof record.month !== 'string'
        || !isValidDate(`${record.month}-01`) || typeof record.date !== 'string'
        || record.month > todayLocal().slice(0, 7) || record.date > todayLocal()) {
        throw new Error('The backup contains an invalid card payment.')
      }
      validateInput({
        type: 'expense',
        amount_paise: record.amount_paise as number,
        description: 'Card payment',
        category: 'Credit Card',
        transaction_date: record.date,
      })
      requireTimestamps('updated_at')
      break
    case 'equityContributions':
      validateDomain<EquityContributionInput>(validateEquityContribution)
      if (!Number.isSafeInteger(record.amount_paise) || (record.amount_paise as number) <= 0) {
        throw new Error('The backup contains an invalid SIP contribution amount.')
      }
      requireTimestamps('created_at', 'updated_at')
      break
    case 'equityPortfolio':
      validateDomain<EquityPortfolioInput>(validateEquityPortfolio)
      requireTimestamps('created_at', 'updated_at')
      break
    case 'homeLoans':
      if (record.id !== 'primary' && record.id !== 'personal') {
        throw new Error('The backup contains an invalid home loan ID.')
      }
      validateDomain<HomeLoanInput>(validateHomeLoan)
      if (typeof record.expenses_through !== 'string' || !isValidDate(`${record.expenses_through}-01`)) {
        throw new Error('The backup contains an invalid home-loan expense month.')
      }
      requireTimestamps('created_at', 'updated_at')
      break
    case 'chits':
      validateDomain<ChitInput>(validateChit)
      if (typeof record.posted_through !== 'string' || !isValidDate(`${record.posted_through}-01`)) {
        throw new Error('The backup contains an invalid chit posting month.')
      }
      requireTimestamps('created_at', 'updated_at')
      break
    case 'insurancePolicies':
      validateDomain<InsuranceInput>(validateInsurance)
      requireTimestamps('created_at', 'updated_at')
      break
  }
}

function recordKey(storeName: BackupStoreName, record: BackupRecord) {
  const key = record.id
  if (typeof key !== 'string' || !key) throw new Error(`The backup contains a record without an ID in ${storeName}.`)
  if (storeName === 'equityPortfolio' && key !== 'primary') {
    throw new Error('The backup contains an invalid SIP portfolio ID.')
  }
  return key
}

function stableJson(value: unknown): string {
  if (value === undefined) return 'null'
  if (Array.isArray(value)) return `[${value.map((item) => item === undefined ? 'null' : stableJson(item)).join(',')}]`
  if (isObject(value)) {
    return `{${Object.keys(value).filter((key) => value[key] !== undefined).sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

async function sameBackupRecord(storeName: BackupStoreName, existing: BackupRecord, incoming: BackupRecord) {
  if (storeName === 'loanDocuments') {
    const existingFile = existing.file
    const incomingFile = incoming.file
    if (!isBlob(existingFile) || !isBlob(incomingFile)
      || existingFile.type !== incomingFile.type || existingFile.size !== incomingFile.size) return false
    const [existingBytes, incomingBytes] = await Promise.all([readBlob(existingFile), readBlob(incomingFile)])
    const left = new Uint8Array(existingBytes)
    const right = new Uint8Array(incomingBytes)
    if (!left.every((byte, index) => byte === right[index])) return false
    const { file: _existingFile, ...existingFields } = existing
    const { file: _incomingFile, ...incomingFields } = incoming
    return stableJson(existingFields) === stableJson(incomingFields)
  }
  return stableJson(existing) === stableJson(incoming)
}

function validateBackup(input: unknown): BackupStores {
  if (!isObject(input) || input.format !== BACKUP_FORMAT || input.version !== BACKUP_VERSION
    || !isObject(input.stores)) {
    throw new Error('This is not a supported Personal Ledger backup.')
  }
  const storeKeys = Object.keys(input.stores).sort()
  if (storeKeys.length !== BACKUP_STORE_NAMES.length
    || storeKeys.some((key, index) => key !== [...BACKUP_STORE_NAMES].sort()[index])) {
    throw new Error('The backup does not contain the expected ledger records.')
  }
  const stores = {} as BackupStores
  for (const storeName of BACKUP_STORE_NAMES) {
    const entries = input.stores[storeName]
    if (!Array.isArray(entries)) throw new Error(`The backup has an invalid ${storeName} collection.`)
    const ids = new Set<string>()
    stores[storeName] = entries.map((entry) => {
      const record = decodeBackupRecord(storeName, entry)
      validateBackupRecord(storeName, record)
      const id = recordKey(storeName, record)
      if (ids.has(id)) throw new Error(`The backup contains duplicate IDs in ${storeName}.`)
      ids.add(id)
      return record
    })
  }
  if (!Number.isFinite(Date.parse(String(input.exportedAt)))) {
    throw new Error('The backup has an invalid export date.')
  }
  return stores
}

export function createBackupRepository(databaseName = DATABASE_NAME) {
  return {
    async export(): Promise<Blob> {
      const database = await connect(databaseName)
      try {
        const transaction = database.transaction(BACKUP_STORE_NAMES, 'readonly')
        const entries = await Promise.all(BACKUP_STORE_NAMES.map((storeName) =>
          transaction.objectStore(storeName).getAll()))
        await transaction.done
        const stores = {} as Record<BackupStoreName, BackupRecord[]>
        for (const [index, storeName] of BACKUP_STORE_NAMES.entries()) {
          stores[storeName] = await Promise.all(entries[index].map((record) => encodeBackupRecord(storeName, record)))
        }
        return new Blob([JSON.stringify({
          format: BACKUP_FORMAT,
          version: BACKUP_VERSION,
          exportedAt: new Date().toISOString(),
          stores,
        }, null, 2)], { type: 'application/json' })
      } finally {
        database.close()
      }
    },

    async restore(input: unknown): Promise<{ added: number; skipped: number }> {
      const incoming = validateBackup(input)
      const database = await connect(databaseName)
      try {
        const read = database.transaction(BACKUP_STORE_NAMES, 'readonly')
        const existingEntries = await Promise.all(BACKUP_STORE_NAMES.map((storeName) =>
          read.objectStore(storeName).getAll()))
        await read.done

        const currentStores = {} as Record<BackupStoreName, BackupRecord[]>
        for (const [index, storeName] of BACKUP_STORE_NAMES.entries()) {
          currentStores[storeName] = existingEntries[index].map((record) => {
            if (!isObject(record)) throw new Error(`A saved ${storeName} record is invalid. Restore was not started.`)
            return record
          })
        }
        const additions = {} as Record<BackupStoreName, BackupRecord[]>
        let skipped = 0
        for (const storeName of BACKUP_STORE_NAMES) {
          const existingRecords = currentStores[storeName]
          const existingById = new Map(existingRecords.map((record) => [recordKey(storeName, record), record]))
          additions[storeName] = []
          for (const record of incoming[storeName]) {
            const id = recordKey(storeName, record)
            const current = existingById.get(id)
            if (!current) {
              additions[storeName].push(record)
            } else if (await sameBackupRecord(storeName, current, record)) {
              skipped += 1
            } else {
              throw new Error(`Restore stopped: ${storeName} record "${id}" differs from the saved record. No records were changed.`)
            }
          }
        }

        const loanIds = new Set([...currentStores.loans, ...additions.loans].map((record) => recordKey('loans', record)))
        for (const document of [...currentStores.loanDocuments, ...additions.loanDocuments]) {
          if (typeof document.loanId !== 'string' || !loanIds.has(document.loanId)) {
            throw new Error('Restore stopped: a loan attachment has no matching loan. No records were changed.')
          }
        }
        const cardIds = new Set([...currentStores.creditCards, ...additions.creditCards].map((record) => recordKey('creditCards', record)))
        for (const payment of [...currentStores.cardPayments, ...additions.cardPayments]) {
          if (typeof payment.cardId !== 'string' || !cardIds.has(payment.cardId)) {
            throw new Error('Restore stopped: a card payment has no matching card. No records were changed.')
          }
        }

        const cardMonths = new Set<string>()
        for (const payment of [...currentStores.cardPayments, ...additions.cardPayments]) {
          if (!isObject(payment) || typeof payment.cardId !== 'string' || typeof payment.month !== 'string') {
            throw new Error('Restore stopped: a card payment is invalid. No records were changed.')
          }
          const key = `${payment.cardId}\u0000${payment.month}`
          if (cardMonths.has(key)) {
            throw new Error('Restore stopped: more than one payment uses the same card and month. No records were changed.')
          }
          cardMonths.add(key)
        }

        const write = database.transaction(BACKUP_STORE_NAMES, 'readwrite')
        const requests: Promise<unknown>[] = []
        for (const storeName of BACKUP_STORE_NAMES) {
          const store = write.objectStore(storeName)
          for (const record of additions[storeName]) requests.push(store.add(record as never))
        }
        await Promise.all([...requests, write.done])
        return {
          added: Object.values(additions).reduce((total, records) => total + records.length, 0),
          skipped,
        }
      } finally {
        database.close()
      }
    },
  }
}

export const backupRepository = createBackupRepository()
