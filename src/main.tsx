import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { AuthGate } from './components/AuthGate'
import { configuredAuth } from './lib/auth'
import { errorMessage } from './lib/errors'
import { DATABASE_NAME } from './lib/db'
import { setLedgerDatabaseName } from './lib/storageScope'

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' })
      .catch((reason: unknown) => {
        console.error('Personal Ledger offline support could not be enabled.', reason)
      })
  })
}

const root = createRoot(document.getElementById('root')!)
export const LOCAL_MODE_OVERRIDE_KEY = 'personal-ledger.auth-mode'
export const localModeSupported = import.meta.env.VITE_AUTH_MODE === 'local'
const authModeOverride = window.localStorage.getItem(LOCAL_MODE_OVERRIDE_KEY)
const localMode = localModeSupported && authModeOverride !== 'cloud'

if (localMode) {
  setLedgerDatabaseName(DATABASE_NAME)
  root.render(<StrictMode><App localMode={{ enableLogin: () => {
    window.localStorage.setItem(LOCAL_MODE_OVERRIDE_KEY, 'cloud')
    window.location.reload()
  } }} /></StrictMode>)
} else {
  try {
    const auth = configuredAuth()
    root.render(<StrictMode><AuthGate auth={auth} allowLocalMode={localModeSupported}>{(account, controls) =>
      <App auth={auth} account={account} syncControls={controls} />
    }</AuthGate></StrictMode>)
  } catch (reason) {
    root.render(
      <main className="auth-screen"><section className="auth-card">
        <h1>Personal Ledger</h1>
        <p className="error" role="alert">{errorMessage(reason)}</p>
        <p>Your saved browser records have not been changed. Login configuration must be fixed before opening the ledger.</p>
      </section></main>,
    )
  }
}
