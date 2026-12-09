import { lazy, Suspense, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { k8s, replace } from '../api'
import { useActions } from '../components/actions'
import { Badge, ErrorAlert, Labels, Loading, Menu, ResourceLink, Status } from '../components/common'
import Environment, { PodEnvironment } from '../components/Environment'
import Logs from '../components/Logs'
import PortForward from '../components/PortForward'
import PodScaler from '../components/PodScaler'
import Utilization, { nodeRows, podRows, workloadRows } from '../components/Utilization'
import { Table } from '../components/Table'
import { columnsFor } from '../columns'
import { useK8s, useMe, useTitle, useUsage } from '../hooks'
import { age, eventTime, formatCpu, formatMemory, itemPath, labelSelector, listPath, listTitle, nodeStatus, parseQuantity, podStatus, selectorString, usageKey, type K8sObject, type ResourceDef } from '../k8s'
import { byKey } from '../resourceDefs'
import { parseYaml, toYaml } from '../yaml'
import { useResourceDef } from './useResourceDef'

const Terminal = lazy(() => import('../components/Terminal'))
const YamlEditor = lazy(() => import('../components/YamlEditor'))

export default function ResourceDetails() {
  const { res, ns, name } = useParams()
  const { def, error } = useResourceDef()
  if (error) return <ErrorAlert error={error} />
  if (!def) return <Loading />
  return <Details key={`${res}/${ns}/${name}`} def={def} ns={def.namespaced ? ns : undefined} name={name!} />
}

function Details({ def, ns, name }: { def: ResourceDef; ns?: string; name: string }) {
  const path = itemPath(def, ns, name)
  const { data: obj, error, reload } = useK8s<K8sObject>(path)
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const actions = useActions(def, (deleted) => (deleted ? navigate(`/r/${def.key}`) : reload()))
  useTitle(`${name} · ${def.kind}`)

  const { me } = useMe()
  const hasPods = ['deployments', 'statefulsets', 'daemonsets', 'replicasets', 'jobs', 'services', 'nodes'].includes(def.key)
  const hasEnvironment = ['deployments', 'statefulsets', 'daemonsets'].includes(def.key)
  const tabs = [
    ['details', 'Details'],
    ...(def.key === 'pods' || isWorkload(def.key) ? [['metrics', 'Metrics']] : []),
    ['yaml', 'YAML'],
    ...(def.key === 'deployments' ? [['replicasets', 'ReplicaSets']] : []),
    ...(hasPods ? [['pods', 'Pods']] : []),
    ...(hasEnvironment ? [['environment', 'Environment']] : []),
    ...(def.key === 'pods' ? [['environment', 'Environment'], ['logs', 'Logs']] : []),
    ['events', 'Events'],
    ...(def.key === 'pods' ? [['terminal', 'Terminal']] : []),
    ...(def.key === 'pods' && me.portForward ? [['portforward', 'Port forward']] : []),
  ]
  const tab = params.get('tab') ?? 'details'
  const status = obj && (def.key === 'pods' ? podStatus(obj) : def.key === 'nodes' ? nodeStatus(obj) : obj.status?.phase)

  return (
    <>
      <div className="breadcrumbs"><Link to={`/r/${def.key}`}>{listTitle(def)}</Link> › {ns && <>{ns} › </>}{name}</div>
      <div className="page-head">
        <h1><Badge kind={def.kind} /> {name} {status && <Status value={status} />}</h1>
        {obj && <Menu label="Actions ▾" items={actions.items(obj)} />}
      </div>
      <div className="tabs" role="tablist">
        {tabs.map(([key, title]) => (
          <button key={key} role="tab" aria-selected={tab === key} onClick={() => setParams({ tab: key }, { replace: true })}>{title}</button>
        ))}
      </div>
      <ErrorAlert error={error} />
      {actions.element}
      {!obj ? (!error && <Loading />) : (
        <Suspense fallback={<Loading />}>
          {tab === 'details' && (
            <Summary def={def} obj={obj} path={path} onChanged={reload}
              afterDetails={def.key === 'nodes' && <Utilization path={`nodes/${encodeURIComponent(name)}`} rows={nodeRows} />} />
          )}
          {tab === 'metrics' && def.key === 'pods' && <Utilization path={`pods/${encodeURIComponent(ns!)}/${encodeURIComponent(name)}`} rows={podRows(podLimits(obj))} />}
          {tab === 'metrics' && isWorkload(def.key) && <Utilization path={`workloads/${encodeURIComponent(ns!)}/${def.key}/${encodeURIComponent(name)}`} rows={workloadRows} />}
          {tab === 'yaml' && <YamlTab path={path} initial={obj} />}
          {tab === 'replicasets' && def.key === 'deployments' && <ReplicaSetsTab obj={obj} />}
          {tab === 'pods' && hasPods && <PodsTab def={def} obj={obj} />}
          {tab === 'environment' && hasEnvironment && <Environment path={path} initial={obj} />}
          {tab === 'environment' && def.key === 'pods' && <PodEnvironment pod={obj} />}
          {tab === 'logs' && def.key === 'pods' && <Logs pod={obj} />}
          {tab === 'terminal' && def.key === 'pods' && <Terminal pod={obj} />}
          {tab === 'portforward' && def.key === 'pods' && me.portForward && <PortForward pod={obj} />}
          {tab === 'events' && <EventsTab def={def} obj={obj} />}
        </Suspense>
      )}
    </>
  )
}

const isWorkload = (key: string) => ['deployments', 'statefulsets', 'daemonsets'].includes(key)

/** The sum of the limits; 0 when a container has none, as then there is no limit. */
function podLimits(pod: K8sObject) {
  const containers: any[] = pod.spec?.containers ?? []
  const total = (key: 'cpu' | 'memory') => containers.every((c) => c.resources?.limits?.[key])
    ? containers.reduce((sum, c) => sum + parseQuantity(c.resources.limits[key]), 0)
    : 0
  return { cpu: total('cpu'), memory: total('memory') }
}

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return <div className="card">{action ? <div className="card-head"><h2>{title}</h2>{action}</div> : <h2>{title}</h2>}{children}</div>
}

