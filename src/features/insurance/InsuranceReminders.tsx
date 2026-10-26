import { useEffect, useState } from 'react'
import { insuranceRepository } from '../../lib/db'
import { errorMessage } from '../../lib/errors'
import { insuranceReminders } from '../../lib/insurance'
import type { InsuranceReminder } from '../../lib/insurance'
import { formatDate } from '../../lib/ledger'
import { formatCompactRupees } from '../../lib/money'
import { InfoDisclosure } from '../../components/InfoDisclosure'
import './insurance.css'

export function InsuranceReminders({ revision }: { revision: unknown }) {
  const [rows, setRows] = useState<InsuranceReminder[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let active = true
    let checking = false
    async function check() {
      if (checking) return
      checking = true
      try {
        const policies = await insuranceRepository.list()
        if (!active) return
        const reminders = insuranceReminders(policies)
        setRows(reminders)
        setLoadError('')
      } catch (reason) {
        if (active) {
          setRows([])
          setLoadError(`Could not check insurance reminders. ${errorMessage(reason)}`)
        }
      } finally {
        checking = false
        if (active) setLoading(false)
      }
    }
    void check()
    const visible = () => { if (document.visibilityState === 'visible') void check() }
    const timer = window.setInterval(() => void check(), 60000)
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', visible)
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [revision, retry])

  return <section className="card insurance-reminders" aria-labelledby="insurance-reminders-title">
    <div className="section-heading"><div className="insurance-title-info"><h2 id="insurance-reminders-title">Reminders</h2>
      <InfoDisclosure className="compact-info"><summary>About Reminders</summary>
        <div className="info-content">
          <p>Insurance renewals appear 60 days before their yearly due date and remain while unpaid or overdue.
            Record a premium in Insurance to clear that renewal. No older payment history is required when adding a policy.</p>
        </div>
      </InfoDisclosure>
    </div>
    </div>
    {loading ? <p>Checking reminders...</p> : loadError ? <p className="error" role="alert">{loadError}{' '}
      <button className="text-button" onClick={() => setRetry((value) => value + 1)}>Retry reminders</button>
    </p> : rows.length === 0 ? <p>No insurance renewals need attention.</p> : <ul className="insurance-reminder-list">
      {rows.map((row) => <li key={`${row.policy.id}:${row.date}`}>
        <strong>{row.policy.name}</strong> - {formatDate(row.date)} - <strong>{formatCompactRupees(row.amount_paise)}</strong>
      </li>)}
    </ul>}
  </section>
}
