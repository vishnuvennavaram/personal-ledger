import { createClient } from '@supabase/supabase-js'
import type { SupabaseClient } from '@supabase/supabase-js'

export interface Account {
  id: string
  email: string
}

export interface LedgerAuth {
  syncToken(ownerId: string): Promise<string>
  deleteMyServerData(ownerId: string): Promise<void>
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
  status?: 'pending' | 'approved' | 'revoked'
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
    async deleteMyServerData(ownerId) {
      const { data, error } = await client.auth.getUser()
      if (error) throw error
      if (data.user?.id !== ownerId) throw new Error('The signed-in account changed. Server data was not deleted.')
      const { error: deletionError } = await client.rpc('delete_my_server_data')
      if (deletionError) throw new Error(`Server data deletion failed. ${deletionError.message}`)

      try {
        const bucket = client.storage.from('ledger-attachments')
        const uuidPattern = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
        const uuid = new RegExp(`^${uuidPattern}$`)
        const objectPath = new RegExp(`^${ownerId}/${uuidPattern}/${uuidPattern}/${uuidPattern}$`)
        if (!uuid.test(ownerId)) throw new Error('Invalid signed-in account ID.')
        const paths: string[] = []
        async function collect(folder: string, depth: number): Promise<void> {
          let offset = 0
          while (true) {
            const { data: entries, error: listError } = await bucket.list(folder, { limit: 1000, offset })
            if (listError) throw listError
            for (const entry of entries) {
              if (entry.id === null) {
                if (depth >= 3 || !uuid.test(entry.name)) throw new Error('Unexpected attachment folder path.')
                await collect(`${folder}/${entry.name}`, depth + 1)
              } else {
                const path = `${folder}/${entry.name}`
                if (depth !== 3 || !uuid.test(entry.name) || !objectPath.test(path)) {
                  throw new Error('Unexpected attachment object path.')
                }
                paths.push(path)
              }
            }
            offset += entries.length
            if (entries.length < 1000) return
          }
        }
        await collect(ownerId, 1)
        for (let index = 0; index < paths.length; index += 100) {
          const { error: removeError } = await bucket.remove(paths.slice(index, index + 100))
          if (removeError) throw removeError
        }
      } catch (reason) {
        const message = reason instanceof Error ? reason.message : String(reason)
        throw new Error(`Server ledger records were deleted, but attachment cleanup did not finish. Retry this action to finish cleanup. ${message}`)
      }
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
      const { error: requestError } = await client.rpc('request_ledger_access')
      if (requestError && (requestError as { code?: string }).code !== 'PGRST202') {
        throw new Error(`Could not register access pending approval. ${requestError.message}`)
      }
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
