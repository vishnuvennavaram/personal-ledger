let currentDatabaseName: string | null = null

export function setLedgerDatabaseName(name: string | null) {
  currentDatabaseName = name
}

export function getLedgerDatabaseName(): string {
  if (!currentDatabaseName) throw new Error('Sign in with an approved account before opening the ledger.')
  return currentDatabaseName
}

export function isCurrentLedgerDatabaseName(name: string): boolean {
  return currentDatabaseName === name
}

export function userDatabaseName(userId: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) {
    throw new Error('The signed-in account has an invalid ID.')
  }
  return `personal-ledger:user:${userId}`
}
