import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { LedgerAuth } from '../lib/auth'
import { InviteAdmin } from './InviteAdmin'

function fixture() {
  const auth: LedgerAuth = {
    syncToken: vi.fn(async () => 'test-token'),
    account: vi.fn(async () => null),
    isAllowed: vi.fn(async () => true),
    isAdmin: vi.fn(async () => true),
    listInvites: vi.fn(async () => [
      { email: 'admin@example.com', active: true },
      { email: 'friend@example.com', active: true },
    ]),
    setInvite: vi.fn(async () => {}),
    signIn: vi.fn(async () => {}),
    signOut: vi.fn(async () => {}),
    subscribe: vi.fn(() => () => {}),
  }
  return auth
}

describe('member access administration', () => {
  it('does not expose admin controls or request the list for ordinary members', async () => {
    const auth = fixture()
    vi.mocked(auth.isAdmin).mockResolvedValue(false)
    render(<InviteAdmin auth={auth} email="member@example.com" />)
    await screen.findByRole('region', { name: 'Access administration' })
    expect(screen.queryByRole('button', { name: 'Manage member access' })).not.toBeInTheDocument()
    expect(await screen.findByText('Administrator access required.')).toBeInTheDocument()
    expect(auth.listInvites).not.toHaveBeenCalled()
  })

  it('loads invitations only on opening and approves emails with explicit success feedback', async () => {
    const auth = fixture()
    render(<InviteAdmin auth={auth} email="admin@example.com" />)
    await userEvent.click(await screen.findByRole('button', { name: 'Manage member access' }))
    expect(await screen.findByText('friend@example.com — Approved')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Revoke admin@example.com' })).not.toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Google email to approve'), 'new@example.com')
    await userEvent.click(screen.getByRole('button', { name: 'Approve email' }))
    expect(auth.setInvite).toHaveBeenCalledWith('new@example.com', true)
    expect(await screen.findByRole('status')).toHaveTextContent('Approved access for new@example.com')
    expect(auth.listInvites).toHaveBeenCalledTimes(2)
  })

  it('confirms revocation, preserves records, and lets revoked emails be approved again', async () => {
    const auth = fixture()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    render(<InviteAdmin auth={auth} email="admin@example.com" />)
    await userEvent.click(await screen.findByRole('button', { name: 'Manage member access' }))
    await userEvent.click(screen.getByRole('button', { name: 'Revoke friend@example.com' }))
    expect(auth.setInvite).not.toHaveBeenCalled()
    vi.mocked(auth.listInvites).mockResolvedValue([{ email: 'friend@example.com', active: false }])
    await userEvent.click(screen.getByRole('button', { name: 'Revoke friend@example.com' }))
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('will not be deleted'))
    expect(auth.setInvite).toHaveBeenCalledWith('friend@example.com', false)
    await userEvent.click(await screen.findByRole('button', { name: 'Approve friend@example.com' }))
    expect(auth.setInvite).toHaveBeenLastCalledWith('friend@example.com', true)
  })

  it('surfaces check/load/write failures without claiming approval', async () => {
    const auth = fixture()
    vi.mocked(auth.isAdmin).mockRejectedValueOnce(new Error('Admin migration missing'))
    render(<InviteAdmin auth={auth} email="admin@example.com" />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Admin migration missing')
    await userEvent.click(screen.getByRole('button', { name: 'Retry administrator check' }))
    vi.mocked(auth.listInvites).mockRejectedValueOnce(new Error('List unavailable'))
    await userEvent.click(await screen.findByRole('button', { name: 'Manage member access' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('List unavailable')
    await userEvent.click(screen.getByRole('button', { name: 'Retry administrator check' }))
    vi.mocked(auth.setInvite).mockRejectedValueOnce(new Error('Administrator access required'))
    await userEvent.type(await screen.findByLabelText('Google email to approve'), 'new@example.com')
    await userEvent.click(screen.getByRole('button', { name: 'Approve email' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Administrator access required')
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(screen.getByLabelText('Google email to approve')).toHaveValue('new@example.com')
  })
})
