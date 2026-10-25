const rupees = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

export function parseAmount(value: string): number {
  const trimmed = value.trim()
  if (!/^\d+(?:\.\d{1,2})?$/.test(trimmed) || trimmed.length > 20) {
    throw new Error('Enter a positive rupee amount with at most two decimal places, without commas.')
  }
  const [whole, fraction = ''] = trimmed.split('.')
  const paise = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'))
  if (paise <= 0n || paise > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(`Amount must be greater than zero and no more than ${formatMoney(Number.MAX_SAFE_INTEGER)}.`)
  }
  return Number(paise)
}

export function amountForInput(paise: number): string {
  const value = BigInt(paise)
  return `${value / 100n}.${String(value % 100n).padStart(2, '0')}`
}

export function formatMoney(paise: number | bigint): string {
  const value = BigInt(paise)
  const magnitude = value < 0n ? -value : value
  const formatted = rupees.formatToParts(magnitude / 100n)
    .map((part) => part.type === 'fraction'
      ? String(magnitude % 100n).padStart(2, '0')
      : part.value)
    .join('')
  return `${value < 0n ? '-' : ''}${formatted}`
}
