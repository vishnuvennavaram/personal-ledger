export function spreadsheetCell(value: string, separator: ',' | '\t' = ','): string {
  const safe = /^\s*[=+\-@]/.test(value) ? `'${value}` : value
  return separator === ',' ? `"${safe.replaceAll('"', '""')}"` : safe.replace(/[\t\r\n]+/g, ' ')
}
