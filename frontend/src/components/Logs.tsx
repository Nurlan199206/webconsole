import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { k8sRaw } from '../api'
import type { K8sObject } from '../k8s'
import { emptyLog, logBuffer, stampReader, type LogView } from '../logBuffer'
import { loadLogColors, logPalettes, saveLogColors, type LogColors } from '../logColors'
import { ErrorAlert } from './common'
import { containerNames } from './containers'
import { useExpand } from './useExpand'

const REDRAW_MS = 20
// A followed stream silent for this long is compared with the log itself (see the watchdog below).
const STALL_MS = 20_000

export interface Hit { line: number; start: number; end: number }

/** Every place where the query occurs in the lines; `first` is the number of the dropped lines before them. */
export function findHits(lines: string[], first: number, query: string, matchCase: boolean): Hit[] {
  if (!query) return []
  const needle = matchCase ? query : query.toLowerCase()
  const hits: Hit[] = []
  lines.forEach((text, i) => {
    const hay = matchCase ? text : text.toLowerCase()
    for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length)) {
      hits.push({ line: first + i, start: at, end: at + needle.length })
    }
  })
  return hits
}

// A line keeps its number and text, so it is rendered again only when its own hits change.
const LogLine = memo(({ n, text, hits, current }: { n: number; text: string; hits?: Hit[]; current: number }) => {
  if (!hits) return <div className="log-line" data-n={n}><span>{text}</span></div>
  const parts: ReactNode[] = []
  let at = 0
  hits.forEach((h, i) => {
    if (h.start > at) parts.push(text.slice(at, h.start))
    parts.push(<mark key={i} className={i === current ? 'current' : undefined}>{text.slice(h.start, h.end)}</mark>)
    at = h.end
  })
  parts.push(text.slice(at))
  return <div className="log-line" data-n={n}><span>{parts}</span></div>
}, (a, b) => a.n === b.n && a.text === b.text && a.current === b.current && sameHits(a.hits, b.hits))

function sameHits(a?: Hit[], b?: Hit[]) {
  if (a === b) return true
  if (!a || !b || a.length !== b.length) return false
  return a.every((h, i) => h.start === b[i].start && h.end === b[i].end)
}

