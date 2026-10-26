import { createClient } from '@supabase/supabase-js'
import type { LedgerWriteChange, PendingLedgerWrite } from './db'
import { validateDocument } from './loanDocuments'
import { userDatabaseName } from './storageScope'

export interface AttachmentMetadata {
  id: string
  loanId: string
  name: string
  createdAt: string
  objectPath: string
  mimeType: string
  size: number
  sha256: string
}

export interface RemoteChange {
  collection: LedgerWriteChange['collection'] | 'loanDocuments'
  record_id: string
  data: Record<string, unknown> | null
  deleted: boolean
}

export interface BatchReceipt {
  operation_id: string
  records: {
    collection: string
    record_id: string
    revision: number
    updated_at: string
    deleted: boolean
  }[]
}

export interface SyncTransport {
  upload(path: string, file: Blob): Promise<void>
  download(path: string): Promise<Blob>
  apply(operationId: string, changes: RemoteChange[]): Promise<unknown>
  snapshot(): Promise<unknown>
  initialize?(operationId: string, expected: CloudSnapshot, desired: RemoteChange[] | null): Promise<unknown>
  cancelSetup?(operationId: string): Promise<unknown>
}

export async function blobSha256(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function createSyncTransport(url: string, publicKey: string, accessToken: string): SyncTransport {
  if (!accessToken) throw new Error('A verified account token is required for sync.')
  // Pin every request in this run to one token; an SDK account switch must not retarget a save.
  const client = createClient(url, publicKey, { accessToken: async () => accessToken })
  const bucket = client.storage.from('ledger-attachments')
  return {
    async upload(path, file) {
      const { error } = await bucket.upload(path, file, { upsert: false, contentType: file.type })
      if (!error) return
      // A previous attempt may have uploaded bytes before its response was lost.
      if (error.statusCode !== '409'
        && error.message !== 'The resource already exists') {
        throw new Error(`Attachment upload failed. ${error.message}`)
      }
      const { data, error: downloadError } = await bucket.download(path)
      if (downloadError) throw new Error(`Could not verify an existing attachment. ${downloadError.message}`)
      if (!data || data.size !== file.size || await blobSha256(data) !== await blobSha256(file)) {
        throw new Error('An existing attachment version has different bytes. Pending changes were retained.')
      }
    },
    async download(path) {
      const { data, error } = await bucket.download(path)
      if (error) throw new Error(`Attachment download failed. ${error.message}`)
      if (!data) throw new Error('Attachment download returned no file.')
      return data
    },
    async apply(operationId, changes) {
      const { data, error } = await client.rpc('apply_ledger_batch', { operation_id: operationId, changes })
      if (error) throw new Error(`Cloud save failed. ${error.message}`)
      return data
    },
    async snapshot() {
      const { data, error } = await client.rpc('get_ledger_snapshot')
      if (error) throw new Error(`Cloud download failed. ${error.message}`)
      return data
    },
    async initialize(operationId, expected, desired) {
      const { data, error } = await client.rpc('initialize_ledger', { operation_id: operationId, expected, desired })
      if (error) throw new Error(`First-sync setup failed. ${error.message}`)
      return data
    },
    async cancelSetup(operationId) {
      const { data, error } = await client.rpc('cancel_ledger_initialization', { operation_id: operationId })
      if (error) throw new Error(`Could not safely cancel setup. ${error.message}`)
      return data
    },
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function validateReceipt(value: unknown, operationId: string, changes: RemoteChange[]): BatchReceipt {
  if (!isObject(value) || value.operation_id !== operationId || !Array.isArray(value.records)
    || value.records.length !== changes.length) throw new Error('Cloud save returned an invalid acknowledgment.')
  const expected = new Map(changes.map((change) => [JSON.stringify([change.collection, change.record_id]), change.deleted]))
  const records: BatchReceipt['records'] = []
  for (const record of value.records) {
    if (!isObject(record) || typeof record.collection !== 'string' || typeof record.record_id !== 'string'
      || typeof record.revision !== 'number' || !Number.isSafeInteger(record.revision) || record.revision < 1
      || typeof record.updated_at !== 'string' || !Number.isFinite(Date.parse(record.updated_at))
      || typeof record.deleted !== 'boolean') throw new Error('Cloud save returned invalid record acknowledgment data.')
    const key = JSON.stringify([record.collection, record.record_id])
    if (!expected.has(key) || expected.get(key) !== record.deleted) throw new Error('Cloud acknowledgment does not match the pending save.')
    expected.delete(key)
    records.push({
      collection: record.collection, record_id: record.record_id, revision: record.revision,
      updated_at: record.updated_at, deleted: record.deleted,
    })
  }
  if (expected.size) throw new Error('Cloud acknowledgment is incomplete.')
  return { operation_id: operationId, records }
}

export interface UploadQueue {
  list(): Promise<PendingLedgerWrite[]>
  acknowledge(operation: PendingLedgerWrite): Promise<void>
}

export interface SyncLocalStore {
  checkpoint(): Promise<string>
  replace(
    records: { collection: RemoteChange['collection']; record: Record<string, unknown> }[],
    checkpoint: string,
    cloudKeys?: string[],
  ): Promise<void>
}

export async function synchronizeAccount(
  ownerId: string, queue: UploadQueue, local: SyncLocalStore,
  transport: SyncTransport, checkAccount: () => void,
): Promise<{ uploaded: number }> {
  const uploaded = await uploadPendingWrites(ownerId, queue, transport, checkAccount)
  checkAccount()
  const checkpoint = await local.checkpoint()
  const snapshot = validateCloudSnapshot(await transport.snapshot(), ownerId)
  const records = await downloadCloudSnapshot(ownerId, transport, checkAccount, snapshot)
  checkAccount()
  const cloudKeys = snapshot.records.map(({ collection, record_id }) => JSON.stringify([collection, record_id]))
  await local.replace(records, checkpoint, cloudKeys)
  return { uploaded }
}

export interface CloudSnapshot {
  owner_id: string
  records: (RemoteChange & { revision: number; updated_at: string })[]
}

export function validateCloudSnapshot(value: unknown, ownerId: string): CloudSnapshot {
  if (!isObject(value) || value.owner_id !== ownerId || !Array.isArray(value.records)) {
    throw new Error('Cloud snapshot does not belong to the current account.')
  }
  const records: CloudSnapshot['records'] = []
  const keys = new Set<string>()
  const collections = ['transactions', 'loans', 'loanDocuments', 'creditCards', 'cardPayments',
    'equityContributions', 'equityPortfolio', 'homeLoans', 'chits', 'insurancePolicies'] as const
  for (const record of value.records) {
    if (!isObject(record) || typeof record.collection !== 'string'
      || typeof record.record_id !== 'string' || !record.record_id || record.record_id.length > 200
      || typeof record.deleted !== 'boolean'
      || typeof record.revision !== 'number' || !Number.isSafeInteger(record.revision) || record.revision < 1
      || typeof record.updated_at !== 'string' || !Number.isFinite(Date.parse(record.updated_at))
      || (record.deleted ? record.data !== null : !isObject(record.data) || record.data.id !== record.record_id)) {
      throw new Error('Cloud snapshot contains an invalid record.')
    }
    const collection = collections.find((name) => name === record.collection)
    if (!collection) throw new Error('Cloud snapshot contains an unknown collection.')
    const key = JSON.stringify([collection, record.record_id])
    if (keys.has(key)) throw new Error('Cloud snapshot contains duplicate record keys.')
    keys.add(key)
    const data = isObject(record.data) ? record.data : null
    records.push({
      collection, record_id: record.record_id, data,
      deleted: record.deleted, revision: record.revision, updated_at: record.updated_at,
    })
  }
  return { owner_id: ownerId, records }
}

export function attachmentMetadata(value: Record<string, unknown>, ownerId: string): AttachmentMetadata {
  const { id, loanId, name, createdAt, objectPath, mimeType, size, sha256 } = value
  if (typeof id !== 'string' || typeof loanId !== 'string' || typeof name !== 'string' || !name || name.length > 255
    || typeof createdAt !== 'string' || !Number.isFinite(Date.parse(createdAt))
    || typeof objectPath !== 'string' || typeof mimeType !== 'string'
    || typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1 || size > 10485760
    || typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) {
    throw new Error('Cloud snapshot contains invalid attachment metadata.')
  }
  const parts = objectPath.split('/')
  if (parts.length !== 4 || parts[0] !== ownerId || parts[1] !== loanId || parts[2] !== id) {
    throw new Error('Cloud attachment path does not match its owner, loan and document.')
  }
  for (const part of parts) userDatabaseName(part)
  return { id, loanId, name, createdAt, objectPath, mimeType, size, sha256 }
}

export async function downloadCloudSnapshot(
  ownerId: string, transport: SyncTransport, checkAccount: () => void, reviewedSnapshot?: CloudSnapshot,
): Promise<{ collection: RemoteChange['collection']; record: Record<string, unknown> }[]> {
  checkAccount()
  const snapshot = validateCloudSnapshot(reviewedSnapshot ?? await transport.snapshot(), ownerId)
  checkAccount()
  const records: { collection: RemoteChange['collection']; record: Record<string, unknown> }[] = []
  for (const entry of snapshot.records) {
    if (entry.deleted) continue
    if (!entry.data) throw new Error('Cloud snapshot is missing live record data.')
    if (entry.collection !== 'loanDocuments') {
      records.push({ collection: entry.collection, record: entry.data })
      continue
    }
    const metadata = attachmentMetadata(entry.data, ownerId)
    checkAccount()
    const bytes = await transport.download(metadata.objectPath)
    checkAccount()
    if (bytes.size !== metadata.size || await blobSha256(bytes) !== metadata.sha256) {
      throw new Error('Downloaded attachment failed its size or checksum check. Local data was not changed.')
    }
    const file = new Blob([bytes], { type: metadata.mimeType })
    validateDocument(file)
    records.push({ collection: 'loanDocuments', record: {
      id: metadata.id, loanId: metadata.loanId, name: metadata.name, createdAt: metadata.createdAt, file,
    } })
  }
  checkAccount()
  return records
}

export async function uploadPendingWrites(
  ownerId: string,
  queue: UploadQueue,
  transport: SyncTransport,
  checkAccount: () => void,
): Promise<number> {
  userDatabaseName(ownerId)
  checkAccount()
  const pending = await queue.list()
  let acknowledged = 0
  for (const operation of pending) {
    checkAccount()
    const changes: RemoteChange[] = [...operation.changes]
    for (const attachment of operation.attachments ?? []) {
      checkAccount()
      if (!attachment.document) {
        changes.push({ collection: 'loanDocuments', record_id: attachment.recordId, data: null, deleted: true })
        continue
      }
      const document = attachment.document
      validateDocument(document.file)
      if (document.id !== attachment.recordId || document.loanId !== attachment.loanId) {
        throw new Error('Pending attachment identifiers do not match. No acknowledgment was recorded.')
      }
      for (const id of [document.id, document.loanId, operation.operationId]) userDatabaseName(id)
      const metadata: AttachmentMetadata = {
        id: document.id, loanId: document.loanId, name: document.name, createdAt: document.createdAt,
        objectPath: `${ownerId}/${document.loanId}/${document.id}/${operation.operationId}`,
        mimeType: document.file.type, size: document.file.size, sha256: await blobSha256(document.file),
      }
      checkAccount()
      await transport.upload(metadata.objectPath, document.file)
      checkAccount()
      changes.push({ collection: 'loanDocuments', record_id: document.id, data: { ...metadata }, deleted: false })
    }
    checkAccount()
    const receipt = await transport.apply(operation.operationId, changes)
    validateReceipt(receipt, operation.operationId, changes)
    checkAccount()
    await queue.acknowledge(operation)
    acknowledged += 1
  }
  return acknowledged
}
