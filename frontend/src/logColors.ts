const STORAGE = 'webconsole.logColors'

export interface LogColors { name: string; background: string; text: string }

/** Background and text pairs of the log view; the first one is the default. */
export const logPalettes: LogColors[] = [
  { name: 'White on black', background: '#000000', text: '#ffffff' },
  { name: 'Black on white', background: '#ffffff', text: '#000000' },
  { name: 'Green on black', background: '#000000', text: '#4af626' },
  { name: 'Amber on black', background: '#000000', text: '#ffb000' },
  { name: 'Light on navy', background: '#0d1b2a', text: '#e0e1dd' },
  { name: 'Dark on cream', background: '#fdf6e3', text: '#3c3836' },
]

export function loadLogColors(): LogColors {
  try {
    const name = localStorage.getItem(STORAGE)
    return logPalettes.find((p) => p.name === name) ?? logPalettes[0]
  } catch { return logPalettes[0] }
}

export function saveLogColors(colors: LogColors) {
  try { localStorage.setItem(STORAGE, colors.name) } catch { /* private mode */ }
}
