export function errorMessage(reason: unknown): string {
  if (typeof reason === 'object' && reason !== null && 'message' in reason
    && typeof reason.message === 'string') {
    return reason.message
  }
  return 'An unexpected storage error occurred.'
}
