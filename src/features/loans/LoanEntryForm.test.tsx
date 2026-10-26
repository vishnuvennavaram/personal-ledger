import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { LoanEntryForm } from './LoanForms'
import { exampleLoan, payment } from '../../test/loanFixtures'
import { calculateLoan } from '../../lib/loans'

describe('live repayment allocation', () => {
  it('keeps the save action outside the scrolling fields and omits the close-amount prompt for payments', () => {
    render(<LoanEntryForm loan={exampleLoan()} kind="payment" onSave={vi.fn()} onBusy={vi.fn()} />)
    const saveButton = screen.getByRole('button', { name: 'Save payment' })
    expect(saveButton.closest('fieldset')).toBeNull()
    fireEvent.change(screen.getByLabelText('Payment date'), { target: { value: '2026-01-25' } })
    expect(screen.queryByText(/Amount to close before this payment/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Use closing amount' })).not.toBeInTheDocument()
  })

  it('adjusts total and both portions, persists the override, and returns to automatic', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined)
    render(<LoanEntryForm loan={exampleLoan()} kind="payment" onSave={onSave} onBusy={vi.fn()} />)
    const user = userEvent.setup()
    fireEvent.change(screen.getByLabelText('Payment date'), { target: { value: '2026-01-25' } })
    fireEvent.change(screen.getByLabelText('Total payment (whole INR)'), { target: { value: '10250' } })
    expect(screen.queryByText(/Interest is cleared first by default/)).not.toBeInTheDocument()
    await user.click(screen.getByLabelText('Adjust interest / principal split'))
    expect(screen.getByLabelText('Interest portion (whole INR)')).toHaveValue('250')
    await user.clear(screen.getByLabelText('Principal portion (whole INR)'))
    await user.type(screen.getByLabelText('Principal portion (whole INR)'), '10150')
    expect(screen.getByRole('alert')).toHaveTextContent('Interest ₹250 + principal ₹10,150 must equal total payment ₹10,250.')
    expect(screen.getByRole('button', { name: 'Save payment' })).toBeDisabled()
    await user.clear(screen.getByLabelText('Interest portion (whole INR)'))
    await user.type(screen.getByLabelText('Interest portion (whole INR)'), '100')
    const preview = screen.getByRole('region', { name: 'Payment allocation preview' })
    expect(preview).toHaveTextContent('Interest payment\u20b9100')
    expect(preview).toHaveTextContent('Principal payment\u20b910,150')
    expect(screen.queryByText(/The two portions always add up/)).not.toBeInTheDocument()
    expect(preview).not.toHaveTextContent('Preview for the selected payment date. Nothing is saved yet.')
    await user.click(screen.getByRole('button', { name: 'Save payment' }))
    const saved = onSave.mock.calls[0][0]
    expect(saved.payments[0].interest_override_paise).toBe(10000)
    expect(calculateLoan(saved, '2026-01-25')).toMatchObject({ principal: 3985000n, interest: 15000n })
    await user.click(screen.getByLabelText('Adjust interest / principal split'))
    expect(preview).toHaveTextContent('Interest payment\u20b9250')
    await user.click(screen.getByRole('button', { name: 'Save payment' }))
    expect(onSave.mock.calls[1][0].payments[0].interest_override_paise).toBeUndefined()
  })

  it('rejects manual interest above accrued interest and permits zero-interest allocation', async () => {
    render(<LoanEntryForm loan={exampleLoan()} kind="payment" onSave={vi.fn()} onBusy={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('Payment date'), { target: { value: '2026-01-25' } })
    fireEvent.change(screen.getByLabelText('Total payment (whole INR)'), { target: { value: '1000' } })
    await userEvent.click(screen.getByLabelText('Adjust interest / principal split'))
    fireEvent.change(screen.getByLabelText('Interest portion (whole INR)'), { target: { value: '300' } })
    fireEvent.change(screen.getByLabelText('Principal portion (whole INR)'), { target: { value: '700' } })
    expect(screen.getByRole('alert')).toHaveTextContent('exceeds accrued interest')
    expect(screen.queryByRole('region', { name: 'Payment allocation preview' })).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Interest portion (whole INR)'), { target: { value: '0' } })
    fireEvent.change(screen.getByLabelText('Principal portion (whole INR)'), { target: { value: '1000' } })
    expect(screen.getByRole('region', { name: 'Payment allocation preview' })).toHaveTextContent('Principal payment\u20b91,000')
  })

  it.each(['lent', 'borrowed'] as const)('previews mid-month interest and principal before saving a %s repayment', async (direction) => {
    const loan = exampleLoan({ direction })
    const onSave = vi.fn().mockResolvedValue(undefined)
    render(<LoanEntryForm loan={loan} kind="payment" onSave={onSave} onBusy={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('Payment date'), { target: { value: '2026-01-25' } })
    fireEvent.change(screen.getByLabelText('Total payment (whole INR)'), { target: { value: '10250' } })
    const preview = screen.getByRole('region', { name: 'Payment allocation preview' })
    expect(preview).toHaveTextContent('Interest payment\u20b9250')
    expect(preview).toHaveTextContent('Principal payment\u20b910,000')
    expect(preview).toHaveTextContent('Remaining amount to close\u20b940,000')
    expect(onSave).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Save payment' }))
    const saved = onSave.mock.calls[0][0]
    expect(calculateLoan(saved, '2026-01-25').allocations[0]).toMatchObject({
      interest_paise: 25000n, principal_paise: 1000000n, remaining_paise: 4000000n,
    })
  })

  it('updates the preview when amount or date changes, including interest-only and full payoff', () => {
    render(<LoanEntryForm loan={exampleLoan()} kind="payment" onSave={vi.fn()} onBusy={vi.fn()} />)
    const date = screen.getByLabelText('Payment date')
    const amount = screen.getByLabelText('Total payment (whole INR)')
    fireEvent.change(date, { target: { value: '2026-01-25' } })
    fireEvent.change(amount, { target: { value: '100' } })
    const preview = () => screen.getByRole('region', { name: 'Payment allocation preview' })
    expect(preview()).toHaveTextContent('Interest payment\u20b9100')
    expect(preview()).toHaveTextContent('Principal payment\u20b90')
    expect(preview()).toHaveTextContent('Remaining amount to close\u20b950,150')
    fireEvent.change(date, { target: { value: '2026-02-10' } })
    expect(preview()).toHaveTextContent('Remaining amount to close\u20b950,400')
    fireEvent.change(amount, { target: { value: '50500' } })
    expect(preview()).toHaveTextContent('Interest payment\u20b9500')
    expect(preview()).toHaveTextContent('Principal payment\u20b950,000')
    expect(preview()).toHaveTextContent('Remaining amount to close\u20b90')
    fireEvent.change(amount, { target: { value: '' } })
    expect(screen.queryByRole('region', { name: 'Payment allocation preview' })).not.toBeInTheDocument()
  })

  it('replaces an edited payment rather than counting it twice, preserving same-day order', () => {
    const first = payment('first', '2026-02-10', 100)
    const second = payment('second', '2026-02-10', 10000)
    render(<LoanEntryForm loan={exampleLoan({ payments: [first, second] })} kind="payment"
      entry={second} onSave={vi.fn()} onBusy={vi.fn()} />)
    const preview = screen.getByRole('region', { name: 'Payment allocation preview' })
    expect(preview).toHaveTextContent('Interest payment\u20b9400')
    expect(preview).toHaveTextContent('Principal payment\u20b99,600')
    expect(preview).toHaveTextContent('Remaining amount to close\u20b940,400')
  })

  it('shows invalid payment errors instead of a misleading split', () => {
    render(<LoanEntryForm loan={exampleLoan()} kind="payment" onSave={vi.fn()} onBusy={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('Payment date'), { target: { value: '2026-01-10' } })
    const amount = screen.getByLabelText('Total payment (whole INR)')
    for (const value of ['50001', '0.49']) {
      fireEvent.change(amount, { target: { value } })
      expect(screen.queryByRole('region', { name: 'Payment allocation preview' })).not.toBeInTheDocument()
      expect(screen.getByRole('alert')).toHaveTextContent('Cannot preview')
    }
  })

  it('validates later history when previewing a backdated payment', () => {
    render(<LoanEntryForm loan={exampleLoan({ payments: [payment('later', '2026-02-10', 50500)] })}
      kind="payment" onSave={vi.fn()} onBusy={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('Payment date'), { target: { value: '2026-01-25' } })
    fireEvent.change(screen.getByLabelText('Total payment (whole INR)'), { target: { value: '10000' } })
    expect(screen.getByRole('alert')).toHaveTextContent('exceeds the closing amount')
    expect(screen.queryByRole('region', { name: 'Payment allocation preview' })).not.toBeInTheDocument()
  })

  it('does not describe an agreed future commitment as an actual payment allocation', () => {
    render(<LoanEntryForm loan={exampleLoan()} kind="commitment" onSave={vi.fn()} onBusy={vi.fn()} />)
    fireEvent.change(screen.getByLabelText('Agreed total amount (whole INR)'), { target: { value: '10000' } })
    expect(screen.queryByRole('region', { name: 'Payment allocation preview' })).not.toBeInTheDocument()
    expect(within(screen.getByRole('status')).getByText(/Estimated closing amount/)).toBeInTheDocument()
  })
})
