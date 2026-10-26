import { useRef } from 'react'
import type { ReactNode } from 'react'
import { useOutsideDismiss } from '../lib/useOutsideDismiss'

export function InfoDisclosure({ className, children }: { className: string; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null)
  useOutsideDismiss(ref, () => ref.current?.removeAttribute('open'))
  return <details ref={ref} className={className}>{children}</details>
}
