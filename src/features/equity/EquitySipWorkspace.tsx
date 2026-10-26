import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { EquityContribution, EquityFund, EquityPortfolio } from '../../types/equitySip'
import { createId, equitySipRepository } from '../../lib/db'
import { errorMessage } from '../../lib/errors'
import {
  calculateCurrentPortfolioValue,
  calculateEquityProjection,
  calculateLongestSIPStreak,
  calculatePortfolioEstimate,
  contributionDefaults,
  MAX_SIP_AMOUNT_PAISE,
  recentContributionDetailCutoff,
} from '../../lib/equitySip'
import { formatDate, todayLocal } from '../../lib/ledger'
import { amountForInput, formatCompactRupees, parseAmount } from '../../lib/money'
import { AmountInput } from '../../components/AmountInput'
import { LoanDialog } from '../loans/LoanForms'
import './equity.css'

type FundDraft = { id: string; name: string; monthlyAmount: string }
type ProjectionFundDraft = { id: string; monthlyAmount: string; growthRate: string }
type Dialog = 'settings' | 'record' | 'planned' | 'skip' | 'removeContribution' | null

interface Props {
  onTransactionsChanged: () => void
}

function optionalAmount(value: string, options: { allowZero?: boolean; maxRupees?: number } = {}): number | null {
  const trimmed = value.trim()
  if (!trimmed) return null
  return parseAmount(trimmed, options)
}

