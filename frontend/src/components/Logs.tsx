import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { k8sRaw } from '../api'
import type { K8sObject } from '../k8s'
import { emptyLog, logBuffer, stampReader, type LogView } from '../logBuffer'
import { loadLogColors, logPalettes, saveLogColors, type LogColors } from '../logColors'
import { ErrorAlert } from './common'
import { containerNames } from './containers'
import { useExpand } from './useExpand'

const REDRAW_MS = 200
// A followed stream silent for this long is compared with the log itself (see the watchdog below).
const STALL_MS = 20_000

// A line keeps its number and text, so it is rendered once only.
const LogLine = memo(({ n, text }: { n: number; text: string }) => <div className="log-line" data-n={n}><span>{text}</span></div>)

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
    <div className={expand.className}>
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
      >{lines.map((line, i) => <LogLine key={first + i} n={first + i + 1} text={line} />)}</pre>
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
