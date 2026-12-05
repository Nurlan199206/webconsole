import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Badge, ErrorAlert, Loading, StatusIcon } from '../components/common'
import { useProject, useTitle, useWatchedList } from '../hooks'
import { detailsUrl, eventTime, listPath, type K8sObject, type ResourceDef } from '../k8s'
import { builtinByKind } from '../resourceDefs'

// As in the OpenShift console: only the newest events are drawn.
const LIMIT = 500

const when = (ts: string) => {
  const d = new Date(ts)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' })
}

const source = (e: K8sObject): string => e.source?.component ?? e.reportingComponent ?? e.reportingController ?? ''

function Subject({ e }: { e: K8sObject }) {
  const o = e.involvedObject ?? {}
  const def = builtinByKind(o.kind ?? '')
  return (
    <span className="ev-subject">
      <Badge kind={o.kind ?? '?'} />
      {def && o.name ? <Link to={detailsUrl(def.key, def.namespaced ? o.namespace : undefined, o.name)}>{o.name}</Link> : <span>{o.name ?? '—'}</span>}
    </span>
  )
}

function Row({ e }: { e: K8sObject }) {
  const warning = e.type === 'Warning'
  const count = e.series?.count ?? e.count ?? 1
  const ns = e.involvedObject?.namespace ?? e.metadata.namespace
  const from = source(e)
  return (
    <li className={`ev-row ${warning ? 'ev-warning' : ''}`}>
      <span className="ev-icon" title={e.type}><StatusIcon name={warning ? 'warning' : 'info'} /></span>
      <div className="ev-body">
        <div className="ev-head">
          <Subject e={e} />
          {ns && (
            <span className="ev-ns">
              <Badge kind="Namespace" />
              <Link to={detailsUrl('namespaces', undefined, ns)}>{ns}</Link>
            </span>
          )}
          <time className="ev-time muted" dateTime={eventTime(e)}>{when(eventTime(e))}</time>
        </div>
        <div className="ev-message">{e.message}</div>
        <div className="ev-meta muted">
          {e.reason && <span>{e.reason}</span>}
          {from && <span>Generated from {from}</span>}
          {count > 1 && <span>{count} times</span>}
        </div>
      </div>
    </li>
  )
}

const RANGES: [string, string, number][] = [
  ['15m', 'Last 15 minutes', 15], ['1h', 'Last 1 hour', 60], ['3h', 'Last 3 hours', 180],
  ['6h', 'Last 6 hours', 360], ['12h', 'Last 12 hours', 720], ['24h', 'Last 24 hours', 1440], ['all', 'All time', 0],
]
const TYPES = ['Normal', 'Warning']

const Caret = () => <svg className="ev-caret" viewBox="0 0 10 6" width="10" height="6" fill="currentColor" aria-hidden><path d="M0 0h10L5 6z" /></svg>

/** A drop-down with a check box for every option, as the Resources and Type filters of the OpenShift console. */
function MultiSelect({ label, options, selected, onChange, count }: {
  label: string; options: string[]; selected: string[]; onChange: (next: string[]) => void; count?: boolean
}) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', key) }
  }, [open])
  const toggle = (o: string) => onChange(selected.includes(o) ? selected.filter((x) => x !== o) : [...selected, o])
  return (
    <div className="ev-select" ref={box}>
      <button className="ev-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span>{count || !selected.length ? label : selected.join(', ')}</span>
        {count && selected.length > 0 && <span className="ev-count">{selected.length}</span>}
        <Caret />
      </button>
      {open && (
        <div className="ev-options">
          {options.length ? options.map((o) => (
            <label key={o}><input type="checkbox" checked={selected.includes(o)} onChange={() => toggle(o)} />{o}</label>
          )) : <div className="muted ev-none">Nothing to choose</div>}
        </div>
      )}
    </div>
  )
}

