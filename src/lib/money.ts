const rupees = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

export function groupAmount(value: string): string {
  if (!/^\d+(?:\.\d*)?$/.test(value)) return value
  const [whole, fraction] = value.split('.')
  return `${new Intl.NumberFormat('en-IN').format(BigInt(whole))}${fraction === undefined ? '' : `.${fraction}`}`
}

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

export function formatMoney(paise: number | bigint, wholeRupees = false): string {
  const value = BigInt(paise)
  const magnitude = value < 0n ? -value : value
  const formatted = rupees.formatToParts(magnitude / 100n)
    .map((part) => wholeRupees && (part.type === 'fraction' || part.type === 'decimal') ? '' : part.type === 'fraction'
      ? String(magnitude % 100n).padStart(2, '0')
      : part.value)
    .join('')
  return `${value < 0n ? '-' : ''}${formatted}`
}

export function formatLoanMoney(paise: number | bigint): string {
  return formatMoney(paise, true)
}

export function formatCompactMoney(paise: bigint): string {
  const magnitude = paise < 0n ? -paise : paise
  const units = [
    { amount: 1000000000n, suffix: 'Cr' },
    { amount: 10000000n, suffix: 'L' },
    { amount: 100000n, suffix: 'k' },
  ]
  const unit = units.find((item) => magnitude >= item.amount)
  const divisor = unit?.amount ?? 100n
  const hundredths = (magnitude * 100n + divisor / 2n) / divisor
  const fraction = String(hundredths % 100n).padStart(2, '0').replace(/0+$/, '')
  return `${paise < 0n ? '-' : ''}${hundredths / 100n}${fraction ? `.${fraction}` : ''}${unit?.suffix ?? ''}`
}

export function formatCompactRupees(paise: number | bigint): string {
  const value = BigInt(paise)
  const magnitude = value < 0n ? -value : value
  const prefix = value < 0n ? '-₹' : '₹'
  const units = [
    { amount: 10000000n * 100n, suffix: 'Cr' },
    { amount: 100000n * 100n, suffix: 'L' },
    { amount: 1000n * 100n, suffix: 'K' },
  ]
  const unit = units.find((item) => magnitude >= item.amount)
  if (!unit) {
    const rupees = (magnitude + 50n) / 100n
    return `${prefix}${new Intl.NumberFormat('en-IN').format(rupees)}`
  }
  const tenths = (magnitude * 10n + unit.amount / 2n) / unit.amount
  const fraction = tenths % 10n
  return `${prefix}${new Intl.NumberFormat('en-IN').format(tenths / 10n)}${fraction ? `.${fraction}` : ''}${unit.suffix}`
}
