const STORAGE = 'webconsole.buttonColor'

export const presets = [
  { name: 'Blue', value: '#1f6fd0' },
  { name: 'Green', value: '#2e7d32' },
  { name: 'Teal', value: '#00796b' },
  { name: 'Purple', value: '#6f42c1' },
  { name: 'Pink', value: '#c2185b' },
  { name: 'Orange', value: '#ef6c00' },
  { name: 'Yellow', value: '#f4b400' },
  { name: 'Graphite', value: '#455a64' },
]

const isColor = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** Black or white, whichever has the higher contrast on the given color. */
export function textOn(hex: string): '#000000' | '#ffffff' {
  const l = luminance(hex)
  return (l + 0.05) / 0.05 > 1.05 / (l + 0.05) ? '#000000' : '#ffffff'
}

/** null means the default color of the theme. */
export function storedColor(): string | null {
  try {
    const value = localStorage.getItem(STORAGE)
    return isColor(value) ? value : null
  } catch { return null }
}

export function applyColor(color: string | null) {
  const style = document.documentElement.style
  if (color && isColor(color)) {
    style.setProperty('--button', color)
    style.setProperty('--on-button', textOn(color))
  } else {
    style.removeProperty('--button')
    style.removeProperty('--on-button')
  }
}

export function saveColor(color: string | null) {
  applyColor(color)
  try {
    if (color) localStorage.setItem(STORAGE, color)
    else localStorage.removeItem(STORAGE)
  } catch { /* private mode */ }
}