export default function Logs({ pod }: { pod: K8sObject }) {
  const names = containerNames(pod)
  const [container, setContainer] = useState(names[0])
  const [follow, setFollow] = useState(true)
  const [previous, setPrevious] = useState(false)
  const [wrap, setWrap] = useState(false)
  const [live, setView] = useState(emptyLog)
  // While the user reads above the end, the screen keeps this snapshot: the stream goes on behind it.
  const [frozen, setFrozen] = useState<LogView | null>(null)
  const latest = useRef(live)
  latest.current = live
  const { first, lines } = frozen ?? live
  const [error, setError] = useState<Error>()
  const [ended, setEnded] = useState(false)
  const [reconnecting, setReconnecting] = useState(false)
  const box = useRef<HTMLPreElement>(null)
  const stick = useRef(true)
  // The height at the last scroll event: a scroll caused by new or trimmed lines is not the user's.
  const lastHeight = useRef(0)
  // Resume was pressed: scroll events of the swap between the snapshot and the live lines are not the user's.
  const settling = useRef(false)
  const expand = useExpand(true)
  const [colors, setColors] = useState(loadLogColors)
  const changeColors = (next: LogColors) => { setColors(next); saveLogColors(next) }
  const { name, namespace } = pod.metadata
  const [query, setQuery] = useState('')
  const [matchCase, setMatchCase] = useState(false)
  // the match the user stands on, counted over all matches; null until they move to one
  const [at, setAt] = useState<{ index: number } | null>(null)
  const search = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const ctrl = new AbortController()
    let timer: number | undefined
    setView(emptyLog)
    setError(undefined)
    setEnded(false)
    setReconnecting(false)
    stick.current = true
    setFrozen(null)
    const stamps = stampReader()
    const buffer = logBuffer()
    const waits = (ms: number) => new Promise<void>((resolve) => { window.setTimeout(resolve, ms) })
    ;(async () => {
      // The kubelet drops a followed log when the container restarts or the file rotates: connect again.
      const keepOn = follow && !previous
      let empty = 0
      for (;;) {
        const query = new URLSearchParams({ container, timestamps: 'true', follow: String(keepOn), previous: String(previous) })
        if (stamps.since) query.set('sinceTime', stamps.since)
        else query.set('tailLines', '1000')
        let got = false
        // After a rotation of the log file the kubelet may keep the stream open and send nothing: only
        // a look at the log shows it. Every 10 s of a silent stream, ask for lines newer than the last one.
        const attempt = new AbortController()
        const stop = () => attempt.abort()
        ctrl.signal.addEventListener('abort', stop, { once: true })
        let lastData = Date.now()
        let stuck = false
        let probing = false
        const watchdog = keepOn ? window.setInterval(async () => {
          if (probing || !stamps.since || Date.now() - lastData < STALL_MS) return
          probing = true
          try {
            // a few lines are enough to see that the log has moved on
            const peek = new URLSearchParams({ container, timestamps: 'true', sinceTime: stamps.since, limitBytes: '65536' })
            const text = await (await k8sRaw(`/api/v1/namespaces/${namespace}/pods/${name}/log?${peek}`, { signal: attempt.signal })).text()
            if (stamps.hasNewer(text)) { stuck = true; attempt.abort() }
          } catch { /* only a hint: the stream decides */ }
          probing = false
        }, 10_000) : undefined
        try {
          const res = await k8sRaw(`/api/v1/namespaces/${namespace}/pods/${name}/log?${query}`, { signal: attempt.signal })
          const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
          stamps.reset()
          for (;;) {
            const { value, done } = await reader.read()
            if (done) break
            const text = stamps.feed(value)
            if (!text) continue
            got = true
            lastData = Date.now()
            setReconnecting(false)
            buffer.add(text)
            // A chatty container sends many chunks: redraw a few times a second.
            timer ??= window.setTimeout(() => { timer = undefined; setView(buffer.view()) }, REDRAW_MS)
          }
          clearTimeout(timer)
          timer = undefined
          setView(buffer.view())
        } catch (e) {
          if (ctrl.signal.aborted) return
          const status = (e as { status?: number }).status
          // 4xx will not pass by itself
          if (!stuck && (!keepOn || (status !== undefined && status < 500))) { setError(e as Error); return }
        } finally {
          clearInterval(watchdog)
          ctrl.signal.removeEventListener('abort', stop)
        }
        if (stuck) {
          // the stream was alive but deaf: connect again at once
          clearTimeout(timer)
          timer = undefined
          setView(buffer.view())
          empty = 0
          setReconnecting(true)
          continue
        }
        empty = got ? 0 : empty + 1
        if (!keepOn || empty >= 5) { setReconnecting(false); setEnded(true); return }
        setReconnecting(true)
        await waits(Math.min(1000 * 2 ** empty, 8000))
        if (ctrl.signal.aborted) return
      }
    })()
    return () => { ctrl.abort(); clearTimeout(timer) }
  }, [name, namespace, container, follow, previous])

  const hits = useMemo(() => findHits(lines, first, query, matchCase), [lines, first, query, matchCase])
  const byLine = useMemo(() => {
    const map = new Map<number, Hit[]>()
    for (const h of hits) (map.get(h.line) ?? map.set(h.line, []).get(h.line)!).push(h)
    return map
  }, [hits])
  // The index is kept clear of the new hits that come while following.
  const current = hits.length ? Math.min(at?.index ?? -1, hits.length - 1) : -1
  const currentHit = current >= 0 ? hits[current] : undefined

  // Move to a match: the stream goes on behind a snapshot, so that the match stays where it is.
  const go = (step: 1 | -1) => {
    if (!hits.length) return
    stick.current = false
    setFrozen((f) => f ?? latest.current)
    setAt({ index: current < 0 ? (step === 1 ? 0 : hits.length - 1) : (current + step + hits.length) % hits.length })
  }
  // Only the log scrolls: scrollIntoView would also move the page around it.
  useLayoutEffect(() => {
    const el = box.current
    const mark = el?.querySelector('mark.current')
    if (!el || !mark) return
    const view = el.getBoundingClientRect()
    const spot = mark.getBoundingClientRect()
    el.scrollTop += spot.top - view.top - (view.height - spot.height) / 2
    // the line numbers are sticky on the left: keep the match clear of them
    if (spot.left < view.left + 80 || spot.right > view.right) el.scrollLeft += spot.left - view.left - view.width / 2
    lastHeight.current = el.scrollHeight
  }, [at])
  const searchKeys = (e: KeyboardEvent) => {
    if (e.key === 'Enter') { e.preventDefault(); go(e.shiftKey ? -1 : 1) }
    if (e.key === 'Escape') { setQuery(''); setAt(null) }
  }

  // before the paint, so that the new lines never show above the end
  useLayoutEffect(() => {
    if (stick.current && box.current) box.current.scrollTop = box.current.scrollHeight
    if (box.current) lastHeight.current = box.current.scrollHeight
  }, [lines, frozen])

  const resume = () => {
    stick.current = true
    settling.current = true
    setFrozen(null)
    // after the live lines are drawn
    requestAnimationFrame(() => requestAnimationFrame(() => {
      settling.current = false
      if (box.current) { box.current.scrollTop = box.current.scrollHeight; lastHeight.current = box.current.scrollHeight }
    }))
  }

  const download = () => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([live.lines.map((l) => `${l}\n`).join('')], { type: 'text/plain' }))
    a.download = `${name}-${container}.log`
    a.click()
    URL.revokeObjectURL(a.href)
  }

  return (
    <div className={expand.className} onKeyDown={(e) => {
      // Ctrl+F in the log searches the log, not the page: most of the log is not on the page.
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') { e.preventDefault(); search.current?.focus(); search.current?.select() }
    }}>
      <div className="toolbar">
        <select value={container} onChange={(e) => setContainer(e.target.value)} aria-label="Container">
          {names.map((n) => <option key={n}>{n}</option>)}
        </select>
        <label><input type="checkbox" checked={follow} onChange={(e) => setFollow(e.target.checked)} /> Follow</label>
        <label><input type="checkbox" checked={previous} onChange={(e) => setPrevious(e.target.checked)} /> Previous instance</label>
        <label><input type="checkbox" checked={wrap} onChange={(e) => setWrap(e.target.checked)} /> Wrap lines</label>
        <div className="log-palettes" role="group" aria-label="Log colors">
          {logPalettes.map((c) => (
            <button key={c.name} type="button" className="log-palette" title={c.name} aria-label={c.name} aria-pressed={colors.name === c.name}
              style={{ background: c.background, color: c.text }} onClick={() => changeColors(c)}>Aa</button>
          ))}
        </div>
        <div className="log-search" role="search">
          <input ref={search} type="search" placeholder="Search the log…" aria-label="Search the log" value={query}
            onChange={(e) => { setQuery(e.target.value); setAt(null) }} onKeyDown={searchKeys} />
          <button type="button" className="btn" aria-pressed={matchCase} aria-label="Match case" title="Match case" onClick={() => { setMatchCase(!matchCase); setAt(null) }}>Aa</button>
          <button type="button" className="btn" title="Previous match (Shift+Enter)" aria-label="Previous match" disabled={!hits.length} onClick={() => go(-1)}>↑</button>
          <button type="button" className="btn" title="Next match (Enter)" aria-label="Next match" disabled={!hits.length} onClick={() => go(1)}>↓</button>
          {query && <span className="muted log-hits" aria-live="polite">{current >= 0 ? `${current + 1} of ${hits.length}` : hits.length ? `${hits.length} matches` : 'No matches'}</span>}
        </div>
        <span className="muted">{live.lines.length} {live.lines.length === 1 ? 'line' : 'lines'}</span>
        {reconnecting && <span className="muted">Reconnecting…</span>}
        {ended && <span className="muted">End of stream</span>}
        <div className="toolbar-right">
          <button className="btn" onClick={download} disabled={!live.lines.length}>Download</button>
          {expand.button}
        </div>
      </div>
      <ErrorAlert error={error} />
      <div className="logs-box">
      <pre
        className={`logs ${wrap ? 'logs-wrap' : ''}`}
        ref={box}
        style={{ '--log-bg': colors.background, '--log-digits': String(first + lines.length).length, color: colors.text } as CSSProperties}
        onScroll={(e) => {
          const el = e.currentTarget
          if (settling.current) return
          // The content changed (lines added, old ones dropped): the browser moved the scroll, not the user.
          if (el.scrollHeight !== lastHeight.current) { lastHeight.current = el.scrollHeight; return }
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 30
          setFrozen(stick.current ? null : (f) => f ?? latest.current)
        }}
        tabIndex={0}
      >{lines.map((line, i) => {
        const here = byLine.get(first + i)
        return <LogLine key={first + i} n={first + i + 1} text={line} hits={here}
          current={here && currentHit?.line === first + i ? here.indexOf(currentHit) : -1} />
      })}</pre>
        {frozen && (
          <button type="button" className="btn btn-primary logs-resume" onClick={resume}>
            ↓ {follow && !previous && !ended ? 'Resume stream' : 'Jump to end'}
            {live.first + live.lines.length > first + lines.length && ` (${live.first + live.lines.length - first - lines.length} new)`}
          </button>
        )}
      </div>
    </div>
  )
}
