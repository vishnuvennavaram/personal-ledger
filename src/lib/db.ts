import { openDB } from 'idb'
import type { DBSchema, IDBPDatabase, IDBPTransaction } from 'idb'
import type { Transaction, TransactionInput } from '../types/transaction'
import { sortTransactions, validateInput } from './ledger'
import type { Loan, LoanInput } from '../types/loan'
import { validateLoan } from './loans'
import { validateDocument } from './loanDocuments'
import type { LoanDocument } from './loanDocuments'
import type { CardPayment, CardPaymentInput, CreditCard } from '../types/card'
import { validateCardPaymentAmount } from './cards'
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
import { chitNetPayout, chitSchedule, isChitMonthPaid, validateChit, validateChitClosure } from './chits'
import type { InsuranceInput, InsurancePolicy } from '../types/insurance'
import { validateInsurance } from './insurance'
import { getLedgerDatabaseName, isCurrentLedgerDatabaseName, userDatabaseName } from './storageScope'

function notifySyncQueueChanged() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('ledger-sync-queue-changed'))
}

interface LedgerDatabase extends DBSchema {
  syncControl: { key: string; value: SyncControl }
  syncOutbox: { key: number; value: PendingLedgerWrite }
  syncExcluded: { key: string; value: { key: string; collection: BackupStoreName; record_id: string } }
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
export const LEDGER_DATABASE_VERSION = 16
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
  const database = await openDB<LedgerDatabase>(resolvedName, LEDGER_DATABASE_VERSION, {
    async upgrade(database, oldVersion, _newVersion, transaction) {
      if (oldVersion < 15) database.createObjectStore('syncExcluded')
      if (oldVersion < 14) database.createObjectStore('syncControl')
      if (oldVersion < 13) database.createObjectStore('syncOutbox', { autoIncrement: true })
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
        await withQueuedWrite(database, ['transactions'], async (tx) => {
            await tx.objectStore('transactions').add(transaction)
        })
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
        return await withQueuedWrite(database, ['transactions'], async (transaction) => {
          const store = transaction.objectStore('transactions')
          const current = await store.get(original.id)
          if (!current || current.updated_at !== original.updated_at) {
            throw new Error(conflictMessage)
          }
          if (current.card_payment_id) {
            throw new Error('Edit linked card payments from Credit Cards.')
          }
          if (current.home_loan_id) {
            throw new Error('Edit linked loan expenses from Loans.')
          }
          if (current.chit_id) {
            throw new Error('Edit linked chit investments from Chits.')
          }
          if (current.insurance_policy_id) {
            throw new Error('Edit linked premium payments from Insurance.')
          }
          if (current.equity_contribution_id) {
            throw new Error('Edit linked SIP contributions from SIP.')
          }
          if (current.loan_id) {
            throw new Error('Edit linked P2P investments from P2P.')
          }
          const updated: Transaction = {
            ...current, ...validated,
            updated_at: new Date(Math.max(Date.now(), Date.parse(current.updated_at) + 1)).toISOString(),
          }
          await store.put(updated)
          return updated
        })
      } finally {
        database.close()
      }
    },

    async remove(original: Transaction): Promise<void> {
      const database = await connect(databaseName)
      try {
        await withQueuedWrite(database, ['transactions', 'chits', 'insurancePolicies'], async (transaction) => {
          const store = transaction.objectStore('transactions')
          const current = await store.get(original.id)
          if (!current || current.updated_at !== original.updated_at) {
            throw new Error(conflictMessage)
          }
          if (current.card_payment_id) {
            throw new Error('Delete linked card payments from Credit Cards.')
          }
          if (current.home_loan_id) {
            throw new Error('Delete linked loan expenses from Loans.')
          }
          if (current.chit_id) {
            const chits = await transaction.objectStore('chits').getAll()
            for (const chit of chits) validateSavedChit(chit, todayLocal())
            const chit = chits.find((item) => item.id === current.chit_id)
            const month = current.transaction_date.slice(0, 7)
            if (!chit || chit.payment_tracking !== 'explicit' || !isChitMonthPaid(chit, month)) {
              throw new Error('The linked chit payment is invalid. Reload Chits before trying again.')
            }
            const reversed = new Set([...(chit.reversed_months ?? []), month])
            const lastPaid = chitSchedule(chit).filter((entry) => isChitMonthPaid(chit, entry.month)
              && entry.month !== month).at(-1)?.month ?? ''
            const saved: Chit = {
              ...chit, posted_through: lastPaid,
              reversed_months: [...reversed].filter((entry) => entry <= lastPaid).sort(),
              updated_at: new Date(Math.max(Date.now(), Date.parse(chit.updated_at) + 1)).toISOString(),
            }
            await reconcileChits(transaction, chits, chits.map((item) => item.id === chit.id ? saved : item))
            return
          }
          if (current.insurance_policy_id) {
            const policies = await transaction.objectStore('insurancePolicies').getAll()
            const records = await store.getAll()
            policies.forEach(validateSavedInsurance)
            verifyInsuranceExpenses(policies, records)
            const policy = policies.find((item) => item.id === current.insurance_policy_id)
            if (!policy || !current.insurance_payment_id
              || !policy.payments.some((payment) => payment.id === current.insurance_payment_id)) {
              throw new Error('The linked insurance payment is invalid. Reload Insurance before trying again.')
            }
            await transaction.objectStore('insurancePolicies').put({
              ...policy, payments: policy.payments.filter((payment) => payment.id !== current.insurance_payment_id),
              updated_at: new Date(Math.max(Date.now(), Date.parse(policy.updated_at) + 1)).toISOString(),
            })
            await store.delete(current.id)
            return
          }
          if (current.equity_contribution_id) {
            throw new Error('Delete linked SIP contributions from SIP.')
          }
          if (current.loan_id) {
            throw new Error('Delete linked P2P investments from P2P.')
          }
          await store.delete(original.id)
        })
      } finally {
        database.close()
      }
    },
  }
}

export const ledgerRepository = createLedgerRepository()

