import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { k8sRaw } from '../api'
import type { K8sObject } from '../k8s'
import { defaultLogColors, loadLogColors, saveLogColors, type LogColors } from '../logColors'
import { ErrorAlert } from './common'
import { containerNames } from './containers'
import { useExpand } from './useExpand'

const MAX_CHARS = 1_000_000
// Every line is an element of the page: very many short lines would freeze it.
const MAX_LINES = 10_000
const REDRAW_MS = 200

// Unchanged lines are not rendered again when new ones arrive.
const LogLine = memo(({ text }: { text: string }) => <div className="log-line"><span>{text}</span></div>)

export default function Logs({ pod }: { pod: K8sObject }) {
  const names = containerNames(pod)
  const [container, setContainer] = useState(names[0])
  const [follow, setFollow] = useState(true)
  const [previous, setPrevious] = useState(false)
  const [wrap, setWrap] = useState(false)
  const [text, setText] = useState('')
  const [error, setError] = useState<Error>()
  const [ended, setEnded] = useState(false)
  const box = useRef<HTMLPreElement>(null)
  const stick = useRef(true)
  const [scrolledUp, setScrolledUp] = useState(false)
  const expand = useExpand(true)
  const [colors, setColors] = useState(loadLogColors)
  const changeColors = (next: LogColors | null) => { setColors(next ?? defaultLogColors); saveLogColors(next) }
  const defaultColors = colors.background === defaultLogColors.background && colors.text === defaultLogColors.text
  const { name, namespace } = pod.metadata
  // The final newline does not start another line.
  const lines = useMemo(() => (text ? text.replace(/\n$/, '').split('\n').slice(-MAX_LINES) : []), [text])

  useEffect(() => {
    const ctrl = new AbortController()
    let timer: number | undefined
    setText('')
    setError(undefined)
    setEnded(false)
    stick.current = true
    setScrolledUp(false)
    const query = new URLSearchParams({ container, tailLines: '1000', follow: String(follow && !previous), previous: String(previous) })
    ;(async () => {
      try {
        const res = await k8sRaw(`/api/v1/namespaces/${namespace}/pods/${name}/log?${query}`, { signal: ctrl.signal })
        const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
        let all = ''
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          all = (all + value).slice(-MAX_CHARS)
          // A chatty container sends many chunks: redraw a few times a second.
          timer ??= window.setTimeout(() => { timer = undefined; setText(all) }, REDRAW_MS)
        }
        clearTimeout(timer)
        setText(all)
        setEnded(true)
      } catch (e) {
        if (!ctrl.signal.aborted) setError(e as Error)
      }
    })()
    return () => { ctrl.abort(); clearTimeout(timer) }
  }, [name, namespace, container, follow, previous])

  useEffect(() => {
    if (stick.current && box.current) box.current.scrollTop = box.current.scrollHeight
  }, [text])

  const resume = () => {
    stick.current = true
    setScrolledUp(false)
    if (box.current) box.current.scrollTop = box.current.scrollHeight
  }

  const download = () => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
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
        <label className="log-color"><input type="color" value={colors.background} onChange={(e) => changeColors({ ...colors, background: e.target.value })} /> Background</label>
        <label className="log-color"><input type="color" value={colors.text} onChange={(e) => changeColors({ ...colors, text: e.target.value })} /> Text</label>
        {!defaultColors && <button type="button" className="btn-link" onClick={() => changeColors(null)}>Reset colors</button>}
        <span className="muted">{lines.length} {lines.length === 1 ? 'line' : 'lines'}</span>
        {ended && <span className="muted">End of stream</span>}
        <div className="toolbar-right">
          <button className="btn" onClick={download} disabled={!text}>Download</button>
          {expand.button}
        </div>
      </div>
      <ErrorAlert error={error} />
      <div className="logs-box">
      <pre
        className={`logs ${wrap ? 'logs-wrap' : ''}`}
        ref={box}
        style={{ '--log-bg': colors.background, '--log-digits': String(lines.length).length, color: colors.text } as CSSProperties}
        onScroll={(e) => {
          const el = e.currentTarget
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 30
          setScrolledUp(!stick.current)
        }}
      >{lines.map((line, i) => <LogLine key={i} text={line} />)}</pre>
        {scrolledUp && (
          <button type="button" className="btn btn-primary logs-resume" onClick={resume}>
            ↓ {follow && !previous && !ended ? 'Resume stream' : 'Jump to end'}
          </button>
        )}
      </div>
    </div>
  )
}
