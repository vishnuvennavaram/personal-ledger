import { openDB } from 'idb'
import type { DBSchema } from 'idb'
import type { Transaction, TransactionInput } from '../types/transaction'
import { sortTransactions, validateInput } from './ledger'

interface LedgerDatabase extends DBSchema {
  transactions: {
    key: string
    value: Transaction
    indexes: { transaction_date: string }
  }
}

export const DATABASE_NAME = 'personal-ledger'
const conflictMessage = 'This transaction changed in another tab. Cancel this edit and reload the ledger before trying again.'

function transactionId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  // getRandomValues also works on HTTP LAN origins used for iPhone testing.
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function createLedgerRepository(databaseName = DATABASE_NAME) {
  function connect() {
    return openDB<LedgerDatabase>(databaseName, 1, {
      upgrade(database) {
        const store = database.createObjectStore('transactions', { keyPath: 'id' })
        store.createIndex('transaction_date', 'transaction_date')
      },
      blocked() {
        window.dispatchEvent(new CustomEvent('ledger-storage-blocked'))
      },
    })
  }

  return {
    async list(): Promise<Transaction[]> {
      const database = await connect()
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
      const timestamp = new Date().toISOString()
      const transaction: Transaction = {
        ...validated, id: transactionId(), created_at: timestamp, updated_at: timestamp,
      }
      const database = await connect()
      try {
        await database.add('transactions', transaction)
        return transaction
      } finally {
        database.close()
      }
    },

    async update(original: Transaction, input: TransactionInput): Promise<Transaction> {
      const validated = validateInput(input)
      const database = await connect()
      try {
        const transaction = database.transaction('transactions', 'readwrite')
        const current = await transaction.store.get(original.id)
        if (!current || current.updated_at !== original.updated_at) {
          await transaction.done
          throw new Error(conflictMessage)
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
      const database = await connect()
      try {
        const transaction = database.transaction('transactions', 'readwrite')
        const current = await transaction.store.get(original.id)
        if (!current || current.updated_at !== original.updated_at) {
          await transaction.done
          throw new Error(conflictMessage)
        }
        await Promise.all([transaction.store.delete(original.id), transaction.done])
      } finally {
        database.close()
      }
    },
  }
}

export const ledgerRepository = createLedgerRepository()
