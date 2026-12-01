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

const orderKey = (resource: string) => `webconsole.columnOrder.${resource}`

export function loadOrder(resource: string): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(orderKey(resource)) ?? '[]')
    return Array.isArray(value) ? value : []
  } catch { return [] }
}

export function saveOrder(resource: string, order: string[]) {
  try {
    if (order.length) localStorage.setItem(orderKey(resource), JSON.stringify(order))
    else localStorage.removeItem(orderKey(resource))
  } catch { /* private mode */ }
}

/**
 * The stored order completed with the titles it does not know, each placed after
 * its default neighbor. Stored columns that are not on screen now are kept.
 */
export function mergeOrder(order: string[], titles: string[]): string[] {
  const result = [...order]
  titles.forEach((title, i) => {
    if (!result.includes(title)) result.splice(i ? result.indexOf(titles[i - 1]) + 1 : 0, 0, title)
  })
  return result
}

/** The moved column takes the place of the target. */
export function moveColumn(order: string[], from: string, to: string): string[] {
  const at = order.indexOf(to)
  if (from === to || at < 0 || !order.includes(from)) return order
  const result = order.filter((t) => t !== from)
  result.splice(at, 0, from)
  return result
}

/** Widths in pixels of the columns the user has resized. */
export type ColumnWidths = Record<string, number>

const widthKey = (resource: string) => `webconsole.columnWidths.${resource}`

export function loadWidths(resource: string): ColumnWidths {
  try {
    const value = JSON.parse(localStorage.getItem(widthKey(resource)) ?? '{}')
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  } catch { return {} }
}

export function saveWidths(resource: string, widths: ColumnWidths) {
  try {
    if (Object.keys(widths).length) localStorage.setItem(widthKey(resource), JSON.stringify(widths))
    else localStorage.removeItem(widthKey(resource))
  } catch { /* private mode */ }
}
