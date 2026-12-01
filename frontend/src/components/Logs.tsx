import { useEffect, useRef, useState } from 'react'
import { k8sRaw } from '../api'
import type { K8sObject } from '../k8s'
import { ErrorAlert } from './common'
import { containerNames } from './containers'
import { useExpand } from './useExpand'

const MAX_CHARS = 1_000_000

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
  const expand = useExpand(true)
  const { name, namespace } = pod.metadata

  useEffect(() => {
    const ctrl = new AbortController()
    setText('')
    setError(undefined)
    setEnded(false)
    const query = new URLSearchParams({ container, tailLines: '1000', follow: String(follow && !previous), previous: String(previous) })
    ;(async () => {
      try {
        const res = await k8sRaw(`/api/v1/namespaces/${namespace}/pods/${name}/log?${query}`, { signal: ctrl.signal })
        const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
        let all = ''
        let frame = 0
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          all = (all + value).slice(-MAX_CHARS)
          cancelAnimationFrame(frame)
          frame = requestAnimationFrame(() => { if (!ctrl.signal.aborted) setText(all) })
        }
        cancelAnimationFrame(frame)
        setText(all)
        setEnded(true)
      } catch (e) {
        if (!ctrl.signal.aborted) setError(e as Error)
      }
    })()
    return () => ctrl.abort()
  }, [name, namespace, container, follow, previous])

  useEffect(() => {
    if (stick.current && box.current) box.current.scrollTop = box.current.scrollHeight
  }, [text])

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
        {ended && <span className="muted">End of stream</span>}
        <div className="toolbar-right">
          <button className="btn" onClick={download} disabled={!text}>Download</button>
          {expand.button}
        </div>
      </div>
      <ErrorAlert error={error} />
      <pre
        className={`logs ${wrap ? 'logs-wrap' : ''}`}
        ref={box}
        onScroll={(e) => {
          const el = e.currentTarget
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 30
        }}
      >{text}</pre>
    </div>
  )
}
