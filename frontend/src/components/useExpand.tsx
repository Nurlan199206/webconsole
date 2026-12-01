import { useEffect, useState } from 'react'

/**
 * Stretches a panel over the whole window. A CSS overlay rather than the
 * Fullscreen API: the browser would take Escape, which the terminal needs.
 * The panel is not remounted, so the shell session and the log stream go on.
 */
export function useExpand(closeOnEscape: boolean) {
  const [expanded, setExpanded] = useState(false)
  useEffect(() => {
    if (!expanded || !closeOnEscape) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setExpanded(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [expanded, closeOnEscape])

  const button = (
    <button type="button" className="btn btn-with-icon" aria-pressed={expanded} onClick={() => setExpanded(!expanded)}>
      <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
        <path d={expanded ? 'M6 1.5V6H1.5M10 1.5V6h4.5M6 14.5V10H1.5M10 14.5V10h4.5' : 'M1.5 6V1.5H6M14.5 6V1.5H10M1.5 10v4.5H6M14.5 10v4.5H10'} />
      </svg>
      {expanded ? 'Collapse' : 'Expand'}
    </button>
  )
  return { className: expanded ? 'card expanded' : 'card', button }
}