/** Long values (labels, annotations) take a full row after the short ones, so the grid stays even. */
const WIDE_FIELDS = new Set(['Labels', 'Annotations', 'Selector'])

function Fields({ items }: { items: [string, ReactNode][] }) {
  const short = items.filter(([k]) => !WIDE_FIELDS.has(k))
  const wide = items.filter(([k]) => WIDE_FIELDS.has(k))
  return (
    <dl className="fields">
      {short.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v ?? '—'}</dd></div>)}
      {wide.map(([k, v]) => <div key={k} className="field-wide"><dt>{k}</dt><dd>{v ?? '—'}</dd></div>)}
    </dl>
  )
}

/** What the kubelet reports about a node: addresses, OS, runtime. Shown first on a node page. */
function NodeSystemInfo({ node }: { node: K8sObject }) {
  const info = node.status?.nodeInfo ?? {}
  const addresses: any[] = node.status?.addresses ?? []
  return (
    <Section title="System info">
      <Fields items={[
        ...addresses.map((a) => [a.type, a.address] as [string, ReactNode]),
        ['OS image', info.osImage],
        ['Kernel', info.kernelVersion],
        ['Architecture', info.architecture],
        ['Container runtime', info.containerRuntimeVersion],
        ['Kubelet', info.kubeletVersion],
        ['Schedulable', node.spec?.unschedulable ? 'No (cordoned)' : 'Yes'],
      ]} />
    </Section>
  )
}

