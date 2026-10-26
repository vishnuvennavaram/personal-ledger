import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { insuranceRepository } from '../../lib/db'
import { insurancePolicy } from '../../test/insuranceFixtures'
import { InsuranceReminders } from './InsuranceReminders'
import { formatDate } from '../../lib/ledger'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-25T12:00:00Z'))
  vi.spyOn(insuranceRepository, 'list').mockResolvedValue([insurancePolicy()])
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Insurance reminders', () => {
  it('shows in-app reminders without browser notification controls or requests', async () => {
    const requestPermission = vi.fn()
    const notification = vi.fn()
    Object.assign(notification, { permission: 'granted', requestPermission })
    vi.stubGlobal('Notification', notification)
    vi.mocked(insuranceRepository.list).mockResolvedValue([insurancePolicy({
      name: 'Dad Health insurance', annual_premium_paise: 4800000, first_due_date: '2026-10-25',
    })])
    render(<InsuranceReminders revision={0} />)
    const row = await screen.findByRole('listitem')
    expect(row).toHaveTextContent(`Dad Health insurance - ${formatDate('2026-10-25')} - ₹48K`)
    expect(within(row).getByText('Dad Health insurance').tagName).toBe('STRONG')
    expect(within(row).getByText('₹48K').tagName).toBe('STRONG')
    expect(screen.queryByText(/Due today|Due in|Insurance: due within|days overdue/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByText('About Reminders'))
    expect(screen.queryByText(/browser notification/i)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /notification/i })).not.toBeInTheDocument()
    expect(notification).not.toHaveBeenCalled()
    expect(requestPermission).not.toHaveBeenCalled()
  })

  it('refreshes on payment changes and focus, clears paid renewals and keeps overdue ones', async () => {
    vi.mocked(insuranceRepository.list).mockResolvedValue([insurancePolicy({ first_due_date: '2026-10-24' })])
    const { rerender } = render(<InsuranceReminders revision={0} />)
    expect(await screen.findByRole('listitem')).toHaveTextContent(formatDate('2026-10-24'))
    vi.mocked(insuranceRepository.list).mockResolvedValue([insurancePolicy({ first_due_date: '2026-10-24', payments: [
      { id: 'p', due_date: '2026-10-24', payment_date: '2026-10-25', amount_paise: 1500000 },
    ] })])
    rerender(<InsuranceReminders revision={1} />)
    await screen.findByText('No insurance renewals need attention.')
    vi.setSystemTime(new Date('2027-08-25T12:00:00Z'))
    fireEvent.focus(window)
    expect(await screen.findByRole('listitem')).toHaveTextContent(formatDate('2027-10-24'))
  })

  it('surfaces load failures, supports retry, and checks again while open', async () => {
    vi.useFakeTimers()
    vi.mocked(insuranceRepository.list).mockRejectedValueOnce(new Error('Database unavailable'))
    render(<InsuranceReminders revision={0} />)
    await act(async () => {})
    expect(screen.getByRole('alert')).toHaveTextContent('Database unavailable')
    fireEvent.click(screen.getByRole('button', { name: 'Retry reminders' }))
    await act(async () => {})
    expect(screen.getByRole('listitem')).toHaveTextContent(formatDate('2026-11-15'))
    await act(async () => { vi.advanceTimersByTime(60000) })
    expect(insuranceRepository.list).toHaveBeenCalledTimes(3)
  })
})
