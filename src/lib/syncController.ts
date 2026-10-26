import {
  createId, createLocalSyncStore, createLocalWriteQueue, createSyncControlRepository,
  validateSyncRecords, verifySyncBackup,
} from './db'
import type { LocalSyncRecord } from './db'
import {
  attachmentMetadata, blobSha256, downloadCloudSnapshot, synchronizeAccount, validateCloudSnapshot,
} from './sync'
import type { CloudSnapshot, RemoteChange, SyncTransport } from './sync'

export interface FirstSyncReview {
  local: LocalSyncRecord[]
  cloud: LocalSyncRecord[]
  expected: CloudSnapshot
  checkpoint: string
}

export function createSyncController(
  ownerId: string, transport: SyncTransport, checkAccount: () => void, databaseName?: string,
) {
  const control = createSyncControlRepository(databaseName)
  const queue = createLocalWriteQueue(databaseName)
  const local = createLocalSyncStore(databaseName)
  async function active() {
    checkAccount()
    const state = await control.get()
    checkAccount()
    if (!state.enabled || state.paused || state.setup) throw new Error('Sync is paused or first-sync setup is incomplete. Pending saves were retained.')
  }
  return {
    control,
    async review(): Promise<FirstSyncReview> {
      checkAccount()
      if ((await control.get()).setup) throw new Error('Retry the existing setup before starting another review.')
      const capture = await control.capture()
      const expected = validateCloudSnapshot(await transport.snapshot(), ownerId)
      const cloud = await downloadCloudSnapshot(ownerId, transport, checkAccount, expected)
      validateSyncRecords(capture.records)
      validateSyncRecords(cloud)
      checkAccount()
      return { local: capture.records, cloud, expected, checkpoint: capture.checkpoint }
    },
    async initialize(review: FirstSyncReview, source: 'local' | 'cloud', localBackup: unknown, cloudBackup: unknown) {
      checkAccount()
      await Promise.all([verifySyncBackup(localBackup, review.local), verifySyncBackup(cloudBackup, review.cloud)])
      checkAccount()
      const operationId = createId()
      const desired: RemoteChange[] | null = source === 'local' ? [] : null
      if (desired) {
        for (const { collection, record } of review.local) {
          if (collection === 'loanDocuments') {
            const { id, loanId, name, createdAt, file } = record
            if (typeof id !== 'string' || typeof loanId !== 'string' || !(file instanceof Blob)) throw new Error('Invalid reviewed attachment.')
            const metadata = attachmentMetadata({
              id, loanId, name, createdAt, objectPath: `${ownerId}/${loanId}/${id}/${operationId}`,
              mimeType: file.type, size: file.size, sha256: await blobSha256(file),
            }, ownerId)
            desired.push({ collection, record_id: id, data: { ...metadata }, deleted: false })
          } else desired.push({ collection, record_id: String(record.id), data: record, deleted: false })
        }
        const keys = new Set(desired.map((row) => JSON.stringify([row.collection, row.record_id])))
        const removals = review.expected.records.filter((row) => !row.deleted && !keys.has(JSON.stringify([row.collection, row.record_id]))).length
        if (desired.length + removals > 1000 || new TextEncoder().encode(JSON.stringify(desired)).length > 512 * 1024) {
          throw new Error('Complete replacement exceeds the safe first-sync limit (1000 combined changes / 512 KiB JSON). No setup was staged; a larger-ledger migration is required.')
        }
      }
      checkAccount()
      await control.stage({
        operationId, source, expected: review.expected, desired,
        records: source === 'local' ? review.local : review.cloud, checkpoint: review.checkpoint,
      })
      return this.retrySetup()
    },
    async retrySetup() {
      checkAccount()
      const state = await control.get()
      const setup = state.setup
      if (!setup) throw new Error('There is no pending first-sync setup to retry.')
      if (!transport.initialize) throw new Error('The server setup API is unavailable. Pending setup was retained.')
      const desired = setup.desired
      if (setup.source === 'local') {
        if (!desired) throw new Error('Pending setup is missing its frozen replacement payload.')
        for (const { collection, record } of setup.records) {
          checkAccount()
          if (collection === 'loanDocuments') {
            const { id, loanId, name, createdAt, file } = record
            if (typeof id !== 'string' || typeof loanId !== 'string' || !(file instanceof Blob)) throw new Error('Invalid staged attachment.')
            const data = desired.find((row) => row.collection === 'loanDocuments' && row.record_id === id)?.data
            if (!data) throw new Error('Pending setup is missing frozen attachment metadata.')
            const metadata = attachmentMetadata(data, ownerId)
            if (metadata.loanId !== loanId || metadata.name !== name || metadata.createdAt !== createdAt
              || metadata.size !== file.size || metadata.mimeType !== file.type || metadata.sha256 !== await blobSha256(file)) {
              throw new Error('Pending setup attachment differs from its frozen metadata.')
            }
            checkAccount()
            await transport.upload(metadata.objectPath, file)
            checkAccount()
          }
        }
      }
      checkAccount()
      const result = await transport.initialize(setup.operationId, setup.expected, desired)
      if (typeof result !== 'object' || result === null || !('operation_id' in result) || result.operation_id !== setup.operationId) {
        throw new Error('Invalid first-sync acknowledgment. Retry the same pending setup.')
      }
      checkAccount()
      await control.finish(setup.records, setup.checkpoint, {
        enabled: true, paused: true, lastSuccess: new Date().toISOString(),
      })
    },
    async cancelSetup() {
      checkAccount()
      const setup = (await control.get()).setup
      if (!setup || !transport.cancelSetup) throw new Error('Safe setup cancellation is unavailable.')
      const result = await transport.cancelSetup(setup.operationId)
      checkAccount()
      if (typeof result !== 'object' || result === null || !('operation_id' in result)
        || result.operation_id !== setup.operationId || !('canceled' in result) || result.canceled !== true) {
        throw new Error('Invalid cancellation acknowledgment. Pending setup retained.')
      }
      await control.cancel(setup.operationId)
    },
    async run() {
      await active()
      const guarded: SyncTransport = {
        async upload(path, file) { await active(); await transport.upload(path, file); await active() },
        async download(path) { await active(); const result = await transport.download(path); await active(); return result },
        async apply(id, changes) { await active(); const result = await transport.apply(id, changes); await active(); return result },
        async snapshot() { await active(); const result = await transport.snapshot(); await active(); return result },
      }
      const result = await synchronizeAccount(ownerId, {
        list: () => queue.list(),
        async acknowledge(operation) { await active(); await queue.acknowledge(operation) },
      }, {
        checkpoint: () => local.checkpoint(),
        async replace(records, checkpoint) { await active(); await local.replace(records, checkpoint) },
      }, guarded, checkAccount)
      await active()
      await control.success()
      return result
    },
  }
}

export async function withAccountSyncLock<T>(ownerId: string, action: () => Promise<T>): Promise<T> {
  if (!navigator.locks) throw new Error('This browser does not support safe cross-tab synchronization. Use a current supported browser; local records are unchanged.')
  return navigator.locks.request(`personal-ledger-sync:${ownerId}`, { ifAvailable: true }, async (lock) => {
    if (!lock) throw new Error('Another tab is syncing this account. Wait for it to finish, then retry.')
    return action()
  })
}