/** Node resources and taints, side by side. */
function NodeResources({ node }: { node: K8sObject }) {
  const taints: any[] = node.spec?.taints ?? []
  const capacity = node.status?.capacity ?? {}
  const allocatable = node.status?.allocatable ?? {}
  const show = (key: string, v?: string) => {
    if (v == null) return '—'
    if (key === 'memory' || key.endsWith('storage') || key.startsWith('hugepages-')) return formatMemory(parseQuantity(v))
    return v
  }
  // cpu, memory, pods, storage first, then the rest (hugepages, devices) alphabetically
  const rank = (r: string) => (RESOURCE_ORDER.includes(r) ? RESOURCE_ORDER.indexOf(r) : RESOURCE_ORDER.length)
  const resources = Object.keys({ ...capacity, ...allocatable }).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))

  return (
    <div className="grid grid-2">
      <Section title="Capacity">
        <Table
          rows={resources}
          rowKey={(r) => r}
          columns={[
            { title: 'Resource', render: (r) => r },
            { title: 'Capacity', render: (r) => show(r, capacity[r]) },
            { title: 'Allocatable', render: (r) => show(r, allocatable[r]) },
          ]}
        />
      </Section>
      <Section title="Taints">
        <Table
          rows={taints}
          rowKey={(t: any) => `${t.key}:${t.effect}`}
          empty="No taints"
          columns={[
            { title: 'Key', render: (t: any) => <span className="wrap">{t.key}</span> },
            { title: 'Value', render: (t: any) => t.value ?? '—' },
            { title: 'Effect', render: (t: any) => t.effect },
          ]}
        />
      </Section>
    </div>
  )
}

const RESOURCE_ORDER = ['cpu', 'memory', 'pods', 'ephemeral-storage']

