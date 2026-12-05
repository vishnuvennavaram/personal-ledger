import { AuthApiError, createClient } from '@supabase/supabase-js'
import type { Session, User } from '@supabase/supabase-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { configuredAuth, createLedgerAuth } from './auth'

const user: User = {
  id: '00000000-0000-4000-8000-000000000001', email: 'alice@example.com',
  aud: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z',
}
const session: Session = { user, access_token: 'test', refresh_token: 'test', expires_in: 3600, token_type: 'bearer' }

function fixture() {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response('true', {
    headers: { 'Content-Type': 'application/json' },
  }))
  const client = createClient('https://example.supabase.co', 'sb_publishable_test', {
    global: { fetch },
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  })
  vi.spyOn(client.auth, 'getSession').mockResolvedValue({ data: { session }, error: null })
  vi.spyOn(client.auth, 'getUser').mockResolvedValue({ data: { user }, error: null })
  return { client, fetch, auth: createLedgerAuth(client) }
}

afterEach(() => vi.unstubAllEnvs())

describe('Supabase auth adapter', () => {
  it('pins sync to an online-verified token owner and rejects stale sessions or mismatched users', async () => {
    const { auth, client } = fixture()
    expect(await auth.syncToken(user.id)).toBe(session.access_token)
    expect(client.auth.getUser).toHaveBeenCalledWith(session.access_token)
    await expect(auth.syncToken('other-account')).rejects.toThrow('no longer belongs')
    vi.mocked(client.auth.getUser).mockResolvedValueOnce({ data: { user: { ...user, id: 'other' } }, error: null })
    await expect(auth.syncToken(user.id)).rejects.toThrow('verify the sync account')
    vi.mocked(client.auth.getSession).mockResolvedValueOnce({ data: { session: null }, error: null })
    await expect(auth.syncToken(user.id)).rejects.toThrow('no longer belongs')
  })
  it('validates admin RPC responses and sends normalized email changes', async () => {
    const { auth, fetch } = fixture()
    expect(await auth.isAdmin()).toBe(true)
    fetch.mockResolvedValueOnce(new Response('[{"email":"friend@example.com","active":true}]'))
    expect(await auth.listInvites()).toEqual([{ email: 'friend@example.com', active: true }])
    fetch.mockResolvedValueOnce(new Response('[{"email":"friend@example.com","active":"true"}]'))
    await expect(auth.listInvites()).rejects.toThrow('invalid response')
    fetch.mockResolvedValueOnce(new Response('"true"'))
    await expect(auth.isAdmin()).rejects.toThrow('invalid response')
    fetch.mockResolvedValueOnce(new Response(null, { status: 204 }))
    await auth.setInvite('  FRIEND@Example.com  ', true)
    expect(fetch.mock.calls.at(-1)?.[1]?.body).toBe(JSON.stringify({
      invite_email: 'friend@example.com', invite_active: true,
    }))
    for (const call of [() => auth.isAdmin(), () => auth.listInvites(), () => auth.setInvite('friend@example.com', false)]) {
      fetch.mockResolvedValueOnce(new Response('{"message":"Administrator access required","code":"42501"}', {
        status: 403, headers: { 'Content-Type': 'application/json' },
      }))
      await expect(call()).rejects.toThrow('Administrator access required')
    }
  })

  it('deletes the caller cloud records and all nested attachment objects, but not another account', async () => {
    const { auth, client, fetch } = fixture()
    const bucket = client.storage.from('ledger-attachments')
    vi.spyOn(client.storage, 'from').mockReturnValue(bucket)
    const loan = '00000000-0000-4000-8000-000000000010'
    const document = '00000000-0000-4000-8000-000000000011'
    const version = '00000000-0000-4000-8000-000000000012'
    const list = vi.spyOn(bucket, 'list')
      .mockResolvedValueOnce({ data: [{ name: loan, id: null, updated_at: null, created_at: null, last_accessed_at: null, metadata: null }], error: null })
      .mockResolvedValueOnce({ data: [{ name: document, id: null, updated_at: null, created_at: null, last_accessed_at: null, metadata: null }], error: null })
      .mockResolvedValueOnce({ data: [{
        name: version, id: 'file-id', updated_at: null, created_at: null, last_accessed_at: null,
        metadata: {
          eTag: 'etag', size: 10, mimetype: 'application/pdf', cacheControl: 'max-age=3600',
          lastModified: '2026-10-26T00:00:00Z', contentLength: 10, httpStatusCode: 200,
        },
      }], error: null })
    const remove = vi.spyOn(bucket, 'remove').mockResolvedValue({ data: [], error: null })
    fetch.mockResolvedValueOnce(new Response(null, { status: 204 }))
    await auth.deleteMyServerData(user.id)
    expect(String(fetch.mock.calls[0][0])).toContain('/rest/v1/rpc/delete_my_server_data')
    expect(list.mock.calls.map(([folder]) => folder)).toEqual([
      user.id, `${user.id}/${loan}`, `${user.id}/${loan}/${document}`,
    ])
    expect(remove).toHaveBeenCalledWith([`${user.id}/${loan}/${document}/${version}`])

    vi.mocked(client.auth.getUser).mockResolvedValueOnce({ data: { user: { ...user, id: 'other-account' } }, error: null })
    await expect(auth.deleteMyServerData(user.id)).rejects.toThrow('account changed')
    expect(remove).toHaveBeenCalledOnce()
  })

  it('keeps attachments untouched when the owner-only deletion RPC fails', async () => {
    const { auth, client, fetch } = fixture()
    const bucket = client.storage.from('ledger-attachments')
    const list = vi.spyOn(bucket, 'list')
    fetch.mockResolvedValueOnce(new Response('{"message":"Active ledger membership required","code":"42501"}', {
      status: 403, headers: { 'Content-Type': 'application/json' },
    }))
    await expect(auth.deleteMyServerData(user.id)).rejects.toThrow('Active ledger membership required')
    expect(list).not.toHaveBeenCalled()
  })

  it('reports partial attachment cleanup and permits an idempotent retry', async () => {
    const { auth, client, fetch } = fixture()
    const bucket = client.storage.from('ledger-attachments')
    vi.spyOn(client.storage, 'from').mockReturnValue(bucket)
    const list = vi.spyOn(bucket, 'list')
      .mockRejectedValueOnce(new Error('Storage API unavailable'))
      .mockResolvedValueOnce({ data: [], error: null })
    fetch.mockResolvedValueOnce(new Response(null, { status: 204 }))
    await expect(auth.deleteMyServerData(user.id)).rejects.toThrow(
      'Server ledger records were deleted, but attachment cleanup did not finish',
    )
    fetch.mockResolvedValueOnce(new Response(null, { status: 204 }))
    await expect(auth.deleteMyServerData(user.id)).resolves.toBeUndefined()
    expect(list).toHaveBeenCalledTimes(2)
  })
  it('verifies the current user online rather than trusting the stored session', async () => {
    const { auth, client } = fixture()
    expect(await auth.account()).toEqual({ id: user.id, email: user.email })
    expect(client.auth.getUser).toHaveBeenCalledOnce()
    vi.mocked(client.auth.getSession).mockResolvedValue({ data: { session: null }, error: null })
    expect(await auth.account()).toBeNull()
    expect(client.auth.getUser).toHaveBeenCalledOnce()
  })

  it('rejects an account without an email', async () => {
    const { auth, client } = fixture()
    vi.mocked(client.auth.getUser).mockResolvedValue({ data: { user: { ...user, email: undefined } }, error: null })
    await expect(auth.account()).rejects.toThrow('email address')
  })

  it('preserves SDK verification, OAuth and sign-out errors', async () => {
    const { auth, client } = fixture()
    const error = new AuthApiError('Authentication unavailable', 503, 'unavailable')
    vi.mocked(client.auth.getSession).mockResolvedValueOnce({ data: { session: null }, error })
    await expect(auth.account()).rejects.toThrow('Authentication unavailable')
    vi.mocked(client.auth.getUser).mockResolvedValueOnce({ data: { user: null }, error })
    await expect(auth.account()).rejects.toThrow('Authentication unavailable')
    vi.spyOn(client.auth, 'signInWithOAuth').mockResolvedValue({
      data: { provider: 'google', url: null }, error,
    })
    await expect(auth.signIn()).rejects.toThrow('Authentication unavailable')
    vi.spyOn(client.auth, 'signOut').mockResolvedValue({ error })
    await expect(auth.signOut()).rejects.toThrow('Authentication unavailable')
  })

  it('uses a caller-only RPC, preserving errors and rejecting malformed approvals', async () => {
    const { auth, fetch } = fixture()
    fetch.mockResolvedValueOnce(new Response('{"message":"Function not found","code":"PGRST202"}', {
      status: 404, headers: { 'Content-Type': 'application/json' },
    }))
    expect(await auth.isAllowed()).toBe(true)
    expect(String(fetch.mock.calls[1][0])).toContain('/rest/v1/rpc/is_ledger_member')
    fetch.mockResolvedValueOnce(new Response('{"message":"Function not found","code":"PGRST202"}', {
      status: 404, headers: { 'Content-Type': 'application/json' },
    }))
    fetch.mockResolvedValueOnce(new Response('false', { headers: { 'Content-Type': 'application/json' } }))
    expect(await auth.isAllowed()).toBe(false)
    fetch.mockResolvedValueOnce(new Response('{"message":"Function not found","code":"PGRST202"}', {
      status: 404, headers: { 'Content-Type': 'application/json' },
    }))
    fetch.mockResolvedValueOnce(new Response('"true"', { headers: { 'Content-Type': 'application/json' } }))
    await expect(auth.isAllowed()).rejects.toThrow('invalid response')
    fetch.mockResolvedValueOnce(new Response('{"message":"Function missing","code":"PGRST202"}', {
      status: 404, headers: { 'Content-Type': 'application/json' },
    }))
    await expect(auth.isAllowed()).rejects.toThrow('Function missing')
  })

  it('starts Google OAuth at this origin and unsubscribes auth listeners', async () => {
    const { auth, client } = fixture()
    const start = vi.spyOn(client.auth, 'signInWithOAuth').mockResolvedValue({
      data: { provider: 'google', url: 'https://example.com' }, error: null,
    })
    await auth.signIn()
    expect(start).toHaveBeenCalledWith({
      provider: 'google',
      options: { redirectTo: `${window.location.origin}/`, queryParams: { prompt: 'select_account' } },
    })
    const unsubscribe = vi.fn()
    vi.spyOn(client.auth, 'onAuthStateChange').mockReturnValue({
      data: { subscription: { id: 'test', callback: () => {}, unsubscribe } },
    })
    auth.subscribe(vi.fn())()
    expect(unsubscribe).toHaveBeenCalledOnce()
    const signOut = vi.spyOn(client.auth, 'signOut').mockResolvedValue({ error: null })
    await auth.signOut()
    expect(signOut).toHaveBeenCalledWith({ scope: 'local' })
  })

  it('fails closed on missing config, unsafe URLs, or non-public keys', () => {
    vi.stubEnv('VITE_SUPABASE_URL', '')
    vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', '')
    expect(configuredAuth).toThrow('Login is not configured')
    vi.stubEnv('VITE_SUPABASE_URL', 'http://example.supabase.co')
    vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_test')
    expect(configuredAuth).toThrow('HTTPS')
    vi.stubEnv('VITE_SUPABASE_URL', 'https://example.supabase.co')
    vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_secret_not_allowed')
    expect(configuredAuth).toThrow('public Supabase publishable key')
  })
})
