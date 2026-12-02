import { memo, useEffect, useRef, useState, type CSSProperties } from 'react'
import { k8sRaw } from '../api'
import type { K8sObject } from '../k8s'
import { emptyLog, logBuffer, type LogView } from '../logBuffer'
import { loadLogColors, logPalettes, saveLogColors, type LogColors } from '../logColors'
import { ErrorAlert } from './common'
import { containerNames } from './containers'
import { useExpand } from './useExpand'

const REDRAW_MS = 200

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
  const box = useRef<HTMLPreElement>(null)
  const stick = useRef(true)
  // The height at the last scroll event: a scroll caused by new or trimmed lines is not the user's.
  const lastHeight = useRef(0)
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
    stick.current = true
    setFrozen(null)
    const query = new URLSearchParams({ container, tailLines: '1000', follow: String(follow && !previous), previous: String(previous) })
    ;(async () => {
      try {
        const res = await k8sRaw(`/api/v1/namespaces/${namespace}/pods/${name}/log?${query}`, { signal: ctrl.signal })
        const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
        const buffer = logBuffer()
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          buffer.add(value)
          // A chatty container sends many chunks: redraw a few times a second.
          timer ??= window.setTimeout(() => { timer = undefined; setView(buffer.view()) }, REDRAW_MS)
        }
        clearTimeout(timer)
        setView(buffer.view())
        setEnded(true)
      } catch (e) {
        if (!ctrl.signal.aborted) setError(e as Error)
      }
    })()
    return () => { ctrl.abort(); clearTimeout(timer) }
  }, [name, namespace, container, follow, previous])

  useEffect(() => {
    if (stick.current && box.current) box.current.scrollTop = box.current.scrollHeight
    if (box.current) lastHeight.current = box.current.scrollHeight
  }, [lines, frozen])

  const resume = () => {
    stick.current = true
    setFrozen(null)
    if (box.current) box.current.scrollTop = box.current.scrollHeight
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
