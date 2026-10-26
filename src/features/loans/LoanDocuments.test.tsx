import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { loanDocumentRepository } from '../../lib/db'
import { LoanDocuments } from './LoanDocuments'

describe('loan documents interface', () => {
  it('attaches files, offers view/download, and confirms removal', async () => {
    const file = new File(['pdf'], 'agreement.pdf', { type: 'application/pdf' })
    const record = { id: 'doc', loanId: 'loan', name: file.name, createdAt: '2026-10-25T00:00:00Z', file }
    vi.spyOn(loanDocumentRepository, 'list').mockResolvedValue([])
    vi.spyOn(loanDocumentRepository, 'add').mockResolvedValue(record)
    const remove = vi.spyOn(loanDocumentRepository, 'remove').mockResolvedValue()
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:document')
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    const user = userEvent.setup()
    const view = render(<LoanDocuments loanId="loan" />)
    expect(screen.getByRole('heading', { name: 'Documents', level: 4 })).toBeInTheDocument()
    await screen.findByText('No documents attached.')
    await user.upload(screen.getByLabelText('Upload document'), file)
    expect(await screen.findByRole('link', { name: 'View agreement.pdf' })).toHaveAttribute('rel', 'noopener noreferrer')
    expect(screen.getByRole('link', { name: 'Download agreement.pdf' })).toHaveAttribute('download', file.name)
    await user.click(screen.getByRole('button', { name: 'Remove document agreement.pdf' }))
    expect(remove).not.toHaveBeenCalled()
    await user.click(within(screen.getByRole('dialog', { name: 'Remove document?' }))
      .getByRole('button', { name: 'Cancel' }))
    expect(remove).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Remove document agreement.pdf' }))
    await user.click(within(screen.getByRole('dialog', { name: 'Remove document?' }))
      .getByRole('button', { name: 'Confirm remove' }))
    await waitFor(() => expect(screen.queryByText(file.name)).not.toBeInTheDocument())
    view.unmount()
    expect(revoke).toHaveBeenCalledWith('blob:document')
  })
  it('surfaces storage load and upload failures explicitly', async () => {
    vi.spyOn(loanDocumentRepository, 'list').mockRejectedValueOnce(new Error('Storage unavailable')).mockResolvedValue([])
    vi.spyOn(loanDocumentRepository, 'add').mockRejectedValueOnce(new Error('Quota exceeded'))
    const user = userEvent.setup()
    render(<LoanDocuments loanId="loan" />)
    expect(await screen.findByRole('alert')).toHaveTextContent('Storage unavailable')
    await user.click(screen.getByRole('button', { name: 'Retry loading' }))
    await screen.findByText('No documents attached.')
    await user.upload(screen.getByLabelText('Upload document'), new File(['pdf'], 'a.pdf', { type: 'application/pdf' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Quota exceeded')
  })
})