export default function Events({ def }: { def: ResourceDef }) {
  const { ns } = useProject()
  const [params, setParams] = useSearchParams()
  const text = params.get('q') ?? ''
  const list = (key: string) => params.get(key)?.split(',').filter(Boolean) ?? []
  const kinds = list('kind')
  const types = list('type')
  const range = params.get('range') ?? '3h'
  useTitle('Events')

  const { data, error, loading } = useWatchedList(listPath(def, ns))
  const [paused, setPaused] = useState(false)
  // While paused the list stays as it was; the watch goes on in the background.
  const frozen = useRef<K8sObject[] | undefined>(undefined)
  if (!paused) frozen.current = data?.items
  const all = (paused ? frozen.current : data?.items) ?? []
  useEffect(() => { setPaused(false) }, [ns])
  const search = useRef<HTMLInputElement>(null)
  // "/" jumps to the filter, as in the OpenShift console.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(t.tagName) && !t.isContentEditable) { e.preventDefault(); search.current?.focus() }
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  }, [])

  const sorted = useMemo(() => [...all].sort((a, b) => eventTime(b).localeCompare(eventTime(a))), [all])
  const known = useMemo(() => [...new Set(sorted.map((e) => e.involvedObject?.kind).filter(Boolean))].sort() as string[], [sorted])
  const needle = text.toLowerCase()
  const minutes = RANGES.find((r) => r[0] === range)?.[2] ?? 0
  const since = minutes ? new Date(Date.now() - minutes * 60_000).toISOString() : ''
  const shown = sorted.filter((e) =>
    (!types.length || types.includes(e.type)) &&
    (!kinds.length || kinds.includes(e.involvedObject?.kind)) &&
    (!since || eventTime(e) >= since) &&
    (!needle || `${e.involvedObject?.name} ${e.reason} ${e.message} ${source(e)}`.toLowerCase().includes(needle)))
  const rows = shown.slice(0, LIMIT)

  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(params)
    if (value) next.set(key, value)
    else next.delete(key)
    setParams(next, { replace: true })
  }
  const setList = (key: string, values: string[]) => setParam(key, values.join(','))
  const clearAll = () => { const next = new URLSearchParams(params); next.delete('kind'); next.delete('type'); next.delete('q'); setParams(next, { replace: true }) }

  const groups = [
    { name: 'Resource', key: 'kind', values: kinds },
    { name: 'Type', key: 'type', values: types },
  ].filter((g) => g.values.length)

  return (
    <>
      <div className="page-head">
        <h1>Events</h1>
      </div>
      <div className="ev-page">
        <div className="ev-filters">
          <MultiSelect label="Resources" count options={known} selected={kinds} onChange={(v) => setList('kind', v)} />
          <MultiSelect label="All types" options={TYPES} selected={types} onChange={(v) => setList('type', v)} />
          <div className="ev-search">
            <input ref={search} type="search" placeholder="Filter Events by name or message…" value={text} onChange={(e) => setParam('q', e.target.value)} />
            <kbd>/</kbd>
          </div>
          <label className="ev-range">
            <b>Time Range</b>
            <span className="ev-select">
              <select value={range} onChange={(e) => setParam('range', e.target.value === '3h' ? '' : e.target.value)}>
                {RANGES.map(([k, name]) => <option key={k} value={k}>{name}</option>)}
              </select>
              <Caret />
            </span>
          </label>
        </div>
        {groups.length > 0 && (
          <div className="ev-chips">
            {groups.map((g) => (
              <div className="ev-group" key={g.key}>
                <span>{g.name}</span>
                {g.values.map((v) => (
                  <span className="ev-chip" key={v}>{v}
                    <button aria-label={`Remove ${v}`} onClick={() => setList(g.key, g.values.filter((x) => x !== v))}>✕</button>
                  </span>
                ))}
                <button className="ev-x" aria-label={`Clear ${g.name}`} onClick={() => setList(g.key, [])}>✕</button>
              </div>
            ))}
            <button className="ev-clear" onClick={clearAll}>Clear all filters</button>
          </div>
        )}
        <ErrorAlert error={error} />
        <div className="ev-stream">
          <button className={`ev-pause ${paused ? 'paused' : ''}`} onClick={() => setPaused(!paused)}
            aria-label={paused ? 'Resume event streaming' : 'Pause event streaming'} title={paused ? 'Resume' : 'Pause'}>
            <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden>
              {paused ? <path d="M4 2.5v11l9-5.5z" /> : <path d="M3.5 2.5h3v11h-3zM9.5 2.5h3v11h-3z" />}
            </svg>
          </button>
          <span className="ev-state">{paused ? 'Event streaming is paused.' : 'Streaming events…'}</span>
          {data && <span className="ev-showing">Showing {rows.length}{shown.length > rows.length ? ` of ${shown.length}` : ''} events</span>}
        </div>
        {loading ? <Loading /> : data && (rows.length
          ? <ul className="ev-list">{rows.map((e) => <Row key={e.metadata.uid ?? `${e.metadata.namespace}/${e.metadata.name}`} e={e} />)}</ul>
          : <div className="empty">{all.length ? 'No events match the filters' : 'No events in this project'}</div>)}
      </div>
    </>
  )
}
