import { useState } from 'react'
import type { InputHTMLAttributes } from 'react'
import { groupAmount } from '../lib/money'

export function AmountInput({ value, onFocus, onBlur, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'value'> & { value: string }) {
  const [focused, setFocused] = useState(false)
  return <input {...props} value={focused ? value : groupAmount(value)}
    onFocus={(event) => { setFocused(true); onFocus?.(event) }}
    onBlur={(event) => { setFocused(false); onBlur?.(event) }} />
}
