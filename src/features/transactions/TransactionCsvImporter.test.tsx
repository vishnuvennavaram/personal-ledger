import { fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { exampleTransaction } from '../../test/fixtures'
import { TransactionCsvImporter } from './TransactionCsvImporter'

const csv = [
  'Date,Description,Category,Type,Amount (INR)',
  '2026-03-01,"Cafe, lunch",Food,expense,123.45',
  '2026-03-02,Salary,Salary,income,"1,23,456.78"',
].join('\r\n')

describe('transaction CSV import dialog', () => {
  it('previews mapped rows and imports only after confirmation', async () => {
    const user = userEvent.setup()
    const onImport = vi.fn(async () => {})
    render(<TransactionCsvImporter existing={[]} onImport={onImport} onCancel={() => {}} />)

    await user.upload(screen.getByLabelText('Choose CSV file'), new File([csv], 'bank-export.csv', { type: 'text/csv' }))
    expect(await screen.findByRole('status')).toHaveTextContent('2 ready · 0 duplicates skipped · 0 invalid rows skipped')
    expect(screen.getByRole('region', { name: 'CSV transaction preview' })).toHaveTextContent('Cafe, lunch')
    expect(onImport).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Import 2 transactions' }))
    expect(await screen.findByRole('dialog', { name: 'Import transactions' })).toBeInTheDocument()
    expect(onImport).toHaveBeenCalledWith([
      {
        transaction_date: '2026-03-01', description: 'Cafe, lunch', category: 'Food',
        type: 'expense', amount_paise: 12345,
      },
      {
        transaction_date: '2026-03-02', description: 'Salary', category: 'Salary',
        type: 'income', amount_paise: 12345678,
      },
    ])
  })

  it('labels duplicate and linked-investment rows and disables an empty import', async () => {
    render(<TransactionCsvImporter
      existing={[exampleTransaction({
        transaction_date: '2026-03-01', description: 'Cafe, lunch', category: 'Food',
        type: 'expense', amount_paise: 12345,
      })]}
      onImport={async () => {}}
      onCancel={() => {}}
    />)
    const investmentCsv = [
      'Date,Description,Category,Type,Amount (INR)',
      '2026-03-01,"Cafe, lunch",Food,expense,123.45',
      '2026-03-03,Fund purchase,Investments,investment,50',
    ].join('\n')
    fireEvent.change(screen.getByLabelText('Choose CSV file'), {
      target: { files: [new File([investmentCsv], 'bank-export.csv', { type: 'text/csv' })] },
    })

    expect(await screen.findByRole('status')).toHaveTextContent('0 ready · 1 duplicates skipped · 1 invalid rows skipped')
    expect(screen.getByRole('region', { name: 'CSV transaction preview' })).toHaveTextContent('Duplicate')
    expect(screen.getByRole('region', { name: 'CSV transaction preview' })).toHaveTextContent('Investments must be recorded')
    expect(screen.getByRole('button', { name: 'Import 0 transactions' })).toBeDisabled()
  })
})
