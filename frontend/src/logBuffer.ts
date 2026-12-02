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

// The kubelet writes the time zone of the node: Z or an offset such as +05:00.
const STAMP = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d+))?(Z|[+-]\d\d:\d\d) /
/** Text that sorts like the moment it names: in UTC, whatever the zone and the number of fractional digits. */
const stampKey = (m: RegExpExecArray) => {
  const utc = new Date(`${m[1]}${m[3]}`).toISOString().slice(0, 19)
  return `${utc}.${(m[2] ?? '').padEnd(9, '0')}`
}
// What the kubelet writes into the stream when it loses the log file, e.g. after a restart or a rotation.
const KUBELET_FAILURE = /^(failed to watch file|unable to retrieve container logs|failed to open log file)/

/**
 * Reads a log requested with timestamps=true: removes the stamp of each line and remembers the newest.
 * After a reconnect the lines already shown (up to that stamp) are dropped, so none is repeated.
 */
export function stampReader() {
  let carry = ''
  let last = ''
  let lastRaw = ''
  // how many shown lines carry the stamp `last`: a burst (a stack trace) is written with one stamp
  let lastCount = 0
  // After a reconnect the log is sent again from `last`: what was shown is skipped, once.
  // While the log runs, nothing is ever dropped: a line is lost only if it was really shown.
  let replay = false
  let seen = 0
  return {
    /** the stamp to continue from, as the API wants it */
    get since() { return lastRaw },
    /** whether the text has a line newer than the last one shown: a stream that is silent but should not be */
    hasNewer(text: string): boolean {
      return text.split('\n').some((part) => {
        const m = STAMP.exec(part)
        return !!m && stampKey(m) > last
      })
    },
    /** a new connection: a half line of the old one will never be completed */
    reset() { carry = ''; replay = last !== ''; seen = 0 },
    feed(chunk: string): string {
      const parts = (carry + chunk).split('\n')
      carry = parts.pop()!
      let out = ''
      for (const part of parts) {
        const m = STAMP.exec(part)
        if (!m) {
          // an empty line has no stamp, so it is not the log's: it keeps the connection alive
          if (part && !KUBELET_FAILURE.test(part)) out += `${part}\n`
          continue
        }
        const key = stampKey(m)
        if (replay) {
          if (key < last) continue
          if (key === last && ++seen <= lastCount) continue
          if (key > last) replay = false
        }
        if (key > last) {
          last = key
          lastRaw = part.slice(0, part.indexOf(' '))
          lastCount = 1
        } else if (key === last) lastCount++
        out += `${part.slice(m[0].length)}\n`
      }
      return out
    },
  }
}