function loanInvestmentsMatch(loan: Loan, linked: Transaction[]) {
  const advances = loan.advances ?? []
  if (loan.direction === 'borrowed') return linked.length === 0
  if (linked.length !== advances.length + 1) return false
  const advanceIds = new Set(advances.map((advance) => advance.id))
  const original = linked.filter((item) => !advanceIds.has(item.id))
  return original.length === 1
    && original[0].type === 'investment'
    && original[0].category === 'P2P lending'
    && original[0].amount_paise === loan.principal_paise
    && original[0].transaction_date === loan.start_date
    && advances.every((advance) => linked.some((item) => item.id === advance.id
      && item.type === 'investment' && item.category === 'P2P lending'
      && item.amount_paise === advance.amount_paise && item.transaction_date === advance.date))
}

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
        return await withQueuedWrite(database, ['loans', 'transactions'], async (transaction) => {
          const loanStore = transaction.objectStore('loans')
          const transactionStore = transaction.objectStore('transactions')
          const current = original ? await loanStore.get(original.id) : undefined
          if (original && (!current || current.updated_at !== original.updated_at)) {
            throw new Error('This loan changed in another tab. Cancel and reload loans before trying again.')
          }
          const linkedInvestments = current
            ? (await transactionStore.getAll()).filter((item) => item.loan_id === current.id) : []
          if (current && !loanInvestmentsMatch(current, linkedInvestments)) {
            throw new Error('The linked P2P investment is missing or invalid. Recovery is needed before changing this loan.')
          }
          const currentAdvanceIds = new Set((current?.advances ?? []).map((advance) => advance.id))
          const originalInvestment = linkedInvestments.find((item) => !currentAdvanceIds.has(item.id))
          const linkedById = new Map(linkedInvestments.map((item) => [item.id, item]))
          const timestamp = new Date().toISOString()
          const loan: Loan = {
            ...validated, advances: validated.advances ?? [], id: current?.id ?? createId(),
            created_at: current?.created_at ?? timestamp,
            updated_at: current ? new Date(Math.max(Date.now(), Date.parse(current.updated_at) + 1)).toISOString() : timestamp,
          }
          const writes: Promise<unknown>[] = []
          writes.push(Promise.resolve().then(() => current ? loanStore.put(loan) : loanStore.add(loan)))
          if (validated.direction === 'lent') {
            const advances = loan.advances ?? []
            const originalId = originalInvestment?.id ?? createId()
            const desiredIds = new Set([originalId, ...advances.map((advance) => advance.id)])
            for (const advance of advances) {
              const collision = await transactionStore.get(advance.id)
              if (collision && !currentAdvanceIds.has(advance.id)) {
                throw new Error('A principal advance ID conflicts with another transaction. Reload and try again.')
              }
            }
            writes.push(Promise.resolve().then(() => transactionStore.put({
              id: originalId,
              type: 'investment',
              amount_paise: validated.principal_paise,
              description: `${validated.name} principal lent`,
              category: 'P2P lending',
              transaction_date: validated.start_date,
              loan_id: loan.id,
              created_at: originalInvestment?.created_at ?? timestamp,
              updated_at: loan.updated_at,
            } satisfies Transaction)))
            for (const advance of advances) {
              const existing = linkedById.get(advance.id)
              writes.push(Promise.resolve().then(() => transactionStore.put({
                id: advance.id,
                type: 'investment',
                amount_paise: advance.amount_paise,
                description: `${validated.name} additional principal lent`,
                category: 'P2P lending',
                transaction_date: advance.date,
                loan_id: loan.id,
                created_at: existing?.created_at ?? timestamp,
                updated_at: loan.updated_at,
              } satisfies Transaction)))
            }
            for (const item of linkedInvestments) {
              if (!desiredIds.has(item.id)) writes.push(Promise.resolve().then(() => transactionStore.delete(item.id)))
            }
          } else {
            for (const item of linkedInvestments) writes.push(Promise.resolve().then(() => transactionStore.delete(item.id)))
          }
          await Promise.all(writes)
          return loan
        })
      } finally {
        database.close()
      }
    },
    async remove(original: Loan) {
      const database = await connect(databaseName)
      try {
        await withQueuedWrite(database, ['loans', 'loanDocuments', 'transactions'], async (transaction) => {
          const loanStore = transaction.objectStore('loans')
          const transactionStore = transaction.objectStore('transactions')
          const current = await loanStore.get(original.id)
          if (!current || current.updated_at !== original.updated_at) {
            throw new Error('This loan changed in another tab. Cancel and reload loans before trying again.')
          }
          const linkedInvestments = (await transactionStore.getAll()).filter((item) => item.loan_id === current.id)
          if (!loanInvestmentsMatch(current, linkedInvestments)) {
            throw new Error('The linked P2P investment is missing or invalid. Recovery is needed before deleting this loan.')
          }
          const documents = await transaction.objectStore('loanDocuments').index('loanId').getAllKeys(original.id)
          const writes: Promise<unknown>[] = []
          writes.push(Promise.resolve().then(() => loanStore.delete(original.id)))
          for (const id of documents) writes.push(Promise.resolve().then(() => transaction.objectStore('loanDocuments').delete(id)))
          for (const item of linkedInvestments) writes.push(Promise.resolve().then(() => transactionStore.delete(item.id)))
          await Promise.all(writes)
        })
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
        await withQueuedWrite(database, ['loans', 'loanDocuments'], async (transaction) => {
          if (!await transaction.objectStore('loans').get(loanId)) {
            throw new Error('This loan no longer exists. Reload loans before attaching a file.')
          }
          await transaction.objectStore('loanDocuments').add(record)
        })
        return record
      } finally {
        database.close()
      }
    },
    async remove(record: LoanDocument) {
      const database = await connect(databaseName)
      try {
        await withQueuedWrite(database, ['loanDocuments'], async (transaction) => {
          const store = transaction.objectStore('loanDocuments')
          const current = await store.get(record.id)
          if (!current || current.loanId !== record.loanId) {
            throw new Error('This document was already removed. Reload documents.')
          }
          await store.delete(record.id)
        })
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
        return await withQueuedWrite(db, ['creditCards'], async (tx) => {
          const store = tx.objectStore('creditCards')
          const cards = await store.getAll()
          if (cards.some((card) => card.name.toLowerCase() === trimmed.toLowerCase())) {
            throw new Error('A card with that name already exists.')
          }
          const card = { id: createId(), name: trimmed }
          await store.add(card)
          return card
        })
      } finally { db.close() }
    },
    async savePayment(input: CardPaymentInput, original?: CardPayment) {
      return (await this.savePayments([{ input, original }]))[0]
    },
    async savePayments(changes: Array<{ input: CardPaymentInput; original?: CardPayment }>) {
      if (!changes.length) return []
      const keys = new Set<string>()
      const originalIds = new Set<string>()
      for (const { input, original } of changes) {
        if (!isValidDate(`${input.month}-01`) || input.month > todayLocal().slice(0, 7)) throw new Error('Choose a valid month, not in the future.')
        if (!isValidDate(input.date) || input.date > todayLocal()) throw new Error('Choose a valid payment date on or before today.')
        validateCardPaymentAmount(input.amount_paise)
        const key = `${input.cardId}:${input.month}`
        if (keys.has(key)) throw new Error('Only one payment per card and month can be saved.')
        keys.add(key)
        if (original && originalIds.has(original.id)) throw new Error('A payment cannot be edited more than once in the same save.')
        if (original) originalIds.add(original.id)
      }
      const db = await connect(databaseName)
      try {
        return await withQueuedWrite(db, ['creditCards', 'cardPayments', 'transactions'], async (tx) => {
          const cards = tx.objectStore('creditCards')
          const payments = tx.objectStore('cardPayments')
          const transactions = tx.objectStore('transactions')
          const saved: CardPayment[] = []
          const writes: Promise<unknown>[] = []
          for (const { input, original } of changes) {
            const card = await cards.get(input.cardId)
            const current = original ? await payments.get(original.id) : undefined
            const duplicate = await payments.index('cardMonth').get([input.cardId, input.month])
            const linked = original ? await transactions.get(original.id) : undefined
            let error = ''
            if (!card) error = 'Card no longer exists. Reload cards.'
            else if (original && (!current || current.updated_at !== original.updated_at)) error = 'This payment changed in another tab. Cancel and reload cards.'
            else if (duplicate && duplicate.id !== original?.id) error = 'This card already has a payment for that month. Edit the existing payment.'
            else if (original && (!linked || linked.card_payment_id !== original.id)) error = 'Linked expense is missing or invalid. Recovery is needed before editing.'
            if (error || !card) throw new Error(error)
            const timestamp = new Date(Math.max(Date.now(), current ? Date.parse(current.updated_at) + 1 : 0)).toISOString()
            const payment: CardPayment = { ...input, id: original?.id ?? createId(), updated_at: timestamp }
            const expense: Transaction = {
              id: payment.id, card_payment_id: payment.id, type: 'expense',
              amount_paise: input.amount_paise, category: 'Credit Card',
              description: `${card.name} card payment - ${input.month}`,
              transaction_date: input.date, created_at: linked?.created_at ?? timestamp, updated_at: timestamp,
            }
            validateInput(expense)
            saved.push(payment)
            writes.push(
              Promise.resolve().then(() => payments.put(payment)),
              Promise.resolve().then(() => transactions.put(expense)),
            )
          }
          await Promise.all(writes)
          return saved
        })
      } finally { db.close() }
    },
    async removePayment(original: CardPayment) {
      const db = await connect(databaseName)
      try {
        await withQueuedWrite(db, ['cardPayments', 'transactions'], async (tx) => {
          const current = await tx.objectStore('cardPayments').get(original.id)
          const linked = await tx.objectStore('transactions').get(original.id)
          if (!current || current.updated_at !== original.updated_at) {
            throw new Error('This payment changed in another tab. Cancel and reload cards.')
          }
          if (!linked || linked.card_payment_id !== current.id) {
            throw new Error('Linked expense is missing or invalid. Recovery is needed before deleting.')
          }
          await Promise.all([
            Promise.resolve().then(() => tx.objectStore('cardPayments').delete(current.id)),
            Promise.resolve().then(() => tx.objectStore('transactions').delete(current.id)),
          ])
        })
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
        const portfolio = await withQueuedWrite(db, ['equityPortfolio', 'equityContributions', 'transactions'], async (tx) => {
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
          return portfolio
        })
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
        return await withQueuedWrite(db, ['equityContributions', 'equityPortfolio', 'transactions'], async (tx) => {
          const contributionStore = tx.objectStore('equityContributions')
          const transactionStore = tx.objectStore('transactions')
          const current = original ? await contributionStore.get(original.id) : undefined
          const portfolio = await tx.objectStore('equityPortfolio').get('primary')
          const normalizedPortfolio = normalizeEquityPortfolio(portfolio ?? null, original ? [original] : [])
          const activeFundIds = new Set(normalizedPortfolio?.funds
            .filter((fund) => fund.monthly_amount_paise !== null).map((fund) => fund.id) ?? [])
          const configuredFundIds = new Set(normalizedPortfolio?.funds.map((fund) => fund.id) ?? [])
          if (original && (!current || current.updated_at !== original.updated_at)) {
            throw new Error('This contribution changed in another tab. Cancel and reload SIP.')
          }
          if (current?.archived) {
            throw new Error('Only SIP details from the past 12 months can be edited.')
          }
          const eligibleFundIds = original ? configuredFundIds : activeFundIds
          if (!validated.allocations.every((allocation) => eligibleFundIds.has(allocation.fundId))) {
            throw new Error('Contributions can only be recorded for funds with a planned monthly SIP. Update portfolio settings and reload.')
          }
          const timestamp = new Date(Math.max(Date.now(), current ? Date.parse(current.updated_at) + 1 : 0)).toISOString()
          const createdAt = current?.created_at ?? timestamp
          const hiddenAmount = current?.unallocated_amount_paise ?? 0
          const totalAmount = hiddenAmount + contributionTotal(validated.allocations)
          if (!Number.isSafeInteger(totalAmount)) {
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
          await contributionStore.put(contribution)
          return contribution
        })
      } finally {
        db.close()
      }
    },

    async removeContribution(original: EquityContribution): Promise<void> {
      const db = await connect(databaseName)
      try {
        await withQueuedWrite(db, ['equityContributions', 'transactions'], async (tx) => {
          const current = await tx.objectStore('equityContributions').get(original.id)
          if (!current || current.updated_at !== original.updated_at) {
            throw new Error('This contribution changed in another tab. Cancel and reload SIP.')
          }
          const transactionStore = tx.objectStore('transactions')
          const linked = current.transaction_id ? await transactionStore.get(current.transaction_id) : undefined
          if (current.transaction_id) validateLinkedInvestment(current, linked)
          await Promise.all([
            tx.objectStore('equityContributions').delete(current.id),
            ...(current.transaction_id ? [transactionStore.delete(current.transaction_id)] : []),
          ])
        })
      } finally {
        db.close()
      }
    },

    async savePortfolio(input: EquityPortfolioInput, original?: EquityPortfolio): Promise<EquityPortfolio> {
      const validated = validateEquityPortfolio(input)
      const db = await connect(databaseName)
      try {
        return await withQueuedWrite(db, ['equityPortfolio'], async (tx) => {
          const store = tx.objectStore('equityPortfolio')
          const current = await store.get('primary')
          if (original && (!current || current.updated_at !== original.updated_at)) {
            throw new Error('This portfolio changed in another tab. Cancel and reload SIP.')
          }
          if (!original && current) {
            throw new Error('The portfolio was saved in another tab. Reload SIP before saving again.')
          }
          const timestamp = new Date(Math.max(Date.now(), current ? Date.parse(current.updated_at) + 1 : 0)).toISOString()
          const portfolio: EquityPortfolio = {
            ...validated, id: 'primary',
            created_at: current?.created_at ?? timestamp, updated_at: timestamp,
          }
          await store.put(portfolio)
          return portfolio
        })
      } finally {
        db.close()
      }
    },

    async setAllFundsSkippedMonth(
      month: string,
      skipped: boolean,
      original: EquityPortfolio,
    ): Promise<EquityPortfolio> {
      if (!isValidDate(`${month}-01`) || month > todayLocal().slice(0, 7)) {
        throw new Error('Choose a valid SIP month on or before this month.')
      }
      const db = await connect(databaseName)
      try {
        return await withQueuedWrite(db, ['equityPortfolio'], async (tx) => {
          const store = tx.objectStore('equityPortfolio')
          const current = await store.get('primary')
          if (!current || current.updated_at !== original.updated_at) {
            throw new Error('This portfolio changed in another tab. Reload SIP before changing a skipped month.')
          }
          const activeFunds = current.funds.filter((fund) => fund.monthly_amount_paise !== null)
          if (!activeFunds.length) throw new Error('No regular SIP funds are set up.')
          if (activeFunds.every((fund) => (fund.skipped_months ?? []).includes(month) === skipped)) {
            return current
          }
          const timestamp = new Date(Math.max(Date.now(), Date.parse(current.updated_at) + 1)).toISOString()
          const portfolio: EquityPortfolio = {
            ...current,
            funds: current.funds.map((fund) => {
              if (fund.monthly_amount_paise === null) return fund
              const skippedMonths = new Set(fund.skipped_months ?? [])
              if (skipped) skippedMonths.add(month)
              else skippedMonths.delete(month)
              return { ...fund, skipped_months: [...skippedMonths].sort() }
            }),
            updated_at: timestamp,
          }
          validateSavedPortfolio(portfolio)
          await store.put(portfolio)
          return portfolio
        })
      } finally {
        db.close()
      }
    },

    async removeFund(fundId: string, original: EquityPortfolio): Promise<EquityPortfolio> {
      const db = await connect(databaseName)
      try {
        return await withQueuedWrite(db, ['equityPortfolio', 'equityContributions', 'transactions'], async (tx) => {
          const store = tx.objectStore('equityPortfolio')
          const current = await store.get('primary')
          if (!current || current.updated_at !== original.updated_at) {
            throw new Error('This portfolio changed in another tab. Reload SIP before removing a fund.')
          }
          if (!original.funds.some((fund) => fund.id === fundId)) {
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
        ])
        return portfolio
        })
      } finally {
        db.close()
      }
    },
  }
}

