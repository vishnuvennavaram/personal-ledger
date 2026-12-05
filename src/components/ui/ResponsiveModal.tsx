import { useEffect, useId, useRef, type ReactNode } from 'react'
import { useOutsideDismiss } from '../../lib/useOutsideDismiss'

export function ResponsiveModal({ title, children, busy, onCancel, className = '' }: {
  title: string
  children: ReactNode
  busy: boolean
  onCancel: () => void
  className?: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useOutsideDismiss(ref, onCancel, busy)
  useEffect(() => { ref.current?.showModal() }, [])

  return (
    <dialog ref={ref} className={`editor-dialog responsive-modal ${className}`} aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); event.stopPropagation(); if (!busy) onCancel() }}>
      <div className="section-heading">
        <h2 id={titleId}>{title}</h2>
        <button className="text-button" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
      {children}
    </dialog>
  )
}
