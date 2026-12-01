const STORAGE = 'webconsole.logColors'

export interface LogColors { background: string; text: string }

export const defaultLogColors: LogColors = { background: '#000000', text: '#ffffff' }

const color = (value: unknown, fallback: string) => (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback)

export function loadLogColors(): LogColors {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE) ?? '{}')
    return { background: color(value?.background, defaultLogColors.background), text: color(value?.text, defaultLogColors.text) }
  } catch { return defaultLogColors }
}

/** null restores the default colors. */
export function saveLogColors(colors: LogColors | null) {
  try {
    if (colors) localStorage.setItem(STORAGE, JSON.stringify(colors))
    else localStorage.removeItem(STORAGE)
  } catch { /* private mode */ }
}