export const equitySipRepository = createEquitySipRepository()

type HomeLoanTransaction = QueuedTransaction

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
    throw new Error('Linked home-loan expenses are missing or invalid. Recovery is needed before changing this loan.')
  }
  const entries = next ? homeLoanExpenses(next, next.expenses_through) : []
  const nextIds = new Set(entries.map((entry) => entry.id))
  const timestamp = next?.updated_at ?? new Date().toISOString()
  await Promise.all([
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
        return await withQueuedWrite(db, ['homeLoans', 'transactions'], async (tx) => {
          const current = await tx.objectStore('homeLoans').get(id)
          if (current) validateSavedHomeLoan(current, today)
          const next = current ? {
            ...current, expenses_through: today,
            updated_at: today === current.expenses_through ? current.updated_at
              : new Date(Math.max(Date.now(), Date.parse(current.updated_at) + 1)).toISOString(),
          } : null
          await reconcileHomeLoan(tx, current, next, id)
          return next
        })
      } finally { db.close() }
    },
    async save(input: HomeLoanInput, original?: HomeLoan, today = todayLocal()): Promise<HomeLoan> {
      const validated = validateHomeLoan(input, today)
      calculateHomeLoan({ ...validated, id } as HomeLoan, today)
      const db = await connect(databaseName)
      try {
        return await withQueuedWrite(db, ['homeLoans', 'transactions'], async (tx) => {
          const current = await tx.objectStore('homeLoans').get(id)
          if (current ? !original || original.id !== id || original.updated_at !== current.updated_at : !!original) {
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
        })
      } finally { db.close() }
    },
    async remove(original: HomeLoan): Promise<void> {
      const db = await connect(databaseName)
      try {
        await withQueuedWrite(db, ['homeLoans', 'transactions'], async (tx) => {
          const current = await tx.objectStore('homeLoans').get(id)
          if (!current || original.id !== id || current.updated_at !== original.updated_at) {
            throw new Error('This loan changed in another tab. Cancel and reload Loans.')
          }
          validateSavedHomeLoan(current, todayLocal())
          await reconcileHomeLoan(tx, current, null, id)
        })
      } finally { db.close() }
    },
  }
}

export const homeLoanRepository = createHomeLoanRepository()
export const personalLoanRepository = createHomeLoanRepository(DATABASE_NAME, 'personal')

type ChitTransaction = QueuedTransaction

function chitInvestments(chit: Chit) {
  return chitSchedule(chit).filter((entry) => isChitMonthPaid(chit, entry.month) && entry.amount_paise > 0)
    .map((entry) => ({
      id: `chit:${chit.id}:${entry.month}`, chit_id: chit.id, type: 'investment' as const,
      category: 'Chit fund', description: chit.payment_tracking === 'explicit'
        ? `${chit.name} installment payment` : `${chit.name} installment (assumed paid)`,
      transaction_date: `${entry.month}-01`, amount_paise: entry.amount_paise,
    }))
}