function Summary({ def, obj, path, onChanged, afterDetails }: { def: ResourceDef; obj: K8sObject; path: string; onChanged: () => void; afterDetails?: ReactNode }) {
  const m = obj.metadata
  // Same values as the list columns, except name, project and age.
  // A node shows IP, version and allocatable in its own sections.
  const hidden = ['Name', 'Age', ...(def.key === 'nodes' ? ['IP', 'Version', 'CPU allocatable', 'Memory allocatable'] : [])]
  const columns = columnsFor(def, false).filter((c) => !hidden.includes(c.title))
  const usage = useUsage(def.key, m.namespace)
  const used = usage?.items.get(usageKey(m.namespace, m.name))
  // For a node the share of allocatable is shown as well.
  const amount = (key: 'cpu' | 'memory', format: (v: number) => string) => {
    if (!used) return usage?.error ? 'Metrics unavailable' : '—'
    const total = def.key === 'nodes' ? parseQuantity(obj.status?.allocatable?.[key]) : 0
    return `${format(used[key])}${total ? ` (${Math.round((used[key] / total) * 100)}% of allocatable)` : ''}`
  }
  const template = obj.spec?.template?.spec ?? obj.spec?.jobTemplate?.spec?.template?.spec
  const containers: any[] = def.key === 'pods' ? obj.spec?.containers ?? [] : template?.containers ?? []
  const states: any[] = obj.status?.containerStatuses ?? []
  const conditions: any[] = obj.status?.conditions ?? []
  const crd = def.key === 'customresourcedefinitions'
  const version = crd ? obj.spec.versions.find((v: any) => v.storage)?.name : undefined

  return (
    <>
      {def.key === 'nodes' && <NodeSystemInfo node={obj} />}
      <Section title={`${def.kind} details`}>
        {['deployments', 'statefulsets', 'replicasets'].includes(def.key) && <PodScaler obj={obj} path={path} onChanged={onChanged} />}
        {crd && <p><Link className="btn btn-primary" to={`/r/${obj.spec.group}:${version}:${obj.spec.names.plural}`}>View instances of {obj.spec.names.kind}</Link></p>}
        <Fields items={[
          ['Name', m.name],
          ...(m.namespace ? [['Project', <ResourceLink kind="Namespace" name={m.namespace} />] as [string, ReactNode]] : []),
          ['Created', m.creationTimestamp && `${new Date(m.creationTimestamp).toLocaleString('en-US')} (${age(m.creationTimestamp)})`],
          ['Labels', <Labels labels={m.labels} />],
          ['Annotations', <Labels labels={m.annotations} />],
          ...(m.ownerReferences?.length
            ? [['Owner', m.ownerReferences.map((o) => <ResourceLink key={o.name} kind={o.kind} name={o.name} namespace={m.namespace} />)] as [string, ReactNode]]
            : []),
          ...columns.map((c) => [c.title, c.render(obj)] as [string, ReactNode]),
          ...(usage ? [['CPU usage', amount('cpu', formatCpu)], ['Memory usage', amount('memory', formatMemory)]] as [string, ReactNode][] : []),
          ...(def.key === 'services' ? [['Selector', <Labels labels={obj.spec?.selector} />] as [string, ReactNode]] : []),
        ]} />
      </Section>

      {afterDetails}
      {def.key === 'nodes' && <NodeResources node={obj} />}

      {containers.length > 0 && (
        <Section title="Containers">
          <Table
            rows={containers}
            rowKey={(c: any) => c.name}
            columns={[
              { title: 'Name', render: (c: any) => c.name },
              { title: 'Image', render: (c: any) => <span className="wrap">{c.image}</span> },
              ...(def.key === 'pods' ? [
                {
                  title: 'State',
                  render: (c: any) => {
                    const s = states.find((x) => x.name === c.name)
                    const kind = Object.keys(s?.state ?? {})[0]
                    return <Status value={s?.state?.[kind]?.reason ?? (kind === 'running' ? (s.ready ? 'Running' : 'NotReady') : kind)} />
                  },
                },
                { title: 'Restarts', render: (c: any) => states.find((x) => x.name === c.name)?.restartCount ?? 0 },
                { title: 'CPU usage', render: (c: any) => (used?.containers[c.name] ? formatCpu(used.containers[c.name].cpu) : '—') },
                { title: 'Memory usage', render: (c: any) => (used?.containers[c.name] ? formatMemory(used.containers[c.name].memory) : '—') },
              ] : []),
              { title: 'Ports', render: (c: any) => c.ports?.map((p: any) => `${p.containerPort}/${p.protocol ?? 'TCP'}`).join(', ') || '—' },
              { title: 'Requests', render: (c: any) => selectorString(c.resources?.requests) || '—' },
              { title: 'Limits', render: (c: any) => selectorString(c.resources?.limits) || '—' },
            ]}
          />
        </Section>
      )}

      {(def.key === 'configmaps' || def.key === 'secrets') && <DataSection obj={obj} secret={def.key === 'secrets'} />}

      {(obj.rules || def.key.endsWith('roles')) && (
        <Section title="Rules">
          <Table
            rows={(obj.rules ?? []).map((r: any, i: number) => ({ ...r, i }))}
            rowKey={(r: any) => String(r.i)}
            columns={[
              { title: 'API groups', render: (r: any) => r.apiGroups?.map((g: string) => g || 'core').join(', ') ?? '—' },
              { title: 'Resources', render: (r: any) => (r.resources ?? r.nonResourceURLs)?.join(', ') },
              { title: 'Resource names', render: (r: any) => r.resourceNames?.join(', ') ?? '—' },
              { title: 'Verbs', render: (r: any) => r.verbs?.join(', ') },
            ]}
          />
        </Section>
      )}

      {conditions.length > 0 && (
        <Section title="Conditions">
          <Table
            rows={conditions}
            rowKey={(c: any) => c.type}
            columns={[
              { title: 'Type', render: (c: any) => c.type },
              { title: 'Status', render: (c: any) => c.status },
              { title: 'Reason', render: (c: any) => c.reason ?? '—' },
              { title: 'Message', render: (c: any) => <span className="wrap">{c.message ?? '—'}</span> },
              { title: 'Last transition', render: (c: any) => (c.lastTransitionTime ? `${age(c.lastTransitionTime)} ago` : '—') },
            ]}
          />
        </Section>
      )}
    </>
  )
}

const decode = (b64: string) => new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)))

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    // navigator.clipboard is unavailable on plain http, so fall back to execCommand.
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    document.execCommand('copy')
    ta.remove()
  }
}

