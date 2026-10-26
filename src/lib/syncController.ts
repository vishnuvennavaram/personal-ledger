import {
  createId, createLocalSyncStore, createLocalWriteQueue, createSyncControlRepository,
  validateSyncRecords,
} from './db'
import type { LocalSyncRecord, PendingLedgerWrite } from './db'
import {
  attachmentMetadata, blobSha256, downloadCloudSnapshot, synchronizeAccount, validateCloudSnapshot,
} from './sync'
import type { CloudSnapshot, RemoteChange, SyncTransport } from './sync'
import { validateDocument } from './loanDocuments'

function syncKey(collection: string, recordId: string) {
  return JSON.stringify([collection, recordId])
}

function getRecordId(record: Record<string, unknown>) {
  if (typeof record.id !== 'string' || !record.id) throw new Error('A reviewed record is missing its ID.')
  return record.id
}

function pendingKeys(pending: PendingLedgerWrite[]) {
  const keys = new Set<string>()
  for (const operation of pending) {
    for (const change of operation.changes) keys.add(syncKey(change.collection, change.record_id))
    for (const attachment of operation.attachments ?? []) keys.add(syncKey('loanDocuments', attachment.recordId))
  }
  return keys
}

export interface FirstSyncReview {
  local: LocalSyncRecord[]
  pending: PendingLedgerWrite[]
  cloud: LocalSyncRecord[]
  expected: CloudSnapshot
  checkpoint: string
  deviceOnlyRecords: number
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
      const cloudKeys = new Set(expected.records.map((row) => syncKey(row.collection, row.record_id)))
      const queuedKeys = pendingKeys(capture.pending)
      const deviceOnlyRecords = capture.records.filter(({ collection, record }) =>
        !cloudKeys.has(syncKey(collection, getRecordId(record)))
        && !queuedKeys.has(syncKey(collection, getRecordId(record)))).length
      return { local: capture.records, pending: capture.pending, cloud, expected, checkpoint: capture.checkpoint, deviceOnlyRecords }
    },
    async initialize(review: FirstSyncReview, autoSync = false) {
      checkAccount()
      const operationId = createId()
      const desiredByKey = new Map<string, RemoteChange>()
      const localByKey = new Map<string, LocalSyncRecord>()
      for (const row of review.expected.records) {
        if (!row.deleted && row.data) {
          desiredByKey.set(syncKey(row.collection, row.record_id), {
            collection: row.collection, record_id: row.record_id, data: row.data, deleted: false,
          })
        }
      }
      for (const entry of review.cloud) localByKey.set(syncKey(entry.collection, getRecordId(entry.record)), entry)
      const uploadDocuments = new Set<string>()
      for (const operation of review.pending) {
        for (const change of operation.changes) {
          const key = syncKey(change.collection, change.record_id)
          if (change.deleted) {
            desiredByKey.delete(key)
            localByKey.delete(key)
          } else if (change.data) {
            desiredByKey.set(key, {
              collection: change.collection, record_id: change.record_id, data: change.data, deleted: false,
            })
            localByKey.set(key, { collection: change.collection, record: change.data })
          }
        }
        for (const attachment of operation.attachments ?? []) {
          const key = syncKey('loanDocuments', attachment.recordId)
          const document = attachment.document
          if (!document) {
            desiredByKey.delete(key)
            localByKey.delete(key)
            uploadDocuments.delete(attachment.recordId)
            continue
          }
          if (document.id !== attachment.recordId || document.loanId !== attachment.loanId
            || !(document.file instanceof Blob)) throw new Error('Invalid pending attachment.')
          validateDocument(document.file)
          const metadata = attachmentMetadata({
            id: document.id, loanId: document.loanId, name: document.name, createdAt: document.createdAt,
            objectPath: `${ownerId}/${document.loanId}/${document.id}/${operation.operationId}`,
            mimeType: document.file.type, size: document.file.size, sha256: await blobSha256(document.file),
          }, ownerId)
          desiredByKey.set(key, {
            collection: 'loanDocuments', record_id: document.id, data: { ...metadata }, deleted: false,
          })
          localByKey.set(key, {
            collection: 'loanDocuments',
            record: {
              id: document.id, loanId: document.loanId, name: document.name,
              createdAt: document.createdAt, file: document.file,
            },
          })
          uploadDocuments.add(document.id)
        }
      }
      const cloudKeys = new Set(review.expected.records.map((row) => syncKey(row.collection, row.record_id)))
      const queuedKeys = pendingKeys(review.pending)
      const excludedRecords = review.local.flatMap(({ collection, record }) => {
        const id = getRecordId(record)
        const key = syncKey(collection, id)
        return !cloudKeys.has(key) && !queuedKeys.has(key) ? [{ collection, record_id: id }] : []
      })
      const excludedKeys = new Set(excludedRecords.map((entry) => syncKey(entry.collection, entry.record_id)))
      for (const { collection, record } of review.local) {
        const id = getRecordId(record)
        const key = syncKey(collection, id)
        if (excludedKeys.has(key)) {
          localByKey.set(key, { collection, record })
        }
      }
      const desired = [...desiredByKey.values()]
      const removals = review.expected.records.filter((row) => !row.deleted
        && !desiredByKey.has(syncKey(row.collection, row.record_id))).length
      if (desired.length + removals > 1000 || new TextEncoder().encode(JSON.stringify(desired)).length > 512 * 1024) {
        throw new Error('Cloud records plus pending changes exceed the safe first-sync limit (1000 records / 512 KiB). No setup was staged; a larger-ledger migration is required.')
      }
      checkAccount()
      await control.stage({
        operationId, source: 'cloud', expected: review.expected, desired,
        records: [...localByKey.values()], excludedRecords, uploadDocuments: [...uploadDocuments],
        checkpoint: review.checkpoint,
      })
      return this.retrySetup(autoSync)
    },
    async retrySetup(autoSync = false) {
      checkAccount()
      const state = await control.get()
      const setup = state.setup
      if (!setup) throw new Error('There is no pending first-sync setup to retry.')
      if (!transport.initialize) throw new Error('The server setup API is unavailable. Pending setup was retained.')
      const desired = setup.desired
      if (setup.source === 'local' || setup.uploadDocuments?.length) {
        if (!desired) throw new Error('Pending setup is missing its frozen replacement payload.')
        for (const { collection, record } of setup.records) {
          checkAccount()
          if (collection === 'loanDocuments'
            && (setup.source === 'local' || setup.uploadDocuments?.includes(String(record.id)))) {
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
        enabled: true, paused: !autoSync, autoSync, lastSuccess: new Date().toISOString(),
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
        async replace(records, checkpoint, cloudKeys) { await active(); await local.replace(records, checkpoint, cloudKeys) },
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
