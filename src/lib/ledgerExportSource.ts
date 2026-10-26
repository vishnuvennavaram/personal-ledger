import type { Account, LedgerAuth } from './auth'
import { createSyncSetupRepository } from './db'
import { createSyncController, withAccountSyncLock } from './syncController'
import { createSyncTransport } from './sync'
import { isCurrentLedgerDatabaseName, userDatabaseName } from './storageScope'
import { mergeLedgerExportRecords } from './ledgerExport'

export async function collectLedgerExportRecords(auth?: LedgerAuth, account?: Account) {
  if (!auth && !account) return (await createSyncSetupRepository().snapshot()).records
  if (!auth || !account) throw new Error('The signed-in account is not ready. No export was created.')

  const guard = () => {
    if (!isCurrentLedgerDatabaseName(userDatabaseName(account.id))) {
      throw new Error('The account locked or changed. No export was created.')
    }
  }
  const token = await auth.syncToken(account.id)
  guard()
  const transport = createSyncTransport(
    import.meta.env.VITE_SUPABASE_URL,
    import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
    token,
  )
  const controller = createSyncController(account.id, transport, guard)
  return withAccountSyncLock(account.id, async () => {
    const review = await controller.review()
    guard()
    return mergeLedgerExportRecords(review.local, review.cloud, review.expected, review.pending)
  })
}
