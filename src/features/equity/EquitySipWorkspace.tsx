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
  calculatePortfolioExpectedReturn,
  contributionDefaults,
  MAX_SIP_AMOUNT_PAISE,
  plannedSIPForMonth,
  recentContributionDetailCutoff,
} from '../../lib/equitySip'
import { formatDate, todayLocal } from '../../lib/ledger'
import { useSyncRefresh } from '../../lib/useSyncRefresh'
import { amountForInput, formatCompactRupees, formatLoanMoney, parseAmount } from '../../lib/money'
import { AmountInput } from '../../components/AmountInput'
import { RecordTile } from '../../components/RecordTile'
import { LoanDialog } from '../loans/LoanForms'
import '../loans/loans.css'
import './equity.css'

type FundDraft = { id: string; name: string; monthlyAmount: string; growthRate: string }
type Dialog = 'valuation' | 'plan' | 'record' | 'skip' | 'removeContribution' | null

interface Props {
  onTransactionsChanged: () => void
}

export function EquitySipWorkspace({ onTransactionsChanged }: Props) {
  const [portfolio, setPortfolio] = useState<EquityPortfolio | null>(null)
  const [contributions, setContributions] = useState<EquityContribution[]>([])
  const [currentValue, setCurrentValue] = useState('')
  const [valuationDate, setValuationDate] = useState('')
  const [scheduleEndMonth, setScheduleEndMonth] = useState('')
  const [fundDrafts, setFundDrafts] = useState<FundDraft[]>([])
  const [projectionGrowthDraft, setProjectionGrowthDraft] = useState('0')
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
      growthRate: String(fund.annual_growth_percent ?? 0),
    })) ?? [])
    setProjectionGrowthDraft(String(data.portfolio?.annual_growth_percent ?? 0))
  }, (reason: unknown) => {
    setLoadError(`Could not load SIP records. ${errorMessage(reason)} Saved records have not been cleared.`)
  }).finally(() => setLoading(false)), [])
  const refreshAfterSync = useCallback(() => { void load() }, [load])
  useSyncRefresh(refreshAfterSync)

  useEffect(() => { void load() }, [load])

  function openPlanSettings() {
    setError('')
    setNotice('')
    setFundToDelete(null)
    setDialog('plan')
  }

  function openValuation() {
    setError('')
    setNotice('')
    setCurrentValue(portfolio?.current_value_paise == null ? '' : amountForInput(portfolio.current_value_paise))
    setValuationDate(portfolio?.valuation_date ?? '')
    setProjectionGrowthDraft(String(portfolio?.annual_growth_percent ?? 0))
    setDialog('valuation')
  }

  function openEstimation() {
    setError('')
    setNotice('')
    setProjectionGrowthDraft(String(portfolio?.annual_growth_percent ?? 0))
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
    setFundDrafts((current) => [...current, { id: createId(), name: '', monthlyAmount: '', growthRate: '0' }])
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

  async function saveValuation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      if (!currentValue.trim()) throw new Error('Enter the current portfolio valuation.')
      const saved = await equitySipRepository.savePortfolio({
        current_value_paise: parseAmount(currentValue, { allowZero: true }),
        valuation_date: valuationDate || null,
        annual_growth_percent: Number(projectionGrowthDraft),
        funds: portfolio?.funds ?? [],
        schedule_end_month: portfolio?.schedule_end_month ?? null,
      }, portfolio?.created_at === new Date(0).toISOString() ? undefined : portfolio ?? undefined)
      setPortfolio(saved)
      setCurrentValue(saved.current_value_paise === null ? '' : amountForInput(saved.current_value_paise))
      setValuationDate(saved.valuation_date ?? '')
      setProjectionGrowthDraft(String(saved.annual_growth_percent ?? 0))
      setDialog(null)
      setNotice('Portfolio value and expected return updated.')
    } catch (reason) {
      setError(`Not saved. ${errorMessage(reason)} Your entries are still here.`)
    } finally {
      setBusy(false)
    }
  }

  async function savePlan(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      if (fundDrafts.some((fund) => !fund.monthlyAmount.trim())) {
        throw new Error('Enter a SIP amount for every fund.')
      }
      const funds: EquityFund[] = fundDrafts.map((fund) => ({
        id: fund.id,
        name: fund.name.trim(),
        monthly_amount_paise: parseAmount(fund.monthlyAmount, { allowZero: true, maxRupees: MAX_SIP_AMOUNT_PAISE / 100 }),
        annual_growth_percent: Number(fund.growthRate),
        skipped_months: portfolio?.funds.find((saved) => saved.id === fund.id)?.skipped_months ?? [],
      }))
      const saved = await equitySipRepository.savePortfolio({
        current_value_paise: portfolio?.current_value_paise ?? null,
        valuation_date: portfolio?.valuation_date ?? null,
        annual_growth_percent: portfolio?.annual_growth_percent ?? 0,
        funds,
        schedule_end_month: scheduleEndMonth || null,
      }, portfolio?.created_at === new Date(0).toISOString() ? undefined : portfolio ?? undefined)
      setPortfolio(saved)
      setFundDrafts(saved.funds.map((fund) => ({
        id: fund.id, name: fund.name,
        monthlyAmount: fund.monthly_amount_paise === null ? '' : amountForInput(fund.monthly_amount_paise),
        growthRate: String(fund.annual_growth_percent ?? 0),
      })))
      setDialog(null)
      setProjectionGrowthDraft(String(saved.annual_growth_percent ?? 0))
      setNotice('SIP plan updated.')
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
  const portfolioExpectedReturn = calculatePortfolioExpectedReturn(portfolio, contributions)
  const longestSIPStreak = calculateLongestSIPStreak(contributions)
  const activeFunds = portfolio?.funds.filter((fund) => fund.monthly_amount_paise !== null) ?? []
  const recentContributions = contributions.filter((contribution) =>
    !contribution.archived && contribution.date >= recentContributionDetailCutoff())
  const estimatePoints = calculatePortfolioEstimate(portfolio, contributions, 60)
  const projectedContributions = calculateEquityProjection(portfolio, 60).projectedContributions
  const chartValues = estimatePoints.map((point) => Number(point.value))
  const chartMaximum = Math.max(...chartValues, 1)
  const chartY = (value: bigint) => 174 - Number(value) / chartMaximum * 150
  const yearlyEstimatePoints = [0, 12, 24, 36, 48, 60].map((month) => ({
    year: month / 12,
    point: estimatePoints[month],
  }))
  const yearlyAxisPoints = [...new Map(yearlyEstimatePoints.map(({ year, point }) => [
    point.value.toString(), { year, point },
  ])).values()]
  const chartPath = chartValues.map((value, index) => {
    const x = 76 + index / Math.max(chartValues.length - 1, 1) * 500
    const y = chartY(BigInt(Math.round(value)))
    return `${index === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`
  }).join(' ')
  const [currentYear, currentMonth] = todayLocal().slice(0, 7).split('-').map(Number)
  const nextMonthDate = new Date(Date.UTC(currentYear, currentMonth, 1))
  const nextMonth = nextMonthDate.toISOString().slice(0, 7)
  const nextMonthContribution = plannedSIPForMonth(portfolio, nextMonth)
  const nextMonthFundPlans = activeFunds.map((fund) => ({
    fund,
    amount: (portfolio?.schedule_end_month && nextMonth > portfolio.schedule_end_month)
      || fund.skipped_months?.includes(nextMonth)
      ? 0n : BigInt(fund.monthly_amount_paise ?? 0),
  }))
  const weightedNextMonthReturn = nextMonthFundPlans.reduce((result, { fund, amount }) => amount > 0n
    ? {
        amount: result.amount + amount,
        rate: result.rate + Number(amount) * (fund.annual_growth_percent ?? 0),
      }
    : result, { amount: 0n, rate: 0 })
  const averageNextMonthReturn = weightedNextMonthReturn.amount > 0n
    ? weightedNextMonthReturn.rate / Number(weightedNextMonthReturn.amount)
    : null
  const nextMonthLabel = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(nextMonthDate)
  const thisMonth = todayLocal().slice(0, 7)
  const allActiveFundsSkipped = activeFunds.length > 0
    && activeFunds.every((fund) => fund.skipped_months?.includes(thisMonth))
  const thisMonthLabel = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${thisMonth}-01T00:00:00Z`))
  async function setAllFundsSkipped(skipped: boolean) {
    if (!portfolio || busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const saved = await equitySipRepository.setAllFundsSkippedMonth(thisMonth, skipped, portfolio)
      setPortfolio(saved)
      setDialog(null)
      setNotice(skipped
        ? `${thisMonthLabel} SIP marked as ₹0 in Monthly Outlook.`
        : `${thisMonthLabel} SIP restored in Monthly Outlook.`)
    } catch (reason) {
      setError(`Could not update this month’s SIP plan. ${errorMessage(reason)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="equity-workspace" aria-labelledby="equity-title">
      <div className="welcome">
        <div className="page-heading-content">
          <div className="page-heading"><h1 id="equity-title">Investments</h1></div>
          <p className="equity-valuation-reminder">Update portfolio value yearly; estimates add recorded SIPs, not market gains or losses.</p>
        </div>
      </div>
      {notice && !dialog && <p className="notice" role="status">{notice}</p>}
      {error && !dialog && <p className="error" role="alert">{error}</p>}
      {loading ? <p role="status">Opening SIP records...</p> : loadError ? <>
        <p className="error" role="alert">{loadError}</p>
        <button className="text-button" onClick={() => { setLoading(true); setLoadError(''); void load() }}>Retry loading</button>
      </> : viewMode === 'estimate' ? <>
        <section className="card loan-detail loan-selected-detail equity-estimate-detail" aria-labelledby="portfolio-estimate-title">
          <div className="section-heading equity-estimate-heading">
            <div className="loan-detail-title">
              <button className="secondary loan-back-button" aria-label="Back to SIP" onClick={() => setViewMode('portfolio')}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6M9 12h12" /></svg>
              </button>
              <span className="loan-detail-divider" aria-hidden="true">|</span>
              <div className="equity-estimate-heading-copy">
                <h2 id="portfolio-estimate-title">Projections for next 5yrs</h2>
              </div>
            </div>
          </div>
          <section className="equity-estimate-metrics" aria-label="Projection assumptions and estimate">
            <article className="equity-estimate-metric equity-estimate-portfolio">
              <div className="equity-estimate-primary-row">
                <div className="equity-estimate-current">
                  <span className="equity-estimate-metric-label">Portfolio value</span>
                  <div className="equity-estimate-metric-values">
                    <strong>{currentPortfolioValue === null ? 'Not entered' : formatCompactRupees(currentPortfolioValue)}</strong>
                    <span className="equity-estimate-metric-divider" aria-hidden="true" />
                    <strong>{portfolioExpectedReturn === null
                      ? '—' : `${portfolioExpectedReturn.toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`}</strong>
                  </div>
                </div>
                <div className="equity-estimate-five-year">
                  <span className="equity-estimate-metric-label">5-year estimate</span>
                  <strong>{formatCompactRupees(estimatePoints[estimatePoints.length - 1]?.value ?? 0n)}</strong>
                </div>
              </div>
              <div className="equity-estimate-sip-assumptions">
                <span>SIP assumptions</span>
                <strong>{averageNextMonthReturn === null
                  ? '—' : `${averageNextMonthReturn.toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`}</strong>
                <span aria-hidden="true">|</span>
                <strong>{formatCompactRupees(nextMonthContribution)}</strong>
              </div>
            </article>
          </section>
          <div className="equity-estimate-content">
            <section className="equity-estimate-chart-panel" aria-labelledby="equity-estimate-chart-title">
              <h3 id="equity-estimate-chart-title">Projection</h3>
              <div className="equity-estimate-chart">
                <svg viewBox="0 0 600 220" role="img" aria-label="Portfolio value projection by year">
                  {yearlyAxisPoints.map(({ year, point }) => {
                    const y = chartY(point.value)
                    return <g className="equity-estimate-y-tick" data-year={year}
                      data-value={point.value.toString()} data-y={y} key={`${year}:${point.value}`}>
                      <line className="equity-estimate-y-grid" x1="76" y1={y} x2="576" y2={y} />
                      <text className="equity-estimate-y-label" x="68" y={y + 4} textAnchor="end">
                        {formatCompactRupees(point.value)}
                      </text>
                    </g>
                  })}
                  <line className="equity-estimate-y-axis" x1="76" y1="24" x2="76" y2="174" />
                  <path d={chartPath} />
                  {yearlyEstimatePoints.map(({ year, point }) => {
                    const x = 76 + year / 5 * 500
                    return <g key={`${year}:${point.value}`}>
                      <circle className="equity-estimate-year-point" data-year={year}
                        data-value={point.value.toString()} cx={x} cy={chartY(point.value)} r="3" />
                      <text x={x} y="202" textAnchor={year === 0 ? 'start' : year === 5 ? 'end' : 'middle'}>
                        {year === 0 ? 'Now' : `${year}y`}
                      </text>
                    </g>
                  })}
                </svg>
              </div>
            </section>
            <section className="equity-future-sips" aria-labelledby="equity-future-sips-title">
              <div className="equity-future-sips-heading">
                <h3 id="equity-future-sips-title">Future SIP plan</h3>
                <span>{nextMonthLabel}</span>
              </div>
              <div className="equity-future-sips-total equity-future-sips-next-total">
                <span>Planned for next month</span>
                <strong>{formatCompactRupees(nextMonthContribution)}</strong>
              </div>
              <div className="equity-future-sip-list">
                {nextMonthFundPlans.length ? nextMonthFundPlans.map(({ fund, amount }) => (
                  <div className="equity-future-sip-row" key={fund.id}>
                    <strong>{fund.name}</strong>
                    <span>{formatCompactRupees(amount)}</span>
                    <span>{fund.annual_growth_percent ?? 0}% return</span>
                  </div>
                )) : <p className="loan-muted">No regular SIP funds are set up.</p>}
              </div>
              <div className="equity-future-sips-total">
                <span>SIP contributions over 5 years</span>
                <strong>{formatCompactRupees(projectedContributions)}</strong>
              </div>
              <p className="form-note">Each future SIP is added at month-end and compounds at that fund’s expected return. The current portfolio compounds at its average expected return.</p>
            </section>
          </div>
        </section>
      </> : <>
        <div className="equity-overview-grid">
          <RecordTile className="equity-portfolio-record-tile" title="Portfolio"
            amountLabel="Estimated portfolio value"
            amount={`${currentPortfolioValue === null ? 'Not entered' : formatCompactRupees(currentPortfolioValue)}\u00a0\u00a0|\u00a0\u00a0${
              portfolioExpectedReturn === null
                ? '—' : `${portfolioExpectedReturn.toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`}`}
            amountAction={<button type="button" className="equity-current-value-edit"
              aria-label="Edit current portfolio" title="Edit current portfolio" onClick={openValuation}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5 4 4M4 20l4-1L20 7a2.8 2.8 0 0 0-4-4L4 15z" /></svg>
            </button>}
            metadata={<div className="equity-portfolio-metadata">
              <div className="record-tile-metadata-item"><span>Last portfolio update:</span>
                <strong>{portfolio?.valuation_date ? formatDate(portfolio.valuation_date) : 'Not entered'}</strong></div>
              <button type="button" className="secondary equity-projections-button"
                aria-label="Projected portfolio" title="Projected portfolio" onClick={openEstimation}>
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M3 19h18M5 15l4-5 4 3 6-8" />
                </svg>
                <span>Projection</span>
              </button>
            </div>} />
          <section className="record-tile equity-sip-plan-tile" aria-labelledby="equity-sip-plan-title">
            <header className="equity-sip-plan-header">
              <div>
                <div className="equity-sip-plan-title-row">
                  <h2 id="equity-sip-plan-title">SIP Plan</h2>
                  <div className="equity-sip-plan-actions">
                    <button type="button" className="secondary equity-skip-button" disabled={!activeFunds.length || busy}
                      aria-label={allActiveFundsSkipped ? 'Restore' : 'Skip'}
                      aria-haspopup="dialog" onClick={() => {
                        setError('')
                        setNotice('')
                        setDialog('skip')
                      }}>{allActiveFundsSkipped ? 'Restore' : 'Skip'}</button>
                    <button type="button" className="equity-plan-edit" aria-label="Edit SIP plan"
                      title="Edit SIP plan" onClick={openPlanSettings}>
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path d="m15 5 4 4M4 20l4-1L20 7a2.8 2.8 0 0 0-4-4L4 15z" />
                      </svg>
                      <span>Edit</span>
                    </button>
                    <button type="button" className="primary record-pay-button" disabled={!activeFunds.length || busy}
                      aria-label="Pay" onClick={() => openRecord()}>Pay</button>
                  </div>
                </div>
                <span>For {nextMonthLabel}</span>
              </div>
              <div className="equity-sip-plan-summary">
                <span>Avg. return</span>
                <strong>{averageNextMonthReturn === null ? '—' : `${averageNextMonthReturn.toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`}</strong>
                <span className="equity-sip-plan-summary-divider" aria-hidden="true">|</span>
                <span>Total amount of month</span>
                <strong>{formatCompactRupees(nextMonthContribution)}</strong>
              </div>
            </header>
            {!nextMonthFundPlans.length ? <p className="loan-muted">No regular SIP funds are set up.</p>
              : <div className="equity-sip-plan-list">
                <div className="equity-sip-plan-row equity-sip-plan-labels" aria-hidden="true">
                  <span>Fund name</span><span>Amount</span><span>Return %</span>
                </div>
                {nextMonthFundPlans.map(({ fund, amount }) => (
                  <div className="equity-sip-plan-row" key={fund.id}>
                    <strong>{fund.name}</strong>
                    <span>{formatCompactRupees(amount)}</span>
                    <span>{(fund.annual_growth_percent ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 1 })}%</span>
                  </div>
                ))}
              </div>
            }
          </section>
        </div>
        <div className="equity-contributed-highlight">
          <strong>Total contributed via SIP (all time): {formatCompactRupees(totalContributed)}</strong>
          <span>Across all recorded SIPs since tracking began</span>
          <span className="equity-sip-streak">Longest consecutive SIP run: {longestSIPStreak} {longestSIPStreak === 1 ? 'month' : 'months'}</span>
        </div>
        <section className="card equity-panel" aria-labelledby="equity-history-title" role="region">
          <div className="section-heading"><h2 id="equity-history-title">Monthly SIP History</h2></div>
          {!recentContributions.length ? <p className="loan-muted">No SIP payments recorded in the past 12 months.</p> : <ul className="loan-entry-list equity-history-list">
            {recentContributions.map((contribution) => (
              <li key={contribution.id}>
                <div className="loan-payment-header">
                  <div className="loan-payment-primary">
                    <span className="loan-payment-mark" aria-hidden="true">↗</span>
                    <time dateTime={contribution.date}>{formatDate(contribution.date)}</time>
                    <span className="loan-payment-separator" aria-hidden="true">|</span>
                    <span className="loan-payment-amount">{formatLoanMoney(contribution.amount_paise)}</span>
                  </div>
                  <div className="loan-actions">
                  <button className="text-button p2p-icon-button" disabled={busy}
                    aria-label={`Edit SIP contribution from ${formatDate(contribution.date)}`}
                    title="Edit SIP" onClick={() => openRecord(contribution)}>
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5 4 4M4 20l4-1L20 7a2.8 2.8 0 0 0-4-4L4 15z" /></svg>
                  </button>
                  <button className="text-button danger p2p-icon-button" disabled={busy}
                    title="Delete SIP"
                    aria-label={`Delete SIP contribution from ${formatDate(contribution.date)}`} onClick={() => {
                      setRemoving(contribution); setError(''); setDialog('removeContribution')
                    }}>
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18m-2 0-.9 14H5.9L5 6m4 0V4h6v2m-5 4v7m4-7v7" /></svg>
                  </button>
                </div>
                </div>
              </li>
            ))}
          </ul>}
        </section>
      </>}

      {dialog === 'valuation' && <LoanDialog title="Update latest portfolio value" busy={busy} onCancel={() => setDialog(null)}>
        <form className="equity-form" onSubmit={(event) => void saveValuation(event)} noValidate>
          <fieldset disabled={busy}>
            <div className="equity-fields">
              <div>
                <label htmlFor="equity-current-value">Portfolio valuation (INR) *</label>
                <AmountInput id="equity-current-value" inputMode="decimal" value={currentValue}
                  onChange={(event) => setCurrentValue(event.target.value)} placeholder="Required" required />
              </div>
              <div>
                <label htmlFor="equity-valuation-date">Date</label>
                <input id="equity-valuation-date" type="date" min="1000-01-01" max={todayLocal()}
                  value={valuationDate} onChange={(event) => setValuationDate(event.target.value)} />
              </div>
              <div>
                <label htmlFor="equity-portfolio-return">Expected return (%)</label>
                <input id="equity-portfolio-return" type="number" min="-100" max="100" step="0.1"
                  value={projectionGrowthDraft} onChange={(event) => setProjectionGrowthDraft(event.target.value)} />
              </div>
            </div>
            {error && <p className="error" role="alert">{error}</p>}
            <button className="primary full-width" type="submit">{busy ? 'Updating...' : 'Update'}</button>
          </fieldset>
        </form>
      </LoanDialog>}

      {dialog === 'plan' && <LoanDialog title="SIP Plan" busy={busy} className="equity-plan-dialog"
        onCancel={() => { setDialog(null); setFundToDelete(null) }}>
        <form className="equity-form" onSubmit={(event) => void savePlan(event)} noValidate>
          <fieldset disabled={busy}>
            <div className="equity-fund-settings">
              <div className="equity-fund-table">
                <div className="equity-fund-row equity-fund-row-header">
                  <span aria-hidden="true">Funds</span><span aria-hidden="true">SIP Amount</span>
                  <span aria-hidden="true">Returns %</span>
                  <button className="equity-add-fund" type="button" aria-label="Add fund" title="Add fund" onClick={addFund}>
                    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
                  </button>
                </div>
                {!fundDrafts.length && <p className="loan-muted">No funds yet. Add a fund to start a plan.</p>}
                {fundDrafts.map((fund, index) => (
                  <div className="equity-fund-row" key={fund.id}>
                    <input id={`equity-fund-name-${fund.id}`} aria-label={`Fund name ${index + 1}`}
                      value={fund.name} maxLength={80} required
                      onChange={(event) => setFundDrafts((current) => current.map((item) =>
                        item.id === fund.id ? { ...item, name: event.target.value } : item))} />
                    <AmountInput id={`equity-fund-sip-${fund.id}`} aria-label="SIP amount"
                      inputMode="decimal" value={fund.monthlyAmount} required
                      onChange={(event) => setFundDrafts((current) => current.map((item) =>
                        item.id === fund.id ? { ...item, monthlyAmount: event.target.value } : item))}
                      placeholder="Required" />
                    <input id={`equity-fund-return-${fund.id}`} aria-label="Returns (%)"
                      type="number" min="-100" max="100" step="0.1" value={fund.growthRate}
                      onChange={(event) => setFundDrafts((current) => current.map((item) =>
                        item.id === fund.id ? { ...item, growthRate: event.target.value } : item))} />
                    {portfolio?.funds.some((item) => item.id === fund.id) && <button className="equity-icon-button danger" type="button"
                      aria-label={`Delete fund ${fund.name}`} title="Delete fund" disabled={busy} onClick={() => setFundToDelete(fund.id)}>
                      <svg className="equity-trash-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4h10M6 4V2.5h4V4m2 0-.6 9H4.6L4 4m2.5 2v4.5m3-4.5v4.5" /></svg>
                    </button>}
                    {!portfolio?.funds.some((item) => item.id === fund.id) && <button className="equity-icon-button danger" type="button"
                      aria-label={`Remove fund ${fund.name || index + 1}`} title="Remove fund"
                      disabled={busy} onClick={() => setFundDrafts((current) => current.filter((item) => item.id !== fund.id))}>
                      <svg className="equity-trash-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 4h10M6 4V2.5h4V4m2 0-.6 9H4.6L4 4m2.5 2v4.5m3-4.5v4.5" /></svg>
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
            </div>
            {error && <p className="error" role="alert">{error}</p>}
            <button className="primary full-width" type="submit">{busy ? 'Saving...' : 'Update SIP plan'}</button>
            <p className="form-note">Portfolio valuation is updated separately. Expected return assumptions are edited in Portfolio estimation.</p>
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
              {!Object.keys(recordAmounts).length && <p>No eligible SIP funds. Add a monthly SIP plan first.</p>}
            </div>
            {error && <p className="error" role="alert">{error}</p>}
            <button className="primary full-width" type="submit">{busy ? 'Saving...' : editing ? 'Save changes' : 'Save SIP contribution'}</button>
          </fieldset>
        </form>
      </LoanDialog>}

      {dialog === 'skip' && <LoanDialog title={allActiveFundsSkipped
        ? `Restore SIP for ${thisMonthLabel}?` : `Skip SIP for ${thisMonthLabel}?`} busy={busy} onCancel={() => setDialog(null)}>
        <p className="loan-muted">{allActiveFundsSkipped
          ? 'Restore this month’s planned SIP amount in Monthly Outlook?'
          : `This marks the entire ${thisMonthLabel} SIP plan as ₹0 in Monthly Outlook. No SIP contribution will be recorded. Future months are unchanged.`}</p>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="equity-actions">
          <button className="primary" disabled={!activeFunds.length || busy}
            onClick={() => void setAllFundsSkipped(!allActiveFundsSkipped)}>
            {busy ? 'Saving...' : allActiveFundsSkipped ? 'Restore SIP plan' : 'Confirm skip · mark ₹0'}
          </button>
          <button className="secondary" disabled={busy} onClick={() => setDialog(null)}>Cancel</button>
        </div>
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
