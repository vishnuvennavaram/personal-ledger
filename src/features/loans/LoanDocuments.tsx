import { useEffect, useRef, useState } from 'react'
import { loanDocumentRepository } from '../../lib/db'
import { documentTypes } from '../../lib/loanDocuments'
import type { LoanDocument } from '../../lib/loanDocuments'
import { errorMessage } from '../../lib/errors'
import { LoanDialog } from './LoanForms'
import { ReloadButton } from '../../components/ReloadButton'

function DocumentLink({ document }: { document: LoanDocument }) {
  const viewRef = useRef<HTMLAnchorElement>(null)
  const downloadRef = useRef<HTMLAnchorElement>(null)
  useEffect(() => {
    const objectUrl = URL.createObjectURL(document.file)
    if (viewRef.current) viewRef.current.href = objectUrl
    if (downloadRef.current) downloadRef.current.href = objectUrl
    return () => URL.revokeObjectURL(objectUrl)
  }, [document])
  return <>
      <a ref={viewRef} className="text-button" target="_blank" rel="noopener noreferrer" aria-label={`View ${document.name}`}>View</a>
      <a ref={downloadRef} className="text-button" download={document.name} aria-label={`Download ${document.name}`}>Download</a>
  </>
}

export function LoanDocuments({ loanId }: { loanId: string }) {
  const [documents, setDocuments] = useState<LoanDocument[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [removing, setRemoving] = useState<LoanDocument | null>(null)
  async function load() {
    try {
      setDocuments(await loanDocumentRepository.list(loanId))
      setError('')
    } catch (reason) {
      setError(`Could not load documents. ${errorMessage(reason)}`)
    } finally {
      setLoading(false)
    }
  }
  useEffect(() => {
    let active = true
    void loanDocumentRepository.list(loanId).then(
      (records) => { if (active) setDocuments(records) },
      (reason: unknown) => { if (active) setError(`Could not load documents. ${errorMessage(reason)}`) },
    ).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [loanId])

  async function attach(file: File) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const saved = await loanDocumentRepository.add(loanId, file)
      setDocuments((current) => [...current, saved])
      setNotice('Document saved to this browser.')
    } catch (reason) {
      setError(`Document not saved. ${errorMessage(reason)}`)
    } finally {
      setBusy(false)
    }
  }
  async function remove() {
    if (!removing || busy) return
    setBusy(true)
    setError('')
    try {
      await loanDocumentRepository.remove(removing)
      setDocuments((current) => current.filter((item) => item.id !== removing.id))
      setRemoving(null)
      setNotice('Document removed.')
    } catch (reason) {
      setError(`Document not removed. ${errorMessage(reason)}`)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="card loan-documents" aria-labelledby="loan-documents-title">
      <div className="section-heading">
        <h2 id="loan-documents-title">Documents</h2>
        <ReloadButton label="Reload documents" disabled={busy || loading} onClick={() => { setLoading(true); void load() }} />
      </div>
      <p className="loan-muted">PDFs and images, up to 10 MB each. Saved only in this browser; no cloud backup.
        View opens a new tab; preview support depends on your browser.</p>
      <label className="document-upload">Attach document
        <input type="file" accept={documentTypes.join(',')} disabled={busy || loading}
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) void attach(file)
          }} />
      </label>
      {loading && <p role="status">Loading documents...</p>}
      {busy && <p role="status">Saving document changes...</p>}
      {error && !removing && <p role="alert" className="error">{error}</p>}
      {notice && <p role="status" className="notice">{notice}</p>}
      {!loading && !error && !documents.length && <p className="loan-muted">No documents attached.</p>}
      <ul className="loan-entry-list">{documents.map((document) => (
        <li key={document.id}>
          <div><strong>{document.name}</strong><p>{Math.ceil(document.file.size / 1024)} KB · Added {document.createdAt.slice(0, 10)}</p></div>
          <div className="loan-actions">
            <DocumentLink document={document} />
            <button className="text-button danger" disabled={busy} aria-label={`Remove document ${document.name}`}
              onClick={() => { setError(''); setNotice(''); setRemoving(document) }}>Remove</button>
          </div>
        </li>
      ))}</ul>
      {removing && <LoanDialog title="Remove document?" busy={busy} onCancel={() => setRemoving(null)}>
        <p>Permanently remove "{removing.name}"? There is no undo.</p>
        {error && <p role="alert" className="error">{error}</p>}
        <button className="delete-button" disabled={busy} onClick={() => void remove()}>Confirm remove</button>
      </LoanDialog>}
    </section>
  )
}
