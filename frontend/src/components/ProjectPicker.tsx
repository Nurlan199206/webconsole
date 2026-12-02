import { useEffect, useRef, useState } from 'react'

interface Props {
  value: string
  names: string[]
  favorites: string[]
  onSelect: (ns: string) => void
  onToggleFavorite: (ns: string) => void
}

/** Project dropdown as in the OpenShift console: search, Favorites, a divider, then all projects, each with a star. */
export default function ProjectPicker({ value, names, favorites, onSelect, onToggleFavorite }: Props) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const outside = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', outside)
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('mousedown', outside); document.removeEventListener('keydown', key) }
  }, [open])

  const q = query.trim().toLowerCase()
  const match = (n: string) => n.toLowerCase().includes(q)
  const favs = favorites.filter((f) => names.includes(f) && match(f))
  const all = [...(value && !names.includes(value) ? [value] : []), ...names].filter(match)
  const showAll = !q || 'all projects'.includes(q)

  const pick = (ns: string) => { onSelect(ns); setOpen(false); setQuery('') }
  const row = (n: string, label = n, star = n !== '') => (
    <div key={n || '__all'} className={`picker-row${n === value ? ' current' : ''}`} role="option" aria-selected={n === value}>
      <button type="button" className="picker-name" onClick={() => pick(n)}>
        {label}{n === value && <span className="picker-check" aria-hidden>✓</span>}
      </button>
      {star && (
        <button type="button" className={`picker-star${favorites.includes(n) ? ' on' : ''}`}
          aria-label={favorites.includes(n) ? `Remove ${n} from favorites` : `Add ${n} to favorites`}
          aria-pressed={favorites.includes(n)} onClick={() => onToggleFavorite(n)}>
          {favorites.includes(n) ? '★' : '☆'}
        </button>
      )}
    </div>
  )

  return (
    <div className="picker" ref={root}>
      <button type="button" className="picker-toggle" aria-expanded={open} aria-haspopup="listbox" onClick={() => setOpen(!open)}>
        {value || 'All Projects'} <span aria-hidden>▾</span>
      </button>
      {open && (
        <div className="picker-menu">
          <input autoFocus type="search" placeholder="Select project…" value={query} onChange={(e) => setQuery(e.target.value)} />
          <div className="picker-scroll" role="listbox">
            {favs.length > 0 && (
              <>
                <div className="picker-heading">Favorites</div>
                {favs.map((n) => row(n))}
                <hr />
              </>
            )}
            <div className="picker-heading">Projects</div>
            {showAll && row('', 'All Projects')}
            {all.map((n) => row(n))}
            {!showAll && all.length === 0 && <div className="picker-empty">No projects found</div>}
          </div>
        </div>
      )}
    </div>
  )
}