function CopyIcon({ getText }: { getText: () => string }) {
  const [copied, setCopied] = useState(false)
  return (
    <button
      type="button"
      className="icon-btn"
      title={copied ? 'Copied' : 'Copy to clipboard'}
      aria-label="Copy to clipboard"
      onClick={async () => {
        await copyText(getText())
        setCopied(true)
        setTimeout(() => setCopied(false), 1500)
      }}
    >
      <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
        {copied ? (
          <path d="M3 8.5l3.2 3.2L13 4.5" />
        ) : (
          <>
            <rect x="5.5" y="5.5" width="8" height="8" rx="1.2" />
            <path d="M10.5 5.5V3.7c0-.7-.5-1.2-1.2-1.2H3.7c-.7 0-1.2.5-1.2 1.2v5.6c0 .7.5 1.2 1.2 1.2h1.8" />
          </>
        )}
      </svg>
    </button>
  )
}

function DataSection({ obj, secret }: { obj: K8sObject; secret: boolean }) {
  const [revealed, setRevealed] = useState(false)
  const entries = Object.entries<string>(obj.data ?? {})
  const reveal = secret && entries.length > 0 && (
    <button type="button" className="link-btn" onClick={() => setRevealed(!revealed)}>
      <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
        <path d="M1 8s2.6-4.5 7-4.5S15 8 15 8s-2.6 4.5-7 4.5S1 8 1 8z" />
        <circle cx="8" cy="8" r="2" />
        {revealed && <path d="M2.5 13.5l11-11" />}
      </svg>
      {revealed ? 'Hide values' : 'Reveal values'}
    </button>
  )
  return (
    <Section title="Data" action={reveal || undefined}>
      {!entries.length && <div className="muted">No data</div>}
      {entries.map(([key, value]) => (
        <div className="data-item" key={key}>
          <div className="data-key"><b>{key}</b></div>
          <div className="data-box">
            <div className="data-bar"><CopyIcon getText={() => (secret ? decode(value) : value)} /></div>
            <pre>{secret ? (revealed ? decode(value) : '••••••••') : value}</pre>
          </div>
        </div>
      ))}
    </Section>
  )
}

function YamlTab({ path, initial }: { path: string; initial: K8sObject }) {
  // A snapshot is edited, so polling never overwrites changes.
  const [snapshot, setSnapshot] = useState(() => ({ text: toYaml(initial), version: 0 }))
  const [text, setText] = useState(snapshot.text)
  const [error, setError] = useState<Error>()
  const [saved, setSaved] = useState(false)
  const [busy, setBusy] = useState(false)

  const load = (obj: K8sObject) => {
    const next = toYaml(obj)
    setSnapshot((s) => ({ text: next, version: s.version + 1 }))
    setText(next)
  }
  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError(undefined)
    setSaved(false)
    try { await fn() } catch (e) { setError(e as Error) }
    setBusy(false)
  }
  const save = () => run(async () => {
    const docs = parseYaml(text)
    if (docs.length !== 1) throw new Error('Expected exactly one object')
    load(await replace(path, docs[0]))
    setSaved(true)
  })
  const reload = () => run(async () => load(await k8s<K8sObject>(path)))

  return (
    <div className="card">
      <YamlEditor key={snapshot.version} initial={snapshot.text} onChange={(t) => { setText(t); setSaved(false) }} />
      <ErrorAlert error={error} />
      {saved && <div className="alert alert-ok">Saved</div>}
      <div className="toolbar">
        <button className="btn btn-primary" disabled={busy || text === snapshot.text} onClick={save}>Save</button>
        <button className="btn" disabled={busy} onClick={reload}>Reload</button>
      </div>
    </div>
  )
}

const REVISION = 'deployment.kubernetes.io/revision'
const revision = (o: K8sObject) => Number(o.metadata.annotations?.[REVISION] ?? 0)

