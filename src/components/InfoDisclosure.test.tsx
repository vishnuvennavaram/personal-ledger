import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { InfoDisclosure } from './InfoDisclosure'
import { LoanDialog } from '../features/loans/LoanForms'

describe('outside popup dismissal', () => {
  it('closes information on outside click, but not inside', async () => {
    const user = userEvent.setup()
    render(<><InfoDisclosure className="compact-info"><summary>Information</summary><p>Popup content</p></InfoDisclosure><button>Outside</button></>)
    const summary = screen.getByText('Information')
    await user.click(summary)
    expect(summary.closest('details')).toHaveAttribute('open')
    await user.click(screen.getByText('Popup content'))
    expect(summary.closest('details')).toHaveAttribute('open')
    await user.click(screen.getByRole('button', { name: 'Outside' }))
    expect(summary.closest('details')).not.toHaveAttribute('open')
  })

  it('dismisses modal backdrops but not content or clicks during a save', async () => {
    const dismiss = vi.fn()
    const user = userEvent.setup()
    const { rerender } = render(<LoanDialog title="Test popup" busy={false} onCancel={dismiss}><button>Inside</button></LoanDialog>)
    await user.click(screen.getByRole('button', { name: 'Inside' }))
    expect(dismiss).not.toHaveBeenCalled()
    await user.click(screen.getByRole('dialog'))
    expect(dismiss).toHaveBeenCalledTimes(1)
    rerender(<LoanDialog title="Test popup" busy onCancel={dismiss}><button>Inside</button></LoanDialog>)
    await user.click(screen.getByRole('dialog'))
    expect(dismiss).toHaveBeenCalledTimes(1)
  })

  it('does not dismiss after dragging from inside to outside', () => {
    const dismiss = vi.fn()
    render(<LoanDialog title="Test popup" busy={false} onCancel={dismiss}><button>Inside</button></LoanDialog>)
    fireEvent.pointerDown(screen.getByRole('button', { name: 'Inside' }), { button: 0 })
    fireEvent.click(screen.getByRole('dialog'))
    expect(dismiss).not.toHaveBeenCalled()
  })
})