function validateSavedChit(chit: Chit, today: string) {
  validateChit(chit, today)
  if (!chit.id || (chit.posted_through !== '' && (!isValidDate(`${chit.posted_through}-01`)
      || chit.posted_through > today.slice(0, 7)))
    || (chit.payment_tracking !== undefined && chit.payment_tracking !== 'explicit')
    || (chit.payment_tracking === 'explicit' && chit.posted_through
      && (chit.posted_through < chit.start_month || chit.posted_through > chit.end_month))
    || (chit.reversed_months !== undefined && (!Array.isArray(chit.reversed_months)
      || chit.payment_tracking !== 'explicit' || new Set(chit.reversed_months).size !== chit.reversed_months.length
      || chit.reversed_months.some((month) => typeof month !== 'string' || !isValidDate(`${month}-01`)
        || month < chit.start_month || month > chit.posted_through)))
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
    throw new Error('Linked chit investments are missing or invalid. Recovery is needed before changing chits.')
  }
  const desired = next.flatMap(chitInvestments)
  const desiredIds = new Set(desired.map((entry) => entry.id))
  const timestamp = new Date().toISOString()
  await Promise.all([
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
        return await withQueuedWrite(db, ['chits', 'transactions'], async (tx) => {
          const current = await tx.objectStore('chits').getAll()
          for (const chit of current) validateSavedChit(chit, today)
          const next = current.map((chit) => chit.payment_tracking === 'explicit' ? chit : {
            ...chit, posted_through: '', payment_tracking: 'explicit' as const,
            updated_at: new Date(Math.max(Date.now(), Date.parse(chit.updated_at) + 1)).toISOString(),
          })
          await reconcileChits(tx, current, next)
          return next.sort((a, b) => a.start_month.localeCompare(b.start_month) || a.name.localeCompare(b.name))
        })
      } finally { db.close() }
    },
    async save(input: ChitInput, original?: Chit): Promise<Chit> {
      const validated = validateChit(input)
      const db = await connect(databaseName)
      try {
        return await withQueuedWrite(db, ['chits', 'transactions'], async (tx) => {
          const all = await tx.objectStore('chits').getAll()
          for (const chit of all) validateSavedChit(chit, todayLocal())
          const current = original ? all.find((chit) => chit.id === original.id) : undefined
          if (original && (!current || current.updated_at !== original.updated_at)) {
            throw new Error('This chit changed in another tab. Cancel and reload Chits.')
          }
          const paidCount = current?.payment_tracking === 'explicit' && current.posted_through
            ? chitSchedule(current).filter((entry) => entry.month <= current.posted_through).length : 0
          const validatedSchedule = chitSchedule(validated)
          if (paidCount > validatedSchedule.length) {
            throw new Error('The chit schedule cannot be shorter than the number of confirmed installments.')
          }
          const reversedIndexes = new Set(current ? chitSchedule(current)
            .flatMap((entry, index) => current.reversed_months?.includes(entry.month) ? [index] : []) : [])
          if (validatedSchedule.slice(0, paidCount).some((entry, index) => !reversedIndexes.has(index) && entry.amount_paise <= 0)) {
            throw new Error('A confirmed payment must keep a positive installment amount.')
          }
          const timestamp = new Date(Math.max(Date.now(), current ? Date.parse(current.updated_at) + 1 : 0)).toISOString()
          const saved: Chit = {
            ...validated, id: current?.id ?? createId(),
            posted_through: paidCount ? validatedSchedule[paidCount - 1].month : '',
            payment_tracking: 'explicit',
            ...(reversedIndexes.size ? { reversed_months: [...reversedIndexes].map((index) => validatedSchedule[index].month) } : {}),
            created_at: current?.created_at ?? timestamp, updated_at: timestamp,
          }
          await reconcileChits(tx, all, [...all.filter((chit) => chit.id !== saved.id), saved])
          return saved
        })
      } finally { db.close() }
    },
    async pay(original: Chit, month: string, amountPaise: number): Promise<Chit> {
      if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0) {
        throw new Error('Enter a positive installment payment amount.')
      }
      const db = await connect(databaseName)
      try {
        return await withQueuedWrite(db, ['chits', 'transactions'], async (tx) => {
          const all = await tx.objectStore('chits').getAll()
          for (const chit of all) validateSavedChit(chit, todayLocal())
          const current = original ? all.find((chit) => chit.id === original.id) : undefined
          if (!current || current.updated_at !== original.updated_at) {
            throw new Error('This chit changed in another tab. Cancel and reload Chits.')
          }
          if (current.payment_tracking !== 'explicit') {
            throw new Error('Reload Chits before recording a payment.')
          }
          const nextInstallment = chitSchedule(current).find((entry) => !isChitMonthPaid(current, entry.month))
          if (!nextInstallment || nextInstallment.month !== month) {
            throw new Error(`Pay the next unpaid installment${nextInstallment ? ` (${nextInstallment.month})` : ''} before moving on.`)
          }
          if (month > todayLocal().slice(0, 7)) {
            throw new Error('A future chit installment cannot be recorded as paid.')
          }
          const overrides = new Map(current.overrides.map((entry) => [entry.month, entry.amount_paise]))
          overrides.set(month, amountPaise)
          const timestamp = new Date(Math.max(Date.now(), Date.parse(current.updated_at) + 1)).toISOString()
          const saved: Chit = {
            ...current,
            overrides: [...overrides].map(([entryMonth, amount_paise]) => ({ month: entryMonth, amount_paise })),
            posted_through: month > current.posted_through ? month : current.posted_through,
            reversed_months: (current.reversed_months ?? []).filter((entry) => entry !== month),
            updated_at: timestamp,
          }
          await reconcileChits(tx, all, [...all.filter((chit) => chit.id !== saved.id), saved])
          return saved
        })
      } finally { db.close() }
    },
    async close(original: Chit, totalPayout: number, date: string, charges = 0, earlyApproved = false): Promise<Transaction> {
      validateChitClosure(original, date, totalPayout, todayLocal(), earlyApproved)
      const netPayout = chitNetPayout(totalPayout, charges)
      const db = await connect(databaseName)
      try {
        return await withQueuedWrite(db, ['chits', 'transactions'], async (tx) => {
          const all = await tx.objectStore('chits').getAll()
          for (const chit of all) validateSavedChit(chit, todayLocal())
          const current = all.find((chit) => chit.id === original.id)
          if (!current || current.updated_at !== original.updated_at) {
            throw new Error('This chit changed in another tab. Cancel and reload Chits.')
          }
          validateChitClosure(current, date, totalPayout, todayLocal(), earlyApproved)
          const timestamp = new Date().toISOString()
          const income: Transaction = {
            id: `chit-payout:${current.id}`, type: 'income', category: 'Chit payout',
            description: `${current.name} final payout`,
            amount_paise: netPayout, transaction_date: date,
            created_at: timestamp, updated_at: timestamp,
          }
          await reconcileChits(tx, all, all.filter((chit) => chit.id !== current.id), income)
          return income
        })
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
        return await withQueuedWrite(db, ['insurancePolicies', 'transactions'], async (tx) => {
          const policies = await tx.objectStore('insurancePolicies').getAll()
          const records = await tx.objectStore('transactions').getAll()
          policies.forEach(validateSavedInsurance)
          verifyInsuranceExpenses(policies, records)
          const current = original ? policies.find((policy) => policy.id === original.id) : undefined
          if (original && (!current || current.updated_at !== original.updated_at)) {
            throw new Error('This policy changed in another tab. Cancel and reload Insurance.')
          }
          if (validated.payments.some((payment) => payment.due_date.slice(0, 7) > todayLocal().slice(0, 7)
            && !current?.payments.some((existing) => existing.id === payment.id && existing.due_date === payment.due_date))) {
            throw new Error('A future renewal month cannot be recorded as paid.')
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
        })
      } finally { db.close() }
    },
    async remove(original: InsurancePolicy): Promise<void> {
      const db = await connect(databaseName)
      try {
        await withQueuedWrite(db, ['insurancePolicies', 'transactions'], async (tx) => {
          const policies = await tx.objectStore('insurancePolicies').getAll()
          const records = await tx.objectStore('transactions').getAll()
          policies.forEach(validateSavedInsurance)
          verifyInsuranceExpenses(policies, records)
          const current = policies.find((policy) => policy.id === original.id)
          if (!current || current.updated_at !== original.updated_at) {
            throw new Error('This policy changed in another tab. Cancel and reload Insurance before deleting it.')
          }
          const linked = records.filter((record) => record.insurance_policy_id === current.id)
          await Promise.all([
            Promise.resolve().then(() => tx.objectStore('insurancePolicies').delete(current.id)),
            ...linked.map((record) => Promise.resolve().then(() => tx.objectStore('transactions').delete(record.id))),
          ])
        })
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
        || !isValidDate(`${record.month}-01`) || typeof record.date !== 'string' || !isValidDate(record.date)
        || record.month > todayLocal().slice(0, 7) || record.date > todayLocal()
        || typeof record.amount_paise !== 'number') {
        throw new Error('The backup contains an invalid card payment.')
      }
      validateCardPaymentAmount(record.amount_paise)
      requireTimestamps('updated_at')
      break
    case 'equityContributions':
      if (record.archived !== undefined && typeof record.archived !== 'boolean') {
        throw new Error('The backup contains an invalid SIP archive status.')
      }
      if (!record.archived) validateDomain<EquityContributionInput>(validateEquityContribution)
      else if (!Array.isArray(record.allocations) || record.allocations.length !== 0
        || record.unallocated_amount_paise !== record.amount_paise
        || typeof record.date !== 'string' || !isValidDate(record.date) || record.date > todayLocal()) {
        throw new Error('The backup contains an invalid archived SIP contribution.')
      }
      if (!Number.isSafeInteger(record.amount_paise) || (record.amount_paise as number) <= 0) {
        throw new Error('The backup contains an invalid SIP contribution amount.')
      }
      if (!Array.isArray(record.allocations)
        || (record.unallocated_amount_paise !== undefined
          && (!Number.isSafeInteger(record.unallocated_amount_paise) || (record.unallocated_amount_paise as number) < 0))
        || record.allocations.reduce((total: number, allocation: { amount_paise: number }) => total + allocation.amount_paise, 0)
          + ((record.unallocated_amount_paise as number | undefined) ?? 0) !== record.amount_paise) {
        throw new Error('The backup contains an inconsistent SIP contribution total.')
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
      if (typeof record.expenses_through !== 'string' || !isValidDate(record.expenses_through)) {
        throw new Error('The backup contains an invalid home-loan expense date.')
      }
      requireTimestamps('created_at', 'updated_at')
      break
    case 'chits':
      validateDomain<ChitInput>(validateChit)
      if (typeof record.posted_through !== 'string'
        || (record.posted_through !== '' && !isValidDate(`${record.posted_through}-01`))
        || (record.payment_tracking !== undefined && record.payment_tracking !== 'explicit')) {
        throw new Error('The backup contains an invalid chit posting month.')
      }
      requireTimestamps('created_at', 'updated_at')
      validateDomain<Chit>((chit) => validateSavedChit(chit, todayLocal()))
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

        await withQueuedWrite(database, [...BACKUP_STORE_NAMES], async (write) => {
          const requests: Promise<unknown>[] = []
          for (const storeName of BACKUP_STORE_NAMES) {
            const store = write.objectStore(storeName)
            for (const record of additions[storeName]) requests.push(store.add(record as never))
          }
          await Promise.all(requests)
        })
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

type SyncCollection = Exclude<BackupStoreName, 'loanDocuments'>

export interface LedgerWriteChange {
  collection: SyncCollection
  record_id: string
  data: BackupRecord | null
  deleted: boolean
}

export interface PendingLedgerWrite {
  operationId: string
  queuedAt: string
  changes: LedgerWriteChange[]
  attachments?: PendingAttachmentChange[]
}

export interface PendingAttachmentChange {
  recordId: string
  loanId: string
  document: LoanDocument | null
}

function validateQueuedChanges(changes: LedgerWriteChange[]) {
  if (changes.length < 1 || changes.length > 1000) {
    throw new Error('A queued save must contain between 1 and 1000 record changes.')
  }
  const keys = new Set<string>()
  for (const change of changes) {
    if (!BACKUP_STORE_NAMES.includes(change.collection) || (change.collection as string) === 'loanDocuments'
      || typeof change.record_id !== 'string' || !change.record_id || change.record_id.length > 200
      || typeof change.deleted !== 'boolean') {
      throw new Error('A queued save contains an invalid record key or deletion status.')
    }
    if ((change.collection === 'equityPortfolio' && change.record_id !== 'primary')
      || (change.collection === 'homeLoans' && !['primary', 'personal'].includes(change.record_id))) {
      throw new Error('A queued save contains an invalid singleton record key.')
    }
    const key = JSON.stringify([change.collection, change.record_id])
    if (keys.has(key)) throw new Error('A queued save contains duplicate record keys.')
    keys.add(key)
    if (change.deleted) {
      if (change.data !== null) throw new Error('A queued deletion must not contain record data.')
    } else {
      if (!isObject(change.data) || recordKey(change.collection, change.data) !== change.record_id) {
        throw new Error('A queued save has mismatched record data.')
      }
      validateBackupRecord(change.collection, change.data)
    }
  }
}

function pendingWrite(changes: LedgerWriteChange[], attachments: PendingAttachmentChange[] = []): PendingLedgerWrite {
  if (changes.length) validateQueuedChanges(changes)
  if (changes.length + attachments.length > 1000) {
    throw new Error('This linked save contains too many changes to queue safely. No records were changed.')
  }
  if (new TextEncoder().encode(JSON.stringify(changes)).length > 1024 * 1024) {
    throw new Error('This linked save is too large to queue safely. No records were changed.')
  }
  return {
    operationId: createId(), queuedAt: new Date().toISOString(), changes,
    ...(attachments.length ? { attachments } : {}),
  }
}

type QueuedTransaction = IDBPTransaction<LedgerDatabase, (BackupStoreName | 'syncOutbox' | 'syncControl')[], 'readwrite'>

async function abortQueuedWrite<
  Stores extends (BackupStoreName | 'syncOutbox' | 'syncControl' | 'syncExcluded')[],
>(transaction: IDBPTransaction<LedgerDatabase, Stores, 'readwrite'>, reason: unknown): Promise<never> {
  try {
    transaction.abort()
  } catch (abortReason) {
    if (!(abortReason instanceof DOMException) || abortReason.name !== 'InvalidStateError') throw abortReason
  }
  const aborted = await transaction.done.then(
    () => ({ ok: true as const }),
    (failure: unknown) => ({ ok: false as const, reason: failure }),
  )
  if (!aborted.ok && reason instanceof DOMException && reason.name === 'TransactionInactiveError') {
    throw aborted.reason
  }
  throw reason
}

async function withQueuedWrite<R>(
  database: IDBPDatabase<LedgerDatabase>,
  stores: BackupStoreName[],
  write: (transaction: QueuedTransaction) => Promise<R>,
): Promise<R> {
  const scope: (BackupStoreName | 'syncOutbox' | 'syncControl')[] = [...stores, 'syncOutbox', 'syncControl']
  const transaction = database.transaction(scope, 'readwrite')
  const completion = transaction.done.then(
    () => ({ ok: true as const }),
    (reason: unknown) => ({ ok: false as const, reason }),
  )
  try {
    if ((await transaction.objectStore('syncControl').get('primary'))?.setup) {
      throw new Error('First-sync setup is pending. Retry setup before editing financial records.')
    }
    // Compare within the write transaction so reconcilers, cascades and restores cannot omit a mutation.
    const before = await Promise.all(stores.map((name) => transaction.objectStore(name).getAll()))
    const result = await write(transaction)
    const after = await Promise.all(stores.map((name) => transaction.objectStore(name).getAll()))
    const changes: LedgerWriteChange[] = []
    const attachments: PendingAttachmentChange[] = []
    for (const [index, collection] of stores.entries()) {
      if (collection === 'loanDocuments') {
        const prior = new Map(before[index].map((record) => [record.id, record]))
        const current = new Map(after[index].map((record) => [record.id, record]))
        for (const record of after[index]) {
          if ('file' in record && !prior.has(record.id)) {
            validateDocument(record.file)
            attachments.push({ recordId: record.id, loanId: record.loanId, document: record })
          }
        }
        for (const record of before[index]) {
          if ('file' in record && !current.has(record.id)) {
            attachments.push({ recordId: record.id, loanId: record.loanId, document: null })
          }
        }
        continue
      }
      const prior = new Map(before[index].map((record) => [record.id, record]))
      const current = new Map(after[index].map((record) => [record.id, record]))
      for (const record of after[index]) {
        if (stableJson(prior.get(record.id)) !== stableJson(record)) {
          const data: unknown = JSON.parse(JSON.stringify(record))
          if (!isObject(data)) throw new Error('Could not queue the saved financial record.')
          changes.push({ collection, record_id: record.id, data, deleted: false })
        }
      }
      for (const record of before[index]) {
        if (!current.has(record.id)) changes.push({ collection, record_id: record.id, data: null, deleted: true })
      }
    }
    if (changes.length || attachments.length) {
      await transaction.objectStore('syncOutbox').add(pendingWrite(changes, attachments))
    }
    const committed = await completion
    if (!committed.ok) throw committed.reason
    if (changes.length || attachments.length) notifySyncQueueChanged()
    return result
  } catch (reason) {
    return abortQueuedWrite(transaction, reason)
  }
}

export interface LocalSyncRecord {
  collection: BackupStoreName
  record: BackupRecord
}

export function validateSyncRecords(records: LocalSyncRecord[]) {
  const stores = new Map<BackupStoreName, BackupRecord[]>(BACKUP_STORE_NAMES.map((name) => [name, []]))
  const keys = new Set<string>()
  for (const { collection, record } of records) {
    const entries = stores.get(collection)
    if (!entries) throw new Error('Cloud snapshot contains an unknown collection.')
    const id = recordKey(collection, record)
    const key = JSON.stringify([collection, id])
    if (keys.has(key)) throw new Error('Cloud snapshot contains duplicate record keys.')
    keys.add(key)
    validateBackupRecord(collection, record)
    if (collection === 'loanDocuments') {
      if (!isBlob(record.file)) throw new Error('Cloud attachment is missing its file.')
      validateDocument(record.file)
    }
    entries.push(record)
  }
  const transactions = stores.get('transactions')!
  const loans = stores.get('loans')!
  const loanIds = new Set(loans.map((record) => record.id))
  for (const document of stores.get('loanDocuments')!) {
    if (!loanIds.has(document.loanId)) throw new Error('Cloud attachment has no matching loan.')
  }
  const cardIds = new Set(stores.get('creditCards')!.map((record) => record.id))
  const cardMonths = new Set<string>()
  for (const payment of stores.get('cardPayments')!) {
    if (typeof payment.amount_paise !== 'number') throw new Error('Cloud card payment has an invalid amount.')
    validateCardPaymentAmount(payment.amount_paise)
    const key = JSON.stringify([payment.cardId, payment.month])
    if (!cardIds.has(payment.cardId) || cardMonths.has(key)) throw new Error('Cloud card payment has invalid or duplicate linkage.')
    cardMonths.add(key)
    const linked = transactions.find((record) => record.id === payment.id)
    if (!linked || linked.card_payment_id !== payment.id || linked.amount_paise !== payment.amount_paise
      || linked.transaction_date !== payment.date || linked.type !== 'expense') throw new Error('Cloud card payment expense is inconsistent.')
  }
  const homeLoans = stores.get('homeLoans')!
  for (const record of homeLoans) {
    const loan = record as unknown as HomeLoan
    validateSavedHomeLoan(loan, todayLocal())
    const expected = homeLoanExpenses(loan, loan.expenses_through)
    const linked = transactions.filter((entry) => entry.home_loan_id === loan.id)
    if (linked.length !== expected.length || expected.some((entry) => !linked.some((item) =>
      item.id === entry.id && item.amount_paise === entry.amount_paise && item.transaction_date === entry.transaction_date
      && item.description === entry.description && item.category === entry.category && item.type === entry.type))) {
      throw new Error('Cloud loan expenses are inconsistent.')
    }
  }
  const chits = stores.get('chits')!
  for (const record of chits) validateSavedChit(record as unknown as Chit, todayLocal())
  const expectedChits = chits.flatMap((record) => chitInvestments(record as unknown as Chit))
  const linkedChits = transactions.filter((record) => record.chit_id)
  if (linkedChits.length !== expectedChits.length || expectedChits.some((entry) => !linkedChits.some((item) =>
    item.id === entry.id && item.chit_id === entry.chit_id && item.amount_paise === entry.amount_paise
    && item.transaction_date === entry.transaction_date && item.type === entry.type
    && item.description === entry.description && item.category === entry.category))) throw new Error('Cloud chit investments are inconsistent.')
  verifyInsuranceExpenses(stores.get('insurancePolicies')! as unknown as InsurancePolicy[], transactions as unknown as Transaction[])
  const contributions = stores.get('equityContributions')!
  for (const contribution of contributions) {
    const linked = transactions.find((record) => record.id === contribution.transaction_id)
    if (!linked || linked.equity_contribution_id !== contribution.id || linked.type !== 'investment'
      || linked.category !== 'SIP' || linked.amount_paise !== contribution.amount_paise
      || linked.transaction_date !== contribution.date) throw new Error('Cloud SIP investment is inconsistent.')
  }
  for (const loan of loans) {
    const linked = transactions.filter((record) => record.loan_id === loan.id)
    const savedLoan = loan as unknown as Loan
    if (!loanInvestmentsMatch(savedLoan, linked as unknown as Transaction[])) {
      throw new Error('Cloud P2P principal investment is inconsistent.')
    }
  }
  for (const record of transactions) {
    if ((record.card_payment_id && !stores.get('cardPayments')!.some((payment) => payment.id === record.card_payment_id && payment.id === record.id))
      || (record.equity_contribution_id && !contributions.some((entry) => entry.id === record.equity_contribution_id && entry.transaction_id === record.id))
      || (record.home_loan_id && !homeLoans.some((entry) => entry.id === record.home_loan_id))
      || (record.chit_id && !chits.some((entry) => entry.id === record.chit_id))
      || (record.loan_id && !loanIds.has(record.loan_id))) throw new Error('Cloud transaction has an orphaned module link.')
  }
}

function syncStateFingerprint(records: LocalSyncRecord[]) {
  return stableJson(records.map(({ collection, record }) => ({
    collection, record: collection === 'loanDocuments' && isBlob(record.file)
      ? { ...record, file: { type: record.file.type, size: record.file.size } } : record,
  })))
}

export interface SyncSetupStatus {
  financialRecords: number
  attachments: number
  attachmentBytes: number
  pendingOperations: number
}

export interface SyncSetupReview extends SyncSetupStatus {
  records: LocalSyncRecord[]
  pendingOperationIds: string[]
}

export async function verifySyncBackup(input: unknown, records: LocalSyncRecord[]): Promise<void> {
  const backup = validateBackup(input)
  validateSyncRecords(records)
  for (const collection of BACKUP_STORE_NAMES) {
    const local = records.filter((entry) => entry.collection === collection)
    const saved = new Map(backup[collection].map((record) => [recordKey(collection, record), record]))
    if (local.length !== saved.size) throw new Error('The backup does not match this complete ledger. Download a fresh backup and try again.')
    for (const { record } of local) {
      const copy = saved.get(recordKey(collection, record))
      if (!copy || !await sameBackupRecord(collection, record, copy)) {
        throw new Error('The backup does not match this complete ledger, including attachment bytes. Download a fresh backup and try again.')
      }
    }
  }
}

export async function exportSyncBackup(records: LocalSyncRecord[]): Promise<Blob> {
  validateSyncRecords(records)
  const stores = {} as BackupStores
  for (const collection of BACKUP_STORE_NAMES) {
    stores[collection] = await Promise.all(records.filter((entry) => entry.collection === collection)
      .map(({ record }) => encodeBackupRecord(collection, record)))
  }
  return new Blob([JSON.stringify({
    format: BACKUP_FORMAT, version: BACKUP_VERSION, exportedAt: new Date().toISOString(), stores,
  }, null, 2)], { type: 'application/json' })
}

export interface SyncControl {
  enabled: boolean
  paused: boolean
  autoSync?: boolean
  lastSuccess?: string
  setup?: {
    operationId: string
    source: 'local' | 'cloud'
    expected: import('./sync').CloudSnapshot
    records: LocalSyncRecord[]
    excludedRecords?: { collection: BackupStoreName; record_id: string }[]
    uploadDocuments?: string[]
    checkpoint: string
    desired: import('./sync').RemoteChange[] | null
  }
}

function setupFingerprint(records: LocalSyncRecord[], pending: PendingLedgerWrite[]) {
  return stableJson({ records: syncStateFingerprint(records), pending })
}

export function createSyncControlRepository(databaseName = DATABASE_NAME) {
  return {
    async get(): Promise<SyncControl> {
      const database = await connect(databaseName)
      try { return await database.get('syncControl', 'primary') ?? { enabled: false, paused: true } }
      finally { database.close() }
    },
    async pause(paused: boolean): Promise<void> {
      const database = await connect(databaseName)
      try {
        const tx = database.transaction('syncControl', 'readwrite')
        const state = await tx.store.get('primary') ?? { enabled: false, paused: true }
        await tx.store.put({ ...state, paused, ...(paused ? { autoSync: false } : {}) }, 'primary')
        await tx.done
      } finally { database.close() }
    },
    async setAutomatic(autoSync: boolean): Promise<SyncControl> {
      const database = await connect(databaseName)
      try {
        const tx = database.transaction('syncControl', 'readwrite')
        const state = await tx.store.get('primary') ?? { enabled: false, paused: true }
        if (autoSync && (!state.enabled || state.setup)) {
          await tx.done
          throw new Error('Complete first-sync setup before enabling automatic sync.')
        }
        const next = { ...state, autoSync, ...(autoSync ? { paused: false } : {}) }
        await tx.store.put(next, 'primary')
        await tx.done
        if (typeof window !== 'undefined') window.dispatchEvent(new Event('ledger-sync-control-changed'))
        return next
      } finally { database.close() }
    },
    async cancel(operationId: string): Promise<void> {
      const database = await connect(databaseName)
      try {
        const tx = database.transaction('syncControl', 'readwrite')
        const state = await tx.store.get('primary')
        if (state?.setup?.operationId !== operationId) {
          await tx.done
          throw new Error('Pending setup changed. Reload before retrying cancellation.')
        }
        await tx.store.put({ enabled: false, paused: true }, 'primary')
        await tx.done
      } finally { database.close() }
    },
    async capture() {
      const database = await connect(databaseName)
      try {
        const tx = database.transaction([...BACKUP_STORE_NAMES, 'syncOutbox'], 'readonly')
        const records: LocalSyncRecord[] = []
        for (const collection of BACKUP_STORE_NAMES) {
          for (const record of await tx.objectStore(collection).getAll()) records.push({ collection, record: { ...record } })
        }
        const pending = await tx.objectStore('syncOutbox').getAll()
        await tx.done
        return { records, pending, checkpoint: setupFingerprint(records, pending) }
      } finally { database.close() }
    },
    async stage(setup: NonNullable<SyncControl['setup']>): Promise<void> {
      await this.finish(setup.records, setup.checkpoint, { enabled: false, paused: true, setup }, false)
    },
    async finish(records: LocalSyncRecord[], checkpoint: string, control: SyncControl, replace = true): Promise<void> {
      validateSyncRecords(records)
      const database = await connect(databaseName)
      const tx = database.transaction([...BACKUP_STORE_NAMES, 'syncOutbox', 'syncControl', 'syncExcluded'], 'readwrite')
      const done = tx.done.then(() => ({ ok: true as const }), (reason: unknown) => ({ ok: false as const, reason }))
      try {
        const current: LocalSyncRecord[] = []
        for (const collection of BACKUP_STORE_NAMES) {
          for (const record of await tx.objectStore(collection).getAll()) current.push({ collection, record: { ...record } })
        }
        const pending = await tx.objectStore('syncOutbox').getAll()
        if (setupFingerprint(current, pending) !== checkpoint) throw new Error('Local ledger changed after review. Pending setup is retained; do not discard its operation ID.')
        if (databaseName === DATABASE_NAME && !isCurrentLedgerDatabaseName(database.name)) throw new Error('Account changed. Local records were not replaced.')
        const existing = await tx.objectStore('syncControl').get('primary')
        if (!replace && existing?.setup) throw new Error('An attempted setup already exists. Retry that operation first.')
        if (replace) {
          for (const collection of BACKUP_STORE_NAMES) await tx.objectStore(collection).clear()
          for (const { collection, record } of records) await tx.objectStore(collection).add(record as never)
          await tx.objectStore('syncOutbox').clear()
          await tx.objectStore('syncExcluded').clear()
          for (const excluded of existing?.setup?.excludedRecords ?? []) {
            const key = JSON.stringify([excluded.collection, excluded.record_id])
            await tx.objectStore('syncExcluded').put({ ...excluded, key }, key)
          }
        }
        await tx.objectStore('syncControl').put(control, 'primary')
        const result = await done
        if (!result.ok) throw result.reason
      } catch (reason) {
        try { tx.abort() } catch (error) {
          if (!(error instanceof DOMException) || error.name !== 'InvalidStateError') throw error
        }
        await done
        throw reason
      } finally { database.close() }
    },
    async success(): Promise<void> {
      const database = await connect(databaseName)
      try {
        const tx = database.transaction('syncControl', 'readwrite')
        const state = await tx.store.get('primary')
        if (!state?.enabled || state.setup) throw new Error('Complete first-sync setup before syncing.')
        await tx.store.put({ ...state, lastSuccess: new Date().toISOString() }, 'primary')
        await tx.done
      } finally { database.close() }
    },
  }
}

export function createSyncSetupRepository(databaseName = DATABASE_NAME) {
  async function readState() {
    const database = await connect(databaseName)
    try {
      const tx = database.transaction([...BACKUP_STORE_NAMES, 'syncOutbox'], 'readonly')
      const records: LocalSyncRecord[] = []
      for (const collection of BACKUP_STORE_NAMES) {
        for (const record of await tx.objectStore(collection).getAll()) records.push({ collection, record: { ...record } })
      }
      const pending = await tx.objectStore('syncOutbox').getAll()
      await tx.done
      if (databaseName === DATABASE_NAME && !isCurrentLedgerDatabaseName(database.name)) {
        throw new Error('The signed-in account changed. Sync setup was not prepared.')
      }
      return { records, pending, database: database.name }
    } finally { database.close() }
  }

  function status(records: LocalSyncRecord[], pending: PendingLedgerWrite[]): SyncSetupStatus {
    const documents = records.filter(({ collection }) => collection === 'loanDocuments')
    return {
      financialRecords: records.length - documents.length,
      attachments: documents.length,
      attachmentBytes: documents.reduce((total, { record }) => {
        if (!isBlob(record.file)) throw new Error('A local attachment is missing its file. Sync setup was not prepared.')
        return total + record.file.size
      }, 0),
      pendingOperations: pending.length,
    }
  }

  return {
    async snapshot(): Promise<{ records: LocalSyncRecord[]; pending: PendingLedgerWrite[] }> {
      const { records, pending } = await readState()
      return { records, pending }
    },
    async status(): Promise<SyncSetupStatus> {
      const { records, pending } = await readState()
      return status(records, pending)
    },
    async review(input: unknown): Promise<SyncSetupReview> {
      validateBackup(input)
      const initial = await readState()
      await verifySyncBackup(input, initial.records)
      // Blob reads must finish outside IndexedDB transactions. Recheck for intervening saves afterward.
      const current = await readState()
      if (initial.database !== current.database
        || syncStateFingerprint(initial.records) !== syncStateFingerprint(current.records)
        || stableJson(initial.pending) !== stableJson(current.pending)) {
        throw new Error('Local records or pending saves changed during backup verification. Download a fresh backup and try again.')
      }
      return {
        ...status(initial.records, initial.pending),
        records: initial.records,
        pendingOperationIds: initial.pending.map((operation) => operation.operationId),
      }
    },
  }
}

export const syncSetupRepository = createSyncSetupRepository()

export async function eraseLocalLedgerData(ownerId: string): Promise<void> {
  const databaseName = userDatabaseName(ownerId)
  if (!isCurrentLedgerDatabaseName(databaseName)) {
    throw new Error('The active account changed. Local data was not erased.')
  }
  const database = await connect(databaseName)
  const stores: (BackupStoreName | 'syncOutbox' | 'syncControl' | 'syncExcluded')[] =
    [...BACKUP_STORE_NAMES, 'syncOutbox', 'syncControl', 'syncExcluded']
  const tx = database.transaction(stores, 'readwrite')
  const done = tx.done.then(() => ({ ok: true as const }), (reason: unknown) => ({ ok: false as const, reason }))
  try {
    if (database.name !== databaseName || !isCurrentLedgerDatabaseName(database.name)) {
      throw new Error('The active account changed. Local data was not erased.')
    }
    if ((await tx.objectStore('syncControl').get('primary'))?.setup) {
      throw new Error('Finish or safely cancel first-sync setup before erasing local data.')
    }
    for (const store of stores) await tx.objectStore(store).clear()
    if (!isCurrentLedgerDatabaseName(database.name)) {
      throw new Error('The active account changed. Local data was not erased.')
    }
    const result = await done
    if (!result.ok) throw result.reason
  } catch (reason) {
    try { tx.abort() } catch (error) {
      if (!(error instanceof DOMException) || error.name !== 'InvalidStateError') throw error
    }
    await done
    throw reason
  } finally {
    database.close()
  }
  notifySyncQueueChanged()
}

export function createLocalSyncStore(databaseName = DATABASE_NAME) {
  return {
    async checkpoint(): Promise<string> {
      const database = await connect(databaseName)
      try {
        const tx = database.transaction([...BACKUP_STORE_NAMES, 'syncOutbox'], 'readonly')
        const records: LocalSyncRecord[] = []
        const pending = await tx.objectStore('syncOutbox').count()
        if (pending) throw new Error('Upload pending changes before downloading cloud records.')
        for (const collection of BACKUP_STORE_NAMES) {
          for (const record of await tx.objectStore(collection).getAll()) records.push({ collection, record: { ...record } })
        }
        await tx.done
        return syncStateFingerprint(records)
      } finally { database.close() }
    },
    async replace(records: LocalSyncRecord[], checkpoint: string, cloudKeys: string[] = []): Promise<void> {
      validateSyncRecords(records)
      const database = await connect(databaseName)
      const scope: (BackupStoreName | 'syncOutbox' | 'syncControl' | 'syncExcluded')[] =
        [...BACKUP_STORE_NAMES, 'syncOutbox', 'syncControl', 'syncExcluded']
      const tx = database.transaction(scope, 'readwrite')
      const completion = tx.done.then(() => ({ ok: true as const }), (reason: unknown) => ({ ok: false as const, reason }))
      try {
        const control = await tx.objectStore('syncControl').get('primary')
        if (control && (!control.enabled || control.paused || control.setup)) {
          throw new Error('Sync paused or setup pending. Local records were not replaced.')
        }
        const existing: LocalSyncRecord[] = []
        if (await tx.objectStore('syncOutbox').count()) throw new Error('New local changes arrived during download. Retry sync.')
        for (const collection of BACKUP_STORE_NAMES) {
          for (const record of await tx.objectStore(collection).getAll()) existing.push({ collection, record: { ...record } })
        }
        if (syncStateFingerprint(existing) !== checkpoint) throw new Error('Local records changed during download. Retry sync.')
        if (databaseName === DATABASE_NAME && !isCurrentLedgerDatabaseName(database.name)) {
          throw new Error('The signed-in account changed during download. Local records were not changed.')
        }
        const cloudKeysSet = new Set(cloudKeys)
        const retainedExcluded: LocalSyncRecord[] = []
        const retainedMarkers: { key: string; collection: BackupStoreName; record_id: string }[] = []
        const existingByKey = new Map(existing.map(({ collection, record }) => [
          JSON.stringify([collection, recordKey(collection, record)]), { collection, record },
        ]))
        for (const marker of await tx.objectStore('syncExcluded').getAll()) {
          if (cloudKeysSet.has(marker.key)) continue
          const localRecord = existingByKey.get(marker.key)
          if (!localRecord) continue
          retainedExcluded.push(localRecord)
          retainedMarkers.push(marker)
        }
        for (const collection of BACKUP_STORE_NAMES) await tx.objectStore(collection).clear()
        for (const { collection, record } of [...records, ...retainedExcluded]) {
          await tx.objectStore(collection).add(record as never)
        }
        await tx.objectStore('syncExcluded').clear()
        for (const marker of retainedMarkers) await tx.objectStore('syncExcluded').put(marker, marker.key)
        const committed = await completion
        if (!committed.ok) throw committed.reason
        notifySyncQueueChanged()
      } catch (reason) {
        return await abortQueuedWrite(tx, reason)
      } finally { database.close() }
    },
  }
}

export function createLocalWriteQueue(databaseName = DATABASE_NAME) {
  return {
    async acknowledge(operation: PendingLedgerWrite): Promise<void> {
      const database = await connect(databaseName)
      try {
        const snapshot = await database.getAll('syncOutbox')
        const entry = snapshot.find((pending) => pending.operationId === operation.operationId)
        if (!entry) throw new Error('The acknowledged operation is no longer pending.')
        for (const [index, attachment] of (entry.attachments ?? []).entries()) {
          const expected = operation.attachments?.[index]
          if (!expected || attachment.recordId !== expected.recordId || attachment.loanId !== expected.loanId
            || Boolean(attachment.document) !== Boolean(expected.document)
            || (attachment.document && expected.document
              && !await sameBackupRecord('loanDocuments', { ...attachment.document }, { ...expected.document }))) {
            throw new Error('The acknowledged attachment differs from the local queue.')
          }
        }
        const transaction = database.transaction(['syncOutbox', 'syncControl'], 'readwrite')
        const completion = transaction.done.then(
          () => ({ ok: true as const }),
          (reason: unknown) => ({ ok: false as const, reason }),
        )
        try {
          const control = await transaction.objectStore('syncControl').get('primary')
          if (control && (!control.enabled || control.paused || control.setup)) {
            throw new Error('Sync paused or setup pending. Pending operations were retained.')
          }
          let cursor = await transaction.objectStore('syncOutbox').openCursor()
          while (cursor && cursor.value.operationId !== operation.operationId) cursor = await cursor.continue()
          if (!cursor) throw new Error('The acknowledged operation is no longer pending.')
          const stored = cursor.value
          if (stableJson(stored.changes) !== stableJson(operation.changes)
            || stored.queuedAt !== operation.queuedAt
            || stableJson(stored) !== stableJson(entry)
            || (stored.attachments?.length ?? 0) !== (operation.attachments?.length ?? 0)) {
            throw new Error('The acknowledged operation differs from the local queue.')
          }
          if (databaseName === DATABASE_NAME && !isCurrentLedgerDatabaseName(database.name)) {
            throw new Error('The signed-in account changed. Pending operations were retained.')
          }
          await cursor.delete()
          const committed = await completion
          if (!committed.ok) throw committed.reason
          notifySyncQueueChanged()
        } catch (reason) {
          // Abort before surfacing mismatched acknowledgments; retain all pending bytes.
          try { transaction.abort() } catch (abortReason) {
            if (!(abortReason instanceof DOMException) || abortReason.name !== 'InvalidStateError') throw abortReason
          }
          await completion
          throw reason
        }
      } finally { database.close() }
    },
    async commit(changes: LedgerWriteChange[]): Promise<PendingLedgerWrite> {
      // Freeze JSON now, before awaiting storage; retries must retain this exact payload.
      const serialized = JSON.stringify(changes)
      const frozen: LedgerWriteChange[] = JSON.parse(serialized)
      validateQueuedChanges(frozen)
      const pending = pendingWrite(frozen)
      const database = await connect(databaseName)
      try {
        const transaction = database.transaction([...BACKUP_STORE_NAMES, 'syncOutbox', 'syncControl'], 'readwrite')
        const completion = transaction.done.then(
          () => ({ ok: true as const }),
          (reason: unknown) => ({ ok: false as const, reason }),
        )
        try {
          if ((await transaction.objectStore('syncControl').get('primary'))?.setup) {
            throw new Error('First-sync setup is pending. Retry setup before editing financial records.')
          }
          await Promise.all(frozen.map((change) => Promise.resolve().then(async () => {
            const store = transaction.objectStore(change.collection)
            if (change.deleted) await store.delete(change.record_id)
            else await store.put(change.data as never)
          })))
          await transaction.objectStore('syncOutbox').add(pending)
          const committed = await completion
          if (!committed.ok) throw committed.reason
          notifySyncQueueChanged()
          return pending
        } catch (reason) {
          return await abortQueuedWrite(transaction, reason)
        }
      } finally {
        database.close()
      }
    },

    async list(): Promise<PendingLedgerWrite[]> {
      const database = await connect(databaseName)
      try {
        return await database.getAll('syncOutbox')
      } finally {
        database.close()
      }
    },
  }
}
