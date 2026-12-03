import { useEffect, useState } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { useActions } from '../components/actions'
import { isVisible, loadOrder, loadPrefs, loadWidths, mergeOrder, moveColumn, saveOrder, savePrefs, saveWidths } from '../components/columnPrefs'
import ManageColumns from '../components/ManageColumns'
import BulkPodActions from '../components/BulkPodActions'
import { ErrorAlert, Loading, Menu } from '../components/common'
import { Table, type Column } from '../components/Table'
import { additionalColumnsFor, columnsFor } from '../columns'
import { useProject, useSparks, useTitle, useUsage, useWatchedList } from '../hooks'
import { eventTime, listPath, listTitle, type K8sObject, type ResourceDef } from '../k8s'
import { useResourceDef } from './useResourceDef'

export default function ResourceList() {
  const { res } = useParams()
  const { def, error } = useResourceDef()
  if (error) return <ErrorAlert error={error} />
  if (!def) return <Loading />
  return <List key={res} def={def} />
}

const SELECT_KEY = 'webconsole.select.pods'

function List({ def }: { def: ResourceDef }) {
  const { ns } = useProject()
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const filter = params.get('q') ?? ''
  const title = listTitle(def)
  useTitle(title)

  const { data, error, loading, reload } = useWatchedList(listPath(def, ns))
  const actions = useActions(def, reload)
  const usage = useUsage(def.key, ns)
  const sparks = useSparks(def.key, ns)
  const [prefs, setPrefs] = useState(() => loadPrefs(def.key))
  const [order, setOrder] = useState(() => loadOrder(def.key))
  const [widths, setWidths] = useState(() => loadWidths(def.key))
  const [managing, setManaging] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  // The checkboxes and the Actions menu of the pod list can be switched off; remembered in the browser.
  const [selecting, setSelecting] = useState(() => { try { return localStorage.getItem(SELECT_KEY) !== 'off' } catch { return true } })
  const toggleSelecting = () => {
    setSelecting(!selecting)
    setSelected(new Set())
    try { localStorage.setItem(SELECT_KEY, selecting ? 'off' : 'on') } catch { /* private mode */ }
  }
  const selectable = def.key === 'pods' && selecting
  const rowKey = (o: K8sObject) => o.metadata.uid ?? `${o.metadata.namespace}/${o.metadata.name}`
  const changeWidths = (next: Record<string, number>) => { setWidths(next); saveWidths(def.key, next) }
  const changeOrder = (next: string[]) => { setOrder(next); saveOrder(def.key, next) }

  const items = (data?.items ?? []).filter((o) => {
    const hay = def.key === 'events' ? `${o.involvedObject?.name} ${o.reason} ${o.message}` : o.metadata.name
    return hay.toLowerCase().includes(filter.toLowerCase())
  })
  if (def.key === 'events') items.sort((a, b) => eventTime(b).localeCompare(eventTime(a)))

  // Forget selected pods that are gone (deleted, or filtered out of the list).
  const itemKeys = items.map(rowKey).join('\n')
  useEffect(() => {
    setSelected((old) => {
      const present = new Set(itemKeys.split('\n'))
      const next = new Set([...old].filter((k) => present.has(k)))
      return next.size === old.size ? old : next
    })
  }, [itemKeys])

  // Additional columns go before Age, as in the OpenShift console.
  const defaults = columnsFor(def, !ns, usage, sparks)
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
          <input type="search" className="filter-name" placeholder="Filter by name…" value={filter} onChange={(e) => setParam('q', e.target.value)} />
          <button className="btn manage-columns" onClick={() => setManaging(true)}>
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden><path d="M1.5 2.5h13v11h-13zM6 2.5v11M10.5 2.5v11" /></svg>
            Manage columns
          </button>
          <span className="muted">{data && `Total: ${items.length}`}</span>
          {def.key === 'pods' && <span className="spacer" />}
          {def.key === 'pods' && (
            <label className="select-toggle">
              <input type="checkbox" checked={selecting} onChange={toggleSelecting} />
              <span className="select-label">{selecting ? 'Hide selection' : 'Enable selection'}</span>
            </label>
          )}
          {def.key === 'pods' && (
            // kept in the layout (only hidden) so that nothing moves when the selection is switched
            <span className="bulk" style={{ visibility: selectable ? 'visible' : 'hidden' }}>
              <BulkPodActions pods={items.filter((o) => selected.has(rowKey(o)))} onDone={() => { setSelected(new Set()); reload() }} />
            </span>
          )}
        </div>
        {def.key === 'routes' && (error as { status?: number } | undefined)?.status === 404
          ? <div className="alert">This cluster has no Routes: the API route.openshift.io (OpenShift, or its CRD) is not installed.</div>
          : <ErrorAlert error={error} />}
        {actions.element}
        {managing && (
          <ManageColumns choices={choices} prefs={prefs} onClose={() => setManaging(false)}
            onSave={(next, restored) => { setPrefs(next); savePrefs(def.key, next); if (restored) { changeOrder([]); changeWidths({}) } }} />
        )}
        {loading ? <Loading /> : data && <Table columns={columns} rows={items} rowKey={rowKey}
          selection={selectable ? { selected, onChange: setSelected } : undefined}
          onMove={(from, to) => changeOrder(moveColumn(fullOrder, from, to))}
          widths={widths} onResize={(next) => changeWidths({ ...widths, ...next })} />}
      </div>
    </>
  )
}
