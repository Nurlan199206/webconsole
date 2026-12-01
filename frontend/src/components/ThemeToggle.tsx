import { useState } from 'react'
import { initialTheme, saveTheme } from '../theme'

const icons = {
  // sun and moon
  light: 'M12 8a4 4 0 100 8 4 4 0 000-8zM12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  dark: 'M20 14.5A8.5 8.5 0 019.5 4a8.5 8.5 0 1010.5 10.5z',
}

export default function ThemeToggle({ className = '' }: { className?: string }) {
  const [theme, setTheme] = useState(initialTheme)
  const next = theme === 'dark' ? 'light' : 'dark'
  const title = `Switch to ${next} theme`
  return (
    <button type="button" className={`btn-icon theme-toggle ${className}`} title={title} aria-label={title}
      onClick={() => { saveTheme(next); setTheme(next) }}>
      <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d={icons[next]} />
      </svg>
    </button>
  )
}
