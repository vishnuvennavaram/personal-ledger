import { useEffect, useState } from 'react'
import type { LedgerAuth, LedgerInvite } from '../lib/auth'
import { errorMessage } from '../lib/errors'

export function InviteAdmin({ auth, email }: { auth: LedgerAuth; email: string }) {
  const [admin, setAdmin] = useState<boolean | null>(null)
  const [open, setOpen] = useState(false)
  const [invites, setInvites] = useState<LedgerInvite[]>([])
  const [address, setAddress] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    let disposed = false
    void auth.isAdmin().then((allowed) => {
      if (!disposed) {
        setAdmin(allowed)
        setError('')
      }
    }).catch((reason: unknown) => {
      if (!disposed) setError(errorMessage(reason))
    })
    return () => { disposed = true }
  }, [auth, retry])

  async function load() {
    setBusy(true)
    setError('')
    try {
      setInvites(await auth.listInvites())
      setOpen(true)
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  async function update(target: string, active: boolean) {
    if (!active && !window.confirm(`Revoke access for ${target}? Saved browser records will not be deleted. Access locks on their next membership check, not immediately.`)) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await auth.setInvite(target, active)
      setMessage(`${active ? 'Approved' : 'Revoked'} access for ${target.trim().toLowerCase()}.`)
      if (active) setAddress('')
      setInvites(await auth.listInvites())
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  return <section className="invite-admin" aria-label="Access administration">
    {error && <><p className="error" role="alert">{error}</p>
      <button disabled={busy} onClick={() => {
        if (admin) void load()
        else { setError(''); setRetry((value) => value + 1) }
      }}>Retry administrator check</button></>}
    {admin === null && !error && <p role="status">Checking administrator access...</p>}
    {admin === false && !error && <p>Administrator access required.</p>}
    {admin && <>
      <button className="secondary" disabled={busy} onClick={() => open ? setOpen(false) : void load()}>
        {open ? 'Close member access' : 'Manage member access'}
      </button>
      {open && <>
        <h2>Member access</h2>
        <p>Approve Google emails here. If Google is in Testing mode, also add them to Google Cloud test users manually. No invitation email is sent.</p>
        <form onSubmit={(event) => { event.preventDefault(); void update(address, true) }}>
          <label htmlFor="invite-email">Google email to approve</label>
          <input id="invite-email" type="email" required maxLength={254} value={address} disabled={busy}
            onChange={(event) => setAddress(event.target.value)} />
          <button className="primary" disabled={busy}>Approve email</button>
        </form>
        <ul>{invites.map((invite) => <li key={invite.email}>
          <span>{invite.email} — {invite.active ? 'Approved' : 'Revoked'}</span>
          {invite.email.toLowerCase() !== email.toLowerCase() && <button className="secondary" disabled={busy}
            onClick={() => void update(invite.email, !invite.active)}>{invite.active ? 'Revoke' : 'Approve'} {invite.email}</button>}
        </li>)}</ul>
      </>}
      {message && <p role="status">{message}</p>}
    </>}
  </section>
}
