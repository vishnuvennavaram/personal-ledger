import type { ReactNode } from 'react'
import './record-tile.css'

export function RecordTile({ title, subtitle, amountLabel, amount, metadata, details, actions, selected = false,
  onSelect, leadingAction, className = '' }: {
  title: string
  subtitle?: string
  amountLabel: string
  amount: string
  metadata: ReactNode
  details?: ReactNode
  actions: ReactNode
  selected?: boolean
  onSelect?: () => void
  leadingAction?: ReactNode
  className?: string
}) {
  return <article className={`record-tile ${selected ? 'selected' : ''} ${className}`} aria-label={title}>
    <div className="record-tile-header">
      <div className="record-tile-title-group">
        {leadingAction}
        <div className="record-tile-heading">
          {onSelect ? <button className="record-tile-title" aria-label={`Select ${title}${subtitle ? `, ${subtitle}` : ''}`}
            aria-pressed={selected} onClick={onSelect}>
            <strong>{title}</strong>
          </button> : <h2>{title}</h2>}
          {subtitle && <span className="record-tile-subtitle">{subtitle}</span>}
        </div>
      </div>
      <div className="record-tile-actions">{actions}</div>
    </div>
    <div className="record-tile-metadata">{metadata}</div>
    <div className="record-tile-amount">
      <span>{amountLabel}</span>
      <strong>{amount}</strong>
    </div>
    {details && <div className="record-tile-details">{details}</div>}
  </article>
}
