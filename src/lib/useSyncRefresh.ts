import { useEffect } from 'react'

export const LEDGER_SYNC_APPLIED_EVENT = 'ledger-sync-applied'

export function useSyncRefresh(refresh: () => void) {
  useEffect(() => {
    window.addEventListener(LEDGER_SYNC_APPLIED_EVENT, refresh)
    return () => window.removeEventListener(LEDGER_SYNC_APPLIED_EVENT, refresh)
  }, [refresh])
}
