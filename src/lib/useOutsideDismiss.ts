import { useEffect } from 'react'
import type { RefObject } from 'react'

export function useOutsideDismiss<T extends HTMLElement>(
  ref: RefObject<T | null>, onDismiss: () => void, disabled = false,
) {
  useEffect(() => {
    let startedOutside = false
    function outside(event: MouseEvent) {
      const element = ref.current
      if (!element || !(event.target instanceof Node)) return false
      if (event.target !== element) return !element.contains(event.target)
      if (!(element instanceof HTMLDialogElement)) return false
      const bounds = element.getBoundingClientRect()
      return event.clientX < bounds.left || event.clientX >= bounds.right
        || event.clientY < bounds.top || event.clientY >= bounds.bottom
    }
    function pointerDown(event: PointerEvent) {
      startedOutside = event.button === 0 && outside(event)
    }
    function click(event: MouseEvent) {
      if (startedOutside && outside(event) && !disabled) onDismiss()
      startedOutside = false
    }
    document.addEventListener('pointerdown', pointerDown, true)
    document.addEventListener('click', click, true)
    return () => {
      document.removeEventListener('pointerdown', pointerDown, true)
      document.removeEventListener('click', click, true)
    }
  }, [ref, onDismiss, disabled])
}