export function EquitySipWorkspace({ onTransactionsChanged }: Props) {
  const [portfolio, setPortfolio] = useState<EquityPortfolio | null>(null)
  const [contributions, setContributions] = useState<EquityContribution[]>([])
  const [currentValue, setCurrentValue] = useState('')
  const [valuationDate, setValuationDate] = useState('')
  const [scheduleEndMonth, setScheduleEndMonth] = useState('')
  const [fundDrafts, setFundDrafts] = useState<FundDraft[]>([])
  const [projectionFundDrafts, setProjectionFundDrafts] = useState<ProjectionFundDraft[]>([])
  const [projectionGrowthDraft, setProjectionGrowthDraft] = useState('0')
  const [showProjectionAssumptions, setShowProjectionAssumptions] = useState(false)
  const [viewMode, setViewMode] = useState<'portfolio' | 'estimate'>('portfolio')
  const [recordAmounts, setRecordAmounts] = useState<Record<string, string>>({})
  const [contributionDate, setContributionDate] = useState(todayLocal())
  const [editing, setEditing] = useState<EquityContribution | null>(null)
  const [removing, setRemoving] = useState<EquityContribution | null>(null)
  const [fundToDelete, setFundToDelete] = useState<string | null>(null)
  const [dialog, setDialog] = useState<Dialog>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => equitySipRepository.list().then((data) => {
    setPortfolio(data.portfolio)
    setContributions(data.contributions)
    setCurrentValue(data.portfolio?.current_value_paise === null || data.portfolio?.current_value_paise === undefined
      ? '' : amountForInput(data.portfolio.current_value_paise))
    setValuationDate(data.portfolio?.valuation_date ?? '')
    setScheduleEndMonth(data.portfolio?.schedule_end_month ?? '')
    setFundDrafts(data.portfolio?.funds.map((fund) => ({
      id: fund.id, name: fund.name,
      monthlyAmount: fund.monthly_amount_paise === null ? '' : amountForInput(fund.monthly_amount_paise),
    })) ?? [])
    setProjectionGrowthDraft(String(data.portfolio?.annual_growth_percent ?? 0))
    setProjectionFundDrafts(data.portfolio?.funds.map((fund) => ({
      id: fund.id,
      monthlyAmount: fund.monthly_amount_paise === null ? '' : amountForInput(fund.monthly_amount_paise),
      growthRate: String(fund.annual_growth_percent ?? 0),
    })) ?? [])
  }, (reason: unknown) => {
    setLoadError(`Could not load SIP records. ${errorMessage(reason)} Saved records have not been cleared.`)
  }).finally(() => setLoading(false)), [])

  useEffect(() => { void load() }, [load])

  function openSettings() {
    setError('')
    setNotice('')
    setFundToDelete(null)
    setDialog('settings')
  }

  function openEstimation() {
    setError('')
    setNotice('')
    setShowProjectionAssumptions(false)
    setProjectionGrowthDraft(String(portfolio?.annual_growth_percent ?? 0))
    setProjectionFundDrafts(portfolio?.funds.map((fund) => ({
      id: fund.id,
      monthlyAmount: fund.monthly_amount_paise === null ? '' : amountForInput(fund.monthly_amount_paise),
      growthRate: String(fund.annual_growth_percent ?? 0),
    })) ?? [])
    setViewMode('estimate')
  }

  function openRecord(contribution?: EquityContribution) {
    const activeFunds = portfolio?.funds.filter((fund) => fund.monthly_amount_paise !== null) ?? []
    const fundsForRecord = contribution
      ? portfolio?.funds.filter((fund) => contribution.allocations.some((line) => line.fundId === fund.id)) ?? []
      : activeFunds
    const defaults = contribution
      ? new Map(contribution.allocations.map((line) => [line.fundId, line.amount_paise]))
      : contributionDefaults(fundsForRecord, contributions)
    setEditing(contribution ?? null)
    setRecordAmounts(Object.fromEntries(fundsForRecord.map((fund) => [
      fund.id, amountForInput(defaults.get(fund.id) ?? fund.monthly_amount_paise ?? 0),
    ])))
    setContributionDate(contribution?.date ?? todayLocal())
    setError('')
    setNotice('')
    setDialog('record')
  }

  function addFund() {
    setFundDrafts((current) => [...current, { id: createId(), name: '', monthlyAmount: '' }])
  }

  async function saveContribution(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const allocations = Object.entries(recordAmounts)
        .filter(([, amount]) => amount.trim() !== '')
        .map(([fundId, amount]) => ({ fundId, amount_paise: parseAmount(amount, { maxRupees: MAX_SIP_AMOUNT_PAISE / 100 }) }))
      const saved = await equitySipRepository.saveContribution({ allocations, date: contributionDate }, editing ?? undefined)
      onTransactionsChanged()
      setContributions((current) => [...current.filter((item) => item.id !== saved.id), saved]
        .sort((a, b) => b.date.localeCompare(a.date) || b.created_at.localeCompare(a.created_at)))
      setEditing(null)
      setDialog(null)
      setNotice('SIP contribution saved as one investment transaction.')
    } catch (reason) {
      setError(`Not saved. ${errorMessage(reason)} Your entries are still here.`)
    } finally {
      setBusy(false)
    }
  }

  async function savePortfolio(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const funds: EquityFund[] = fundDrafts.map((fund) => ({
        id: fund.id,
        name: fund.name.trim(),
        monthly_amount_paise: optionalAmount(fund.monthlyAmount, { allowZero: true, maxRupees: MAX_SIP_AMOUNT_PAISE / 100 }),
        annual_growth_percent: portfolio?.funds.find((saved) => saved.id === fund.id)?.annual_growth_percent ?? 0,
        skipped_months: portfolio?.funds.find((saved) => saved.id === fund.id)?.skipped_months ?? [],
      }))
      const saved = await equitySipRepository.savePortfolio({
        current_value_paise: optionalAmount(currentValue, { allowZero: true }),
        valuation_date: valuationDate || null,
        annual_growth_percent: portfolio?.annual_growth_percent ?? 0,
        funds,
        schedule_end_month: scheduleEndMonth || null,
      }, portfolio?.created_at === new Date(0).toISOString() ? undefined : portfolio ?? undefined)
      setPortfolio(saved)
      setFundDrafts(saved.funds.map((fund) => ({
        id: fund.id, name: fund.name,
        monthlyAmount: fund.monthly_amount_paise === null ? '' : amountForInput(fund.monthly_amount_paise),
      })))
      setProjectionFundDrafts(saved.funds.map((fund) => ({
        id: fund.id,
        monthlyAmount: fund.monthly_amount_paise === null ? '' : amountForInput(fund.monthly_amount_paise),
        growthRate: String(fund.annual_growth_percent ?? 0),
      })))
      setDialog(null)
      setProjectionGrowthDraft(String(saved.annual_growth_percent ?? 0))
      setNotice('Portfolio settings updated.')
    } catch (reason) {
      setError(`Not saved. ${errorMessage(reason)} Your entries are still here.`)
    } finally {
      setBusy(false)
    }
  }

  async function deleteFund() {
    if (!portfolio || !fundToDelete || busy) return
    setBusy(true)
    setError('')
    try {
      const saved = await equitySipRepository.removeFund(fundToDelete, portfolio)
      onTransactionsChanged()
      setPortfolio(saved)
      setFundDrafts(saved.funds.map((fund) => ({
        id: fund.id, name: fund.name,
        monthlyAmount: fund.monthly_amount_paise === null ? '' : amountForInput(fund.monthly_amount_paise),
      })))
      setProjectionFundDrafts(saved.funds.map((fund) => ({
        id: fund.id,
        monthlyAmount: fund.monthly_amount_paise === null ? '' : amountForInput(fund.monthly_amount_paise),
        growthRate: String(fund.annual_growth_percent ?? 0),
      })))
      setContributions((await equitySipRepository.list()).contributions)
      setFundToDelete(null)
      setNotice('Fund removed. All-time SIP totals are retained.')
    } catch (reason) {
      setError(`Not removed. ${errorMessage(reason)}`)
    } finally {
      setBusy(false)
    }
  }

  async function saveProjectionAssumptions() {
    if (!portfolio || busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const funds = portfolio.funds.map((fund) => {
        const draft = projectionFundDrafts.find((item) => item.id === fund.id)
        return {
          ...fund,
          monthly_amount_paise: optionalAmount(draft?.monthlyAmount ?? '', { allowZero: true, maxRupees: MAX_SIP_AMOUNT_PAISE / 100 }),
          annual_growth_percent: Number(draft?.growthRate ?? fund.annual_growth_percent ?? 0),
        }
      })
      const saved = await equitySipRepository.savePortfolio({
        current_value_paise: portfolio.current_value_paise,
        valuation_date: portfolio.valuation_date,
        annual_growth_percent: Number(projectionGrowthDraft),
        funds,
        schedule_end_month: portfolio.schedule_end_month,
      }, portfolio)
      setPortfolio(saved)
      setProjectionGrowthDraft(String(saved.annual_growth_percent ?? 0))
      setProjectionFundDrafts(saved.funds.map((fund) => ({
        id: fund.id,
        monthlyAmount: fund.monthly_amount_paise === null ? '' : amountForInput(fund.monthly_amount_paise),
        growthRate: String(fund.annual_growth_percent ?? 0),
      })))
      setFundDrafts(saved.funds.map((fund) => ({
        id: fund.id, name: fund.name,
        monthlyAmount: fund.monthly_amount_paise === null ? '' : amountForInput(fund.monthly_amount_paise),
      })))
      setNotice('Portfolio estimation assumptions updated.')
    } catch (reason) {
      setError(`Not saved. ${errorMessage(reason)} Your entries are still here.`)
    } finally {
      setBusy(false)
    }
  }

  async function removeContribution() {
    if (!removing || busy) return
    setBusy(true)
    setError('')
    try {
      await equitySipRepository.removeContribution(removing)
      onTransactionsChanged()
      setContributions((current) => current.filter((item) => item.id !== removing.id))
      setRemoving(null)
      setDialog(null)
      setNotice('SIP contribution removed.')
    } catch (reason) {
      setError(`Not removed. ${errorMessage(reason)}`)
    } finally {
      setBusy(false)
    }
  }

  const totalContributed = contributions.reduce((total, item) => total + BigInt(item.amount_paise), 0n)
  const currentPortfolioValue = calculateCurrentPortfolioValue(portfolio, contributions)
  const longestSIPStreak = calculateLongestSIPStreak(contributions)
  const nextMonthContribution = calculateEquityProjection(portfolio, 1).projectedContributions
  const activeFunds = portfolio?.funds.filter((fund) => fund.monthly_amount_paise !== null) ?? []
  const recentContributions = contributions.filter((contribution) =>
    !contribution.archived && contribution.date >= recentContributionDetailCutoff())
  const estimatePoints = calculatePortfolioEstimate(portfolio, contributions, 60)
  const chartValues = estimatePoints.map((point) => Number(point.value))
  const chartMaximum = Math.max(...chartValues, 1)
  const chartPath = chartValues.map((value, index) => {
    const x = 28 + index / Math.max(chartValues.length - 1, 1) * 544
    const y = 174 - value / chartMaximum * 150
    return `${index === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`
  }).join(' ')
  const [currentYear, currentMonth] = todayLocal().slice(0, 7).split('-').map(Number)
  const nextMonthLabel = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(Date.UTC(currentYear, currentMonth, 1)))
  const thisMonth = todayLocal().slice(0, 7)
  const thisMonthLabel = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${thisMonth}-01T00:00:00Z`))
  const projectionAssumptionLabel = `Assumptions: ${projectionGrowthDraft}% current portfolio growth · monthly SIP and fund growth`

  async function setFundSkipped(fund: EquityFund, skipped: boolean) {
    if (!portfolio || busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const saved = await equitySipRepository.setFundSkippedMonth(fund.id, thisMonth, skipped, portfolio)
      setPortfolio(saved)
      setNotice(`${fund.name} SIP ${skipped ? 'skipped' : 'restored'} for ${thisMonthLabel}.`)
    } catch (reason) {
      setError(`Could not update SIP skip. ${errorMessage(reason)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="equity-workspace" aria-labelledby="equity-title">
      <div className="welcome">
        <div className="page-heading-content">
          <div className="page-heading"><h1 id="equity-title">SIP</h1></div>
          <p>Track your portfolio, fund-wise SIP plans, and actual contributions.</p>
        </div>
      </div>
      {notice && !dialog && <p className="notice" role="status">{notice}</p>}
      {error && !dialog && <p className="error" role="alert">{error}</p>}
      {loading ? <p role="status">Opening SIP records...</p> : loadError ? <>
        <p className="error" role="alert">{loadError}</p>
        <button className="text-button" onClick={() => { setLoading(true); setLoadError(''); void load() }}>Retry loading</button>
      </> : viewMode === 'estimate' ? <>
        <section className="card equity-panel" aria-labelledby="portfolio-estimate-title">
          <div className="equity-estimate-heading">
            <div>
              <h2 id="portfolio-estimate-title">Portfolio estimation</h2>
              <p>Five-year monthly estimate based on your current portfolio and SIP plans.</p>
            </div>
            <button className="secondary" onClick={() => setViewMode('portfolio')}>Back to SIP</button>
          </div>
          <button className="secondary equity-assumption-toggle" aria-expanded={showProjectionAssumptions}
            onClick={() => setShowProjectionAssumptions((shown) => !shown)}>
            {projectionAssumptionLabel}
          </button>
          {showProjectionAssumptions && <section className="equity-assumptions" aria-label="Portfolio projection assumptions">
            <p className="form-note">These assumptions are loaded from Current portfolio settings. Changes here update the saved monthly SIP plan and projection rates.</p>
            <div className="equity-assumption-portfolio">
              <label htmlFor="projection-portfolio-growth">Current portfolio annual growth (%)</label>
              <input id="projection-portfolio-growth" type="number" min="-100" max="100" step="0.1"
                value={projectionGrowthDraft} disabled={busy}
                onChange={(event) => setProjectionGrowthDraft(event.target.value)} />
            </div>
            {!projectionFundDrafts.length ? <p>No funds are configured. Add funds in Current portfolio settings.</p>
              : <div className="equity-assumption-funds">
                {projectionFundDrafts.map((draft) => {
                  const fund = portfolio?.funds.find((item) => item.id === draft.id)
                  if (!fund) return null
                  return <div className="equity-assumption-row" key={draft.id}>
                    <strong>{fund.name}</strong>
                    <div>
                      <label htmlFor={`projection-monthly-${draft.id}`}>Monthly SIP (INR)</label>
                      <AmountInput id={`projection-monthly-${draft.id}`} inputMode="decimal"
                        value={draft.monthlyAmount} disabled={busy} placeholder="No regular SIP"
                        onChange={(event) => setProjectionFundDrafts((current) => current.map((item) =>
                          item.id === draft.id ? { ...item, monthlyAmount: event.target.value } : item))} />
                      <small className="loan-muted">₹0 to ₹5,00,000</small>
                    </div>
                    <div>
                      <label htmlFor={`projection-growth-${draft.id}`}>Annual growth (%)</label>
                      <input id={`projection-growth-${draft.id}`} type="number" min="-100" max="100" step="0.1"
                        value={draft.growthRate} disabled={busy}
                        onChange={(event) => setProjectionFundDrafts((current) => current.map((item) =>
                          item.id === draft.id ? { ...item, growthRate: event.target.value } : item))} />
                    </div>
                  </div>
                })}
              </div>}
            {error && <p className="error" role="alert">{error}</p>}
            <button className="primary" disabled={!portfolio || busy} onClick={() => void saveProjectionAssumptions()}>
              {busy ? 'Saving assumptions...' : 'Save projection assumptions'}
            </button>
          </section>}
          <div className="equity-estimate-summary">
            <span>Current portfolio</span>
            <strong>{currentPortfolioValue === null ? 'Not entered' : formatCompactRupees(currentPortfolioValue)}</strong>
            <span>Estimated value in 5 years</span>
            <strong>{formatCompactRupees(estimatePoints[estimatePoints.length - 1]?.value ?? 0n)}</strong>
          </div>
          <div className="equity-estimate-chart">
            <svg viewBox="0 0 600 220" role="img" aria-label="Projected portfolio value over the next five years">
              <line x1="28" y1="174" x2="572" y2="174" />
              <line x1="28" y1="24" x2="28" y2="174" />
              <text x="32" y="18">{formatCompactRupees(BigInt(Math.round(Math.max(...chartValues, 0))))}</text>
              <text x="32" y="168">{formatCompactRupees(0n)}</text>
              <path d={chartPath} />
              {[0, 12, 24, 36, 48, 60].map((month) => {
                const point = estimatePoints[month]
                const x = 28 + month / 60 * 544
                return <g key={month}>
                  <circle cx={x} cy={174 - Number(point.value) / chartMaximum * 150} r="3" />
                  <text x={x} y="202" textAnchor={month === 0 ? 'start' : month === 60 ? 'end' : 'middle'}>
                    {month === 0 ? 'Now' : `${month / 12}y`}
                  </text>
                </g>
              })}
            </svg>
          </div>
          <p className="form-note">Estimates compound monthly. Planned contributions are added at month end; future SIPs are not recorded transactions. Actual returns may differ.</p>
        </section>
      </> : <>
        <section className="card equity-panel" aria-labelledby="equity-portfolio-heading">
          <div className="equity-section-heading">
            <h2 id="equity-portfolio-heading">Equity portfolio</h2>
            <button className="secondary" onClick={openEstimation}>Portfolio estimation</button>
          </div>
          <div className="equity-primary-actions">
            <div className="equity-sip-actions">
              <button className="primary" disabled={!activeFunds.length} onClick={() => openRecord()}>
                Record SIP now
              </button>
              <button className="secondary equity-skip-button" disabled={!activeFunds.length}
                aria-haspopup="dialog" onClick={() => {
                  setError('')
                  setNotice('')
                  setDialog('skip')
                }}>
                Skip this month’s SIP
              </button>
            </div>
            <button className="secondary equity-settings-button" onClick={openSettings}>
              <span aria-hidden="true">↻</span> Current portfolio
            </button>
          </div>
          <div className="summary-grid equity-summary-grid" aria-label="SIP summary">
            <article className="summary-card">
              <p>Current portfolio</p>
              <strong>{currentPortfolioValue === null ? 'Not entered' : formatCompactRupees(currentPortfolioValue)}</strong>
              <span>{portfolio?.valuation_date
                ? `Recorded value ${formatCompactRupees(portfolio.current_value_paise ?? 0)} as of ${formatDate(portfolio.valuation_date)} plus SIPs since; future SIPs excluded`
                : 'Enter the portfolio value and its as-of date in settings'}</span>
            </article>
            <button className="summary-card equity-clickable-tile" onClick={() => { setError(''); setDialog('planned') }}>
              <p>Planned SIP for {nextMonthLabel}</p>
              <strong>{formatCompactRupees(nextMonthContribution)}</strong>
              <span>View planned fund breakdown</span>
            </button>
          </div>
          <div className="equity-contributed-highlight">
            <strong>Total contributed via SIP (all time): {formatCompactRupees(totalContributed)}</strong>
            <span>Across all recorded SIPs since tracking began</span>
            <span className="equity-sip-streak">Longest consecutive SIP run: {longestSIPStreak} {longestSIPStreak === 1 ? 'month' : 'months'}</span>
          </div>
        </section>

        <section className="card equity-panel" aria-labelledby="equity-history-title">
          <h2 id="equity-history-title">SIP history — past 12 months</h2>
          {!recentContributions.length ? <p>No detailed SIP history recorded in the past 12 months.</p> : <div className="equity-history">
            {recentContributions.map((contribution) => (
              <article className="equity-history-row" key={contribution.id}>
                <div>
                  <strong>{formatCompactRupees(contribution.amount_paise)}</strong>
                  <span>{formatDate(contribution.date)}</span>
                </div>
                <div className="equity-actions">
                  <button className="text-button equity-history-edit" disabled={busy}
                    aria-label={`Edit SIP contribution from ${formatDate(contribution.date)}`}
                    title="Edit SIP" onClick={() => openRecord(contribution)}>
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5 4 4M4 20l4-1L20 7a2.8 2.8 0 0 0-4-4L4 15z" /></svg>
                  </button>
                  <button className="text-button danger equity-history-delete" disabled={busy}
                    title="Delete SIP"
                    aria-label={`Delete SIP contribution from ${formatDate(contribution.date)}`} onClick={() => {
                      setRemoving(contribution); setError(''); setDialog('removeContribution')
                    }}>
                    <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4h10M6 4V2.5h4V4m2 0-.6 9H4.6L4 4m2.5 2v4.5m3-4.5v4.5" /></svg>
                  </button>
                </div>
              </article>
            ))}
          </div>}
        </section>
      </>}

      {dialog === 'settings' && <LoanDialog title="Current portfolio settings" busy={busy} onCancel={() => { setDialog(null); setFundToDelete(null) }}>
        <form className="equity-form" onSubmit={(event) => void savePortfolio(event)} noValidate>
          <fieldset disabled={busy}>
            <div className="equity-fields">
              <div>
                <label htmlFor="equity-current-value">Portfolio value at valuation date (INR)</label>
                <AmountInput id="equity-current-value" inputMode="decimal" value={currentValue}
                  onChange={(event) => setCurrentValue(event.target.value)} placeholder="Optional" />
              </div>
              <div>
                <label htmlFor="equity-valuation-date">Value as of</label>
                <input id="equity-valuation-date" type="date" min="1000-01-01" max={todayLocal()}
                  value={valuationDate} onChange={(event) => setValuationDate(event.target.value)} />
              </div>
              <div>
                <label htmlFor="equity-schedule-end">Optional schedule end month</label>
                <input id="equity-schedule-end" type="month" min="1000-01" max="9999-12"
                  value={scheduleEndMonth} onChange={(event) => setScheduleEndMonth(event.target.value)} />
              </div>
            </div>
            <div className="equity-fund-settings">
              <div className="section-heading">
                <h3>SIP Funds</h3>
                <button className="primary" type="button" onClick={addFund}>Add fund</button>
              </div>
              {!fundDrafts.length && <p>No funds yet. Add a fund and optionally set its monthly SIP amount.</p>}
              {fundDrafts.map((fund, index) => (
                <div className="equity-fund-row" key={fund.id}>
                  <div>
                    <label htmlFor={`equity-fund-name-${fund.id}`}>Fund name {index + 1}</label>
                    <input id={`equity-fund-name-${fund.id}`} value={fund.name} maxLength={80} required
                      onChange={(event) => setFundDrafts((current) => current.map((item) =>
                        item.id === fund.id ? { ...item, name: event.target.value } : item))} />
                  </div>
                  <div>
                    <label htmlFor={`equity-fund-sip-${fund.id}`}>Monthly SIP (INR)</label>
                    <AmountInput id={`equity-fund-sip-${fund.id}`} inputMode="decimal" value={fund.monthlyAmount}
                      onChange={(event) => setFundDrafts((current) => current.map((item) =>
                        item.id === fund.id ? { ...item, monthlyAmount: event.target.value } : item))}
                      placeholder="No regular SIP" />
                  </div>
                  {portfolio?.funds.some((item) => item.id === fund.id) && <button className="equity-icon-button danger" type="button"
                    aria-label={`Delete fund ${fund.name}`} title="Delete fund" disabled={busy} onClick={() => setFundToDelete(fund.id)}>
                    <svg className="equity-trash-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4h10M6 4V2.5h4V4m2 0-.6 9H4.6L4 4m2.5 2v4.5m3-4.5v4.5" /></svg>
                  </button>}
                  {!portfolio?.funds.some((item) => item.id === fund.id) && <button className="text-button danger" type="button"
                    disabled={busy} onClick={() => setFundDrafts((current) => current.filter((item) => item.id !== fund.id))}>
                    Remove
                  </button>}
                  {fundToDelete === fund.id && <div className="equity-fund-confirm">
                    <p>This removes {fund.name || 'this fund'} from settings and its fund-level history detail. Recorded SIP totals remain unchanged.</p>
                    <button className="delete-button" type="button" disabled={busy} onClick={() => void deleteFund()}>
                      {busy ? 'Deleting...' : 'Confirm permanent deletion'}
                    </button>
                    <button className="text-button" type="button" disabled={busy} onClick={() => setFundToDelete(null)}>Cancel</button>
                  </div>}
                </div>
              ))}
            </div>
            {error && <p className="error" role="alert">{error}</p>}
            <button className="primary full-width" type="submit">{busy ? 'Saving...' : 'Update current portfolio'}</button>
            <p className="form-note">Recorded portfolio values and planned contributions are tracked separately from expenses. Projection assumptions are edited in Portfolio estimation.</p>
          </fieldset>
        </form>
      </LoanDialog>}

      {dialog === 'record' && <LoanDialog title={editing ? 'Edit SIP contribution' : 'Record SIP contribution'} busy={busy}
        onCancel={() => { setDialog(null); setEditing(null) }}>
        <form className="equity-form" onSubmit={(event) => void saveContribution(event)} noValidate>
          <fieldset disabled={busy}>
            <label htmlFor="equity-contribution-date">Actual contribution date</label>
            <input id="equity-contribution-date" type="date" min="1000-01-01" max={todayLocal()}
              value={contributionDate} onChange={(event) => setContributionDate(event.target.value)} required />
            <p className="loan-muted">Amounts are prefilled from each fund’s last recorded contribution; first-time funds use their planned SIP amount.</p>
            <p className="loan-muted">Contributions are rounded to whole rupees and capped at ₹5,00,000 per fund.</p>
            <div className="equity-record-funds">
              {portfolio?.funds.filter((fund) => recordAmounts[fund.id] !== undefined).map((fund) => (
                <div className="equity-record-fund" key={fund.id}>
                  <div><strong>{fund.name}</strong><span>Planned: {formatCompactRupees(fund.monthly_amount_paise ?? 0)}</span></div>
                  <div className="amount-input"><span aria-hidden="true">&#8377;</span>
                    <AmountInput id={`record-sip-${fund.id}`} inputMode="decimal" value={recordAmounts[fund.id]}
                      aria-label={`${fund.name} contribution amount`}
                      onChange={(event) => setRecordAmounts((current) => ({ ...current, [fund.id]: event.target.value }))} />
                  </div>
                </div>
              ))}
              {!Object.keys(recordAmounts).length && <p>No eligible SIP funds. Add a monthly SIP plan in Current portfolio settings first.</p>}
            </div>
            {error && <p className="error" role="alert">{error}</p>}
            <button className="primary full-width" type="submit">{busy ? 'Saving...' : editing ? 'Save changes' : 'Save SIP contribution'}</button>
          </fieldset>
        </form>
      </LoanDialog>}

      {dialog === 'planned' && <LoanDialog title={`Planned SIP for ${nextMonthLabel}`} busy={false} onCancel={() => setDialog(null)}>
        <p className="loan-muted">Planned amounts come from Current portfolio settings. This is a projection, not an actual contribution.</p>
        {!activeFunds.length ? <p>No regular SIP funds are set up yet.</p> : <div className="equity-breakdown">
          {activeFunds.map((fund) => <div key={fund.id}><span>{fund.name}</span><strong>{formatCompactRupees(fund.monthly_amount_paise ?? 0)}</strong></div>)}
          <div className="equity-breakdown-total"><span>Total planned</span><strong>{formatCompactRupees(nextMonthContribution)}</strong></div>
        </div>}
      </LoanDialog>}

      {dialog === 'skip' && <LoanDialog title={`Skip a SIP for ${thisMonthLabel}`} busy={busy} onCancel={() => setDialog(null)}>
        <p className="loan-muted">A skipped fund will no longer count as pending for this month. Future months are unchanged.</p>
        {notice && <p className="notice" role="status">{notice}</p>}
        {error && <p className="error" role="alert">{error}</p>}
        {!activeFunds.length ? <p>No regular SIP funds are set up.</p> : <div className="equity-breakdown">
          {activeFunds.map((fund) => {
            const skipped = fund.skipped_months?.includes(thisMonth) ?? false
            return <div key={fund.id}>
              <span>{fund.name} · {formatCompactRupees(fund.monthly_amount_paise ?? 0)}
                {skipped && <strong> · Skipped this month</strong>}
              </span>
              <button className={skipped ? 'secondary' : 'text-button'} disabled={busy}
                onClick={() => void setFundSkipped(fund, !skipped)}>
                {skipped ? 'Undo skip' : 'Skip'}
              </button>
            </div>
          })}
        </div>}
      </LoanDialog>}

      {dialog === 'removeContribution' && removing && <LoanDialog title="Delete this SIP contribution?" busy={busy}
        onCancel={() => { setDialog(null); setRemoving(null) }}>
        <p>Permanently remove {formatCompactRupees(removing.amount_paise)} recorded on {formatDate(removing.date)}?</p>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="delete-button" disabled={busy} onClick={() => void removeContribution()}>
          {busy ? 'Deleting...' : 'Delete permanently'}
        </button>
      </LoanDialog>}
    </section>
  )
}
