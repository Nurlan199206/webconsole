export type Theme = 'light' | 'dark'

const STORAGE = 'webconsole.theme'

/** The stored choice, otherwise the operating system preference. */
export function initialTheme(): Theme {
  try {
    const stored = localStorage.getItem(STORAGE)
    if (stored === 'light' || stored === 'dark') return stored
  } catch { /* private mode */ }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

export const applyTheme = (theme: Theme) => { document.documentElement.dataset.theme = theme }

export function saveTheme(theme: Theme) {
  applyTheme(theme)
  try { localStorage.setItem(STORAGE, theme) } catch { /* private mode */ }
}