/** ReplicaSets owned by a Deployment, the newest revision first. */
function ReplicaSetsTab({ obj }: { obj: K8sObject }) {
  const replicasets = byKey('replicasets')!
  const selector = labelSelector(obj.spec?.selector)
  const { data, error, loading, reload } = useK8s<{ items: K8sObject[] }>(
    `${listPath(replicasets, obj.metadata.namespace)}?labelSelector=${encodeURIComponent(selector)}`)
  const actions = useActions(replicasets, reload)
  // The selector may match ReplicaSets of other owners: compare the uid.
  const items = (data?.items ?? [])
    .filter((r) => r.metadata.ownerReferences?.some((o) => o.uid === obj.metadata.uid))
    .sort((a, b) => revision(b) - revision(a))
  const [name, ...rest] = columnsFor(replicasets, false)
  return (
    <div className="card">
      <ErrorAlert error={error} />
      {actions.element}
      {loading && <Loading />}
      {data && (
        <Table
          rows={items}
          rowKey={(o) => o.metadata.uid!}
          empty="No ReplicaSets"
          columns={[name, { title: 'Revision', render: (o) => revision(o) || '—', sort: revision }, ...rest,
            { title: '', render: (o) => <Menu items={actions.items(o)} /> }]}
        />
      )}
    </div>
  )
}

function PodsTab({ def, obj }: { def: ResourceDef; obj: K8sObject }) {
  const pods = byKey('pods')!
  let query: string | null = null
  if (def.key === 'nodes') query = `fieldSelector=${encodeURIComponent(`spec.nodeName=${obj.metadata.name}`)}`
  else {
    const selector = def.key === 'services' ? selectorString(obj.spec?.selector) : labelSelector(obj.spec?.selector)
    if (selector) query = `labelSelector=${encodeURIComponent(selector)}`
  }
  const { data, error, loading, reload } = useK8s<{ items: K8sObject[] }>(query && `${listPath(pods, obj.metadata.namespace)}?${query}`)
  const actions = useActions(pods, reload)
  const usage = useUsage('pods', obj.metadata.namespace)
  const [filter, setFilter] = useState('')
  const needle = filter.trim().toLowerCase()
  // Pods of a node come from every project, so the project is searched too.
  const items = (data?.items ?? []).filter((o) =>
    !needle || `${o.metadata.name} ${o.metadata.namespace ?? ''}`.toLowerCase().includes(needle))
  return (
    <div className="card">
      {!query && <div className="empty">This object has no pod selector</div>}
      {query && (
        <div className="toolbar">
          <input type="search" className="filter-name" aria-label="Filter pods"
            placeholder={def.key === 'nodes' ? 'Filter by name or project…' : 'Filter by name…'}
            value={filter} onChange={(e) => setFilter(e.target.value)} />
          <span className="muted">{data && (needle ? `Shown: ${items.length} of ${data.items.length}` : `Total: ${data.items.length}`)}</span>
        </div>
      )}
      <ErrorAlert error={error} />
      {actions.element}
      {loading && <Loading />}
      {data && (
        <Table
          rows={items}
          empty={needle ? 'No pods match the filter' : 'No pods'}
          rowKey={(o) => o.metadata.uid!}
          columns={[...columnsFor(pods, def.key === 'nodes', usage), { title: '', render: (o) => <Menu items={actions.items(o)} /> }]}
        />
      )}
    </div>
  )
}

function EventsTab({ def, obj }: { def: ResourceDef; obj: K8sObject }) {
  const events = byKey('events')!
  const selector = `involvedObject.name=${obj.metadata.name},involvedObject.kind=${def.kind}`
  // Events of cluster objects live in various namespaces: search all.
  const { data, error, loading } = useK8s<{ items: K8sObject[] }>(
    `${listPath(events, obj.metadata.namespace)}?fieldSelector=${encodeURIComponent(selector)}`)
  const items = [...(data?.items ?? [])].sort((a, b) => eventTime(b).localeCompare(eventTime(a)))
  return (
    <div className="card">
      <ErrorAlert error={error} />
      {loading && <Loading />}
      {data && <Table rows={items} rowKey={(o) => o.metadata.uid!} columns={columnsFor(events, false)} empty="No events" />}
    </div>
  )
}
