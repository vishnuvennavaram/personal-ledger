import type { ReactNode } from 'react'
import './record-tile.css'

export function RecordTile({ title, subtitle, amountLabel, amount, metadata, details, actions, selected = false,
  onSelect, leadingAction, amountAction, className = '' }: {
  title: string
  subtitle?: string
  amountLabel: string
  amount: string
  metadata: ReactNode
  details?: ReactNode
  actions?: ReactNode
  selected?: boolean
  onSelect?: () => void
  leadingAction?: ReactNode
  amountAction?: ReactNode
  className?: string
}) {
  return <article className={`record-tile ${selected ? 'selected' : ''} ${className}`} aria-label={title}>
    <div className="record-tile-header">
      <div className="record-tile-title-group">
        {leadingAction}
        <div className="record-tile-heading">
          {onSelect ? <button className="record-tile-title" aria-label={`View details for ${title}${subtitle ? `, ${subtitle}` : ''}`}
            aria-pressed={selected} onClick={onSelect}>
            <strong>{title}</strong>
            <span className="record-tile-open-hint" aria-hidden="true">
              <svg viewBox="0 0 20 20"><path d="M6 14 14 6M7 6h7v7" /></svg>
            </span>
          </button> : <h2>{title}</h2>}
          {subtitle && <span className="record-tile-subtitle">{subtitle}</span>}
        </div>
      </div>
      {actions && <div className="record-tile-actions">{actions}</div>}
    </div>
    <div className="record-tile-metadata">{metadata}</div>
    <div className={`record-tile-amount ${amountAction ? 'has-action' : ''}`}>
      <span>{amountLabel}</span>
      <strong>{amount}</strong>
      {amountAction}
    </div>
    {details && <div className="record-tile-details">{details}</div>}
  </article>
}
