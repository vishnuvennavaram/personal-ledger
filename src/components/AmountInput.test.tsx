import { useState } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it } from 'vitest'
import { AmountInput } from './AmountInput'

it('groups on blur and keeps plain exact digits while editing', async () => {
  function Form() {
    const [value, setValue] = useState('100000.25')
    return <><AmountInput aria-label="Amount" value={value} onChange={(event) => setValue(event.target.value)} /><button>Done</button></>
  }
  const user = userEvent.setup()
  render(<Form />)
  const input = screen.getByRole('textbox')
  expect(input).toHaveValue('1,00,000.25')
  await user.click(input)
  expect(input).toHaveValue('100000.25')
  await user.clear(input)
  await user.type(input, '25000')
  expect(input).toHaveValue('25000')
  await user.click(screen.getByRole('button'))
  expect(input).toHaveValue('25,000')
})
