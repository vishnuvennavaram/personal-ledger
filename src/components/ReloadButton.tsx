interface Props {
  label: string
  disabled?: boolean
  onClick: () => void
}

export function ReloadButton({ label, disabled, onClick }: Props) {
  return <button className="secondary reload-button" aria-label={label} title={label}
    disabled={disabled} onClick={onClick}>
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M20 4v5h-5M20 9a8 8 0 0 0-13.7-2.7M4 20v-5h5M4 15a8 8 0 0 0 13.7 2.7" />
    </svg>
  </button>
}
