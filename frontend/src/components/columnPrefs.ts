/** The user's choices only: columns without an entry keep their default. */
export type ColumnPrefs = Record<string, boolean>

const key = (resource: string) => `webconsole.columns.${resource}`

export function loadPrefs(resource: string): ColumnPrefs {
  try {
    const value = JSON.parse(localStorage.getItem(key(resource)) ?? '{}')
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  } catch { return {} }
}

export function savePrefs(resource: string, prefs: ColumnPrefs) {
  try {
    if (Object.keys(prefs).length) localStorage.setItem(key(resource), JSON.stringify(prefs))
    else localStorage.removeItem(key(resource))
  } catch { /* private mode */ }
}

export const isVisible = (prefs: ColumnPrefs, title: string, byDefault: boolean) => prefs[title] ?? byDefault
