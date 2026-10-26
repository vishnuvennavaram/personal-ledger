import { createClient } from '@supabase/supabase-js'
import type { SupabaseClient } from '@supabase/supabase-js'

export interface Account {
  id: string
  email: string
}

export interface LedgerAuth {
  syncToken(ownerId: string): Promise<string>
  isAdmin(): Promise<boolean>
  listInvites(): Promise<LedgerInvite[]>
  setInvite(email: string, active: boolean): Promise<void>
  account(): Promise<Account | null>
  isAllowed(): Promise<boolean>
  signIn(): Promise<void>
  signOut(): Promise<void>
  subscribe(onChange: (userId: string | null) => void): () => void
}

export interface LedgerInvite {
  email: string
  active: boolean
}

export function createLedgerAuth(client: SupabaseClient): LedgerAuth {
  return {
    async syncToken(ownerId) {
      const { data, error } = await client.auth.getSession()
      if (error) throw error
      const session = data.session
      if (!session || session.user.id !== ownerId) throw new Error('The sync session no longer belongs to this account.')
      const verified = await client.auth.getUser(session.access_token)
      if (verified.error) throw verified.error
      if (verified.data.user?.id !== ownerId) throw new Error('Could not verify the sync account.')
      return session.access_token
    },
    async isAdmin() {
      const { data, error } = await client.rpc('is_ledger_admin')
      if (error) throw new Error(`Could not check administrator access. ${error.message}`)
      if (typeof data !== 'boolean') throw new Error('The administrator check returned an invalid response.')
      return data
    },
    async listInvites() {
      const { data, error } = await client.rpc('list_ledger_invites')
      if (error) throw new Error(`Could not load invitations. ${error.message}`)
      if (!Array.isArray(data) || !data.every((entry: unknown): entry is LedgerInvite =>
        typeof entry === 'object' && entry !== null && 'email' in entry && 'active' in entry
        && typeof entry.email === 'string' && typeof entry.active === 'boolean')) {
        throw new Error('The invitation list returned an invalid response.')
      }
      return data
    },
    async setInvite(email, active) {
      const { error } = await client.rpc('set_ledger_invite', {
        invite_email: email.trim().toLowerCase(), invite_active: active,
      })
      if (error) throw new Error(`Could not update access. ${error.message}`)
    },
    async account() {
      const { data: sessionData, error: sessionError } = await client.auth.getSession()
      if (sessionError) throw sessionError
      if (!sessionData.session) return null
      const { data, error } = await client.auth.getUser()
      if (error) throw error
      if (!data.user?.email) throw new Error('The signed-in account does not have an email address.')
      return { id: data.user.id, email: data.user.email }
    },
    async isAllowed() {
      const { data, error } = await client.rpc('is_ledger_member')
      if (error) throw new Error(`Could not verify your invitation. ${error.message}`)
      if (typeof data !== 'boolean') throw new Error('The invitation check returned an invalid response.')
      return data
    },
    async signIn() {
      const { error } = await client.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: `${window.location.origin}/`,
          queryParams: { prompt: 'select_account' },
        },
      })
      if (error) throw error
    },
    async signOut() {
      const { error } = await client.auth.signOut({ scope: 'local' })
      if (error) throw error
    },
    subscribe(onChange) {
      const { data } = client.auth.onAuthStateChange((_event, session) => {
        onChange(session?.user.id ?? null)
      })
      return () => data.subscription.unsubscribe()
    },
  }
}

export function configuredAuth(): LedgerAuth {
  const url = import.meta.env.VITE_SUPABASE_URL
  const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
  if (!url || !key) throw new Error('Login is not configured. Set the Supabase URL and public publishable key, then rebuild the app.')
  const parsed = new URL(url)
  if (parsed.protocol !== 'https:' || !parsed.hostname.endsWith('.supabase.co')) {
    throw new Error('Configure a valid HTTPS Supabase project URL.')
  }
  if (!key.startsWith('sb_publishable_')) {
    throw new Error('Use a public Supabase publishable key, never a secret or service-role key.')
  }
  return createLedgerAuth(createClient(url, key))
}
