import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { LedgerAuth } from '../lib/auth'
import { errorMessage } from '../lib/errors'

type AccessAction = 'approve' | 'revoke'

export function InviteAdmin({ auth, adminAccess }: {
  auth: LedgerAuth
  adminAccess?: boolean
}) {
  const [verifiedAdmin, setVerifiedAdmin] = useState<boolean | null>(null)
  const admin = adminAccess ?? verifiedAdmin
  const [action, setAction] = useState<AccessAction | null>(null)
  const [address, setAddress] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [adminCheckFailed, setAdminCheckFailed] = useState(false)
  const [message, setMessage] = useState('')
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    if (adminAccess !== undefined) return
    let disposed = false
    void auth.isAdmin().then((allowed) => {
      if (!disposed) {
        setVerifiedAdmin(allowed)
        setError('')
        setAdminCheckFailed(false)
      }
    }).catch((reason: unknown) => {
      if (!disposed) {
        setError(errorMessage(reason))
        setAdminCheckFailed(true)
      }
    })
    return () => { disposed = true }
  }, [auth, adminAccess, retry])

  function chooseAction(next: AccessAction) {
    setAction(next)
    setAddress('')
    setError('')
    setAdminCheckFailed(false)
    setMessage('')
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!action || !address.trim() || busy) return
    const target = address.trim().toLowerCase()
    setBusy(true)
    setError('')
    setAdminCheckFailed(false)
    setMessage('')
    try {
      await auth.setInvite(target, action === 'approve')
      setMessage(`${action === 'approve' ? 'Approved' : 'Revoked'} access for ${target}.`)
      setAddress('')
      window.dispatchEvent(new Event('ledger-invites-changed'))
    } catch (reason) {
      setError(`Could not ${action === 'approve' ? 'approve' : 'revoke'} ${target}. ${errorMessage(reason)}`)
    } finally {
      setBusy(false)
    }
  }

  return <section className="invite-admin" aria-label="Access administration">
    {error && <p className="error" role="alert">{error}
      {adminAccess === undefined && adminCheckFailed && <>{' '}<button className="text-button" onClick={() => {
        setError('')
        setAdminCheckFailed(false)
        setRetry((value) => value + 1)
      }}>Retry administrator check</button></>}
    </p>}
    {admin === null && !error && <p role="status">Checking administrator access...</p>}
    {admin === false && !error && <p>Administrator access required.</p>}
    {admin && <>
      <div className="invite-admin-actions">
        <button className={action === 'approve' ? 'primary' : 'secondary'} disabled={busy}
          aria-pressed={action === 'approve'} onClick={() => chooseAction('approve')}>Approve member access</button>
        <button className={action === 'revoke' ? 'primary' : 'secondary'} disabled={busy}
          aria-pressed={action === 'revoke'} onClick={() => chooseAction('revoke')}>Revoke member access</button>
      </div>
      {action && <>
        <p className="storage-note" role="note">{action === 'approve'
          ? 'Approval grants this Google account access to the ledger after it signs in. Enter the exact Google email address.'
          : 'Revocation blocks access at the next membership check. It does not delete the person’s saved browser data or immediately end an active session.'}</p>
        <form onSubmit={(event) => void submit(event)}>
          <label htmlFor="member-google-email">Google email</label>
          <input id="member-google-email" type="email" required maxLength={254} value={address} disabled={busy}
            onChange={(event) => setAddress(event.target.value)} />
          <button className={action === 'approve' ? 'primary' : 'delete-button'} disabled={busy}>
            {busy ? 'Saving...' : action === 'approve' ? 'Approve email' : 'Revoke email'}
          </button>
        </form>
      </>}
      {message && <p role="status">{message}</p>}
    </>}
  </section>
}
