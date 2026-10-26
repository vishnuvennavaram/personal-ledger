import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { LedgerAuth } from '../lib/auth'
import { InviteAdmin } from './InviteAdmin'

function fixture() {
  const auth: LedgerAuth = {
    syncToken: vi.fn(async () => 'test-token'),
    deleteMyServerData: vi.fn(async () => {}),
    account: vi.fn(async () => null),
    isAllowed: vi.fn(async () => true),
    isAdmin: vi.fn(async () => true),
    listInvites: vi.fn(async () => []),
    setInvite: vi.fn(async () => {}),
    signIn: vi.fn(async () => {}),
    signOut: vi.fn(async () => {}),
    subscribe: vi.fn(() => () => {}),
  }
  return auth
}

describe('member access administration', () => {
  it('does not expose admin controls or request emails for ordinary members', async () => {
    const auth = fixture()
    vi.mocked(auth.isAdmin).mockResolvedValue(false)
    render(<InviteAdmin auth={auth} />)
    expect(await screen.findByText('Administrator access required.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Approve member access' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Revoke member access' })).not.toBeInTheDocument()
    expect(auth.listInvites).not.toHaveBeenCalled()
  })

  it('shows an email field and warning only after choosing approve, then reports success', async () => {
    const auth = fixture()
    const user = userEvent.setup()
    render(<InviteAdmin auth={auth} />)
    await user.click(await screen.findByRole('button', { name: 'Approve member access' }))
    expect(screen.getByText(/Approval grants this Google account access/)).toBeInTheDocument()
    await user.type(screen.getByLabelText('Google email'), ' New@Example.com ')
    await user.click(screen.getByRole('button', { name: 'Approve email' }))
    expect(auth.setInvite).toHaveBeenCalledWith('new@example.com', true)
    expect(await screen.findByRole('status')).toHaveTextContent('Approved access for new@example.com')
    expect(screen.queryByText('friend@example.com')).not.toBeInTheDocument()
    expect(auth.listInvites).not.toHaveBeenCalled()
  })

  it('shows revocation warning before submission and confirms success for only the entered email', async () => {
    const auth = fixture()
    const user = userEvent.setup()
    render(<InviteAdmin auth={auth} />)
    await user.click(await screen.findByRole('button', { name: 'Revoke member access' }))
    expect(screen.getByText(/Revocation blocks access at the next membership check/)).toBeInTheDocument()
    await user.type(screen.getByLabelText('Google email'), 'friend@example.com')
    await user.click(screen.getByRole('button', { name: 'Revoke email' }))
    expect(auth.setInvite).toHaveBeenCalledWith('friend@example.com', false)
    expect(await screen.findByRole('status')).toHaveTextContent('Revoked access for friend@example.com')
  })

  it('reports administrator-check and email-action failures without claiming success', async () => {
    const auth = fixture()
    vi.mocked(auth.isAdmin).mockRejectedValueOnce(new Error('Admin migration missing'))
    render(<InviteAdmin auth={auth} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Admin migration missing')
    await userEvent.click(screen.getByRole('button', { name: 'Retry administrator check' }))
    vi.mocked(auth.setInvite).mockRejectedValueOnce(new Error('Server denied approval'))
    await userEvent.click(await screen.findByRole('button', { name: 'Approve member access' }))
    await userEvent.type(screen.getByLabelText('Google email'), 'new@example.com')
    await userEvent.click(screen.getByRole('button', { name: 'Approve email' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not approve new@example.com. Server denied approval')
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Google email')).toHaveValue('new@example.com')
  })
})
