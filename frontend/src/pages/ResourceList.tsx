import { useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useActions } from '../components/actions'
import { isVisible, loadOrder, loadPrefs, loadWidths, mergeOrder, moveColumn, saveOrder, savePrefs, saveWidths } from '../components/columnPrefs'
import ManageColumns from '../components/ManageColumns'
import { ErrorAlert, Loading, Menu } from '../components/common'
import { Table, type Column } from '../components/Table'
import { additionalColumnsFor, columnsFor } from '../columns'
import { useK8s, useProject, useTitle, useUsage } from '../hooks'
import { eventTime, listPath, listTitle, type K8sObject, type ResourceDef } from '../k8s'
import { useResourceDef } from './useResourceDef'

export default function ResourceList() {
  const { res } = useParams()
  const { def, error } = useResourceDef()
  if (error) return <ErrorAlert error={error} />
  if (!def) return <Loading />
  return <List key={res} def={def} />
}

function List({ def }: { def: ResourceDef }) {
  const { ns } = useProject()
  const [params, setParams] = useSearchParams()
  const [selector, setSelector] = useState(params.get('selector') ?? '')
  const navigate = useNavigate()
  const filter = params.get('q') ?? ''
  const applied = params.get('selector') ?? ''
  const title = listTitle(def)
  useTitle(title)

  const query = applied ? `?labelSelector=${encodeURIComponent(applied)}` : ''
  const { data, error, loading, reload } = useK8s<{ items: K8sObject[] }>(listPath(def, ns) + query)
  const actions = useActions(def, reload)
  const usage = useUsage(def.key, ns)
  const [prefs, setPrefs] = useState(() => loadPrefs(def.key))
  const [order, setOrder] = useState(() => loadOrder(def.key))
  const [widths, setWidths] = useState(() => loadWidths(def.key))
  const [managing, setManaging] = useState(false)
  const changeWidths = (next: Record<string, number>) => { setWidths(next); saveWidths(def.key, next) }
  const changeOrder = (next: string[]) => { setOrder(next); saveOrder(def.key, next) }

  const items = (data?.items ?? []).filter((o) => {
    const hay = def.key === 'events' ? `${o.involvedObject?.name} ${o.reason} ${o.message}` : o.metadata.name
    return hay.toLowerCase().includes(filter.toLowerCase())
  })
  if (def.key === 'events') items.sort((a, b) => eventTime(b).localeCompare(eventTime(a)))

  // Additional columns go before Age, as in the OpenShift console.
  const defaults = columnsFor(def, !ns, usage)
  const additional = additionalColumnsFor(def)
  const ageAt = defaults.findIndex((c) => c.title === 'Age')
  const all = ageAt < 0 ? [...defaults, ...additional] : [...defaults.slice(0, ageAt), ...additional, ...defaults.slice(ageAt)]
  const fixed = def.key === 'events' ? 'Object' : 'Name'
  const choices = all.map((c) => ({ title: c.title, byDefault: !additional.includes(c), fixed: c.title === fixed }))
  const fullOrder = mergeOrder(order, all.map((c) => c.title))
  const columns: Column<K8sObject>[] = all
    .filter((c, i) => choices[i].fixed || isVisible(prefs, c.title, choices[i].byDefault))
    .sort((a, b) => fullOrder.indexOf(a.title) - fullOrder.indexOf(b.title))
  if (def.key !== 'events') columns.push({ title: '', render: (o) => <Menu items={actions.items(o)} /> })

  const setParam = (key: string, value: string) => {
    const next = new URLSearchParams(params)
    if (value) next.set(key, value)
    else next.delete(key)
    setParams(next, { replace: true })
  }

  return (
    <>
      <div className="page-head">
        <h1>{title}</h1>
        {def.key !== 'events' && <button className="btn btn-primary" onClick={() => navigate(`/import?kind=${def.key}`)}>Create from YAML</button>}
      </div>
      <div className="card">
        <div className="toolbar">
          <input type="search" placeholder="Filter by name…" value={filter} onChange={(e) => setParam('q', e.target.value)} />
          <form onSubmit={(e) => { e.preventDefault(); setParam('selector', selector.trim()) }}>
            <input type="search" placeholder="Labels: app=nginx (Enter)" value={selector}
              onChange={(e) => { setSelector(e.target.value); if (!e.target.value) setParam('selector', '') }} />
          </form>
          <button className="btn manage-columns" onClick={() => setManaging(true)}>
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden><path d="M1.5 2.5h13v11h-13zM6 2.5v11M10.5 2.5v11" /></svg>
            Manage columns
          </button>
          <span className="muted">{data && `Total: ${items.length}`}</span>
        </div>
        {def.key === 'routes' && (error as { status?: number } | undefined)?.status === 404
          ? <div className="alert">This cluster has no Routes: the API route.openshift.io (OpenShift, or its CRD) is not installed.</div>
          : <ErrorAlert error={error} />}
        {actions.element}
        {managing && (
          <ManageColumns choices={choices} prefs={prefs} onClose={() => setManaging(false)}
            onSave={(next, restored) => { setPrefs(next); savePrefs(def.key, next); if (restored) { changeOrder([]); changeWidths({}) } }} />
        )}
        {loading ? <Loading /> : data && <Table columns={columns} rows={items} rowKey={(o) => o.metadata.uid ?? `${o.metadata.namespace}/${o.metadata.name}`}
          onMove={(from, to) => changeOrder(moveColumn(fullOrder, from, to))}
          widths={widths} onResize={(next) => changeWidths({ ...widths, ...next })} />}
      </div>
    </>
  )
}
