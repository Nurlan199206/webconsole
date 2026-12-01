export const MAX_CHARS = 1_000_000
/** Every line is an element of the page: very many short lines would freeze it. */
export const MAX_LINES = 10_000

export interface LogView {
  /** number of lines dropped before lines[0], so that every line keeps its number */
  first: number
  lines: string[]
}

export const emptyLog: LogView = { first: 0, lines: [] }

/** Collects a log stream into lines, keeping only the newest ones. */
export function logBuffer(maxLines = MAX_LINES, maxChars = MAX_CHARS) {
  let lines: string[] = []
  let first = 0
  let chars = 0
  let rest = '' // the last line, not yet ended by a newline

  return {
    add(chunk: string) {
      const parts = (rest + chunk).split('\n')
      rest = parts.pop()!.slice(-maxChars)
      for (const line of parts) {
        lines.push(line)
        chars += line.length + 1
      }
      let drop = Math.max(0, lines.length - maxLines)
      for (let i = 0; i < drop; i++) chars -= lines[i].length + 1
      while (chars > maxChars && drop < lines.length - 1) chars -= lines[drop++].length + 1
      if (drop) {
        lines = lines.slice(drop)
        first += drop
      }
    },
    view: (): LogView => ({ first, lines: rest ? [...lines, rest] : lines.slice() }),
  }
}
