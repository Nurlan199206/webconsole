import { Link } from 'react-router-dom'
import { ErrorAlert, Status, StatusIcon, statusTone } from '../components/common'
import Utilization, { clusterRows } from '../components/Utilization'
import { Table } from '../components/Table'
import { columnsFor } from '../columns'
import { useK8s, useMe, useProject, useTitle } from '../hooks'
import { detailsUrl, eventTime, listPath, nodeStatus, parseQuantity, podStatus, restarts, type K8sObject } from '../k8s'
import { byKey } from '../resourceDefs'

type List = { items: K8sObject[] }

function Card({ to, title, list, error, classify }: {
  to: string
  title: string
  list?: List
  error?: Error
  classify?: (o: K8sObject) => string
}) {
  const groups = new Map<string, number>()
  if (classify) for (const o of list?.items ?? []) groups.set(classify(o), (groups.get(classify(o)) ?? 0) + 1)
  return (
    <div className="card stat">
      <Link to={to} className="stat-title">{title}</Link>
      <div className="stat-value">{list ? list.items.length : error ? '—' : '…'}</div>
      {error && <div className="muted" title={error.message}>Unavailable</div>}
      {[...groups].sort((a, b) => b[1] - a[1]).map(([status, n]) => (
        <div className="stat-row" key={status}>
          <Status value={status} />
          {/* the share of all items fills the gap between the label and the number */}
          <span className={`stat-bar ${statusTone(status)}`} aria-hidden><span style={{ width: `${(n / (list?.items.length || 1)) * 100}%` }} /></span>
          <b className="stat-n">{n}</b>
        </div>
      ))}
    </div>
  )
}

function Meter({ label, value, total, format }: { label: string; value: number; total: number; format: (v: number) => string }) {
  const pct = total ? (value / total) * 100 : 0
  return (
    <div className="meter">
      <div className="stat-row">
        <span>{label}{pct > 90 && <b> ⚠ almost full</b>}</span>
        <span>{format(value)} of {format(total)} ({pct.toFixed(0)}%)</span>
      </div>
      <div className="meter-track" role="meter" aria-label={label} aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
        <div className="meter-fill" style={{ width: `${Math.min(100, pct)}%` }} />
      </div>
    </div>
  )
}

type Problem = { key: string; kind: string; name: string; to: string; status: string; note?: string }

/** What needs a look: broken pods, nodes that are not ready or under pressure, stuck volumes. */
function problems(nodes: K8sObject[], pods: K8sObject[], pvcs: K8sObject[]): Problem[] {
  const out: Problem[] = []
  for (const n of nodes) {
    const status = nodeStatus(n)
    const pressure = (n.status?.conditions ?? []).filter((c: any) => /Pressure$/.test(c.type) && c.status === 'True').map((c: any) => c.type)
    if (status.startsWith('NotReady') || pressure.length)
      out.push({ key: `n/${n.metadata.name}`, kind: 'Node', name: n.metadata.name, to: detailsUrl('nodes', undefined, n.metadata.name), status: pressure.length ? pressure.join(', ') : status })
  }
  for (const p of pods) {
    const status = podStatus(p)
    const r = restarts(p)
    if (statusTone(status) === 'bad' || (status === 'Running' && r >= 5))
      out.push({ key: `p/${p.metadata.uid}`, kind: 'Pod', name: `${p.metadata.namespace}/${p.metadata.name}`, to: detailsUrl('pods', p.metadata.namespace, p.metadata.name), status, note: r ? `${r} restarts` : undefined })
  }
  for (const c of pvcs) {
    const phase = c.status?.phase
    if (phase === 'Pending' || phase === 'Lost')
      out.push({ key: `c/${c.metadata.uid}`, kind: 'PVC', name: `${c.metadata.namespace}/${c.metadata.name}`, to: detailsUrl('persistentvolumeclaims', c.metadata.namespace, c.metadata.name), status: phase })
  }
  return out
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)
const cores = (v: number) => `${v.toFixed(2)} CPU`
const gib = (v: number) => `${(v / 2 ** 30).toFixed(1)} GiB`

export default function Overview() {
  const { ns } = useProject()
  const { me } = useMe()
  useTitle('Overview')

  const version = useK8s<{ gitVersion: string; platform: string }>('/version', 0)
  const nodes = useK8s<List>('/api/v1/nodes', 15000)
  const namespaces = useK8s<List>('/api/v1/namespaces', 15000)
  const pods = useK8s<List>(listPath(byKey('pods')!, ns), 15000)
  const deployments = useK8s<List>(listPath(byKey('deployments')!, ns), 15000)
  const pvcs = useK8s<List>(listPath(byKey('persistentvolumeclaims')!, ns), 15000)
  const events = useK8s<List>(`${listPath(byKey('events')!, ns)}?fieldSelector=type%3DWarning`, 15000)
  const usage = useK8s<{ items: { usage: { cpu: string; memory: string } }[] }>('/apis/metrics.k8s.io/v1beta1/nodes', 15000)

  // Cluster load is computed from all pods, ignoring the project filter.
  const allPods = useK8s<List>(ns ? '/api/v1/pods' : null, 15000)
  const clusterPods = (ns ? allPods.data : pods.data)?.items
    .filter((p) => p.spec?.nodeName && !['Succeeded', 'Failed'].includes(p.status?.phase))
  const requests = (key: 'cpu' | 'memory') =>
    sum((clusterPods ?? []).flatMap((p) => p.spec.containers.map((c: any) => parseQuantity(c.resources?.requests?.[key]))))
  const allocatable = (key: 'cpu' | 'memory') => sum((nodes.data?.items ?? []).map((n) => parseQuantity(n.status?.allocatable?.[key])))

  const warnings = [...(events.data?.items ?? [])].sort((a, b) => eventTime(b).localeCompare(eventTime(a))).slice(0, 15)

  const attention = nodes.data && pods.data && pvcs.data ? problems(nodes.data.items, pods.data.items, pvcs.data.items) : undefined

  // The most loaded nodes by CPU share of what is allocatable.
  const busiest = usage.data && nodes.data ? nodes.data.items
    .map((n) => {
      const u = (usage.data!.items as any[]).find((x) => x.metadata?.name === n.metadata.name)?.usage
      const cpu = u ? parseQuantity(u.cpu) / (parseQuantity(n.status?.allocatable?.cpu) || 1) : 0
      const mem = u ? parseQuantity(u.memory) / (parseQuantity(n.status?.allocatable?.memory) || 1) : 0
      return { name: n.metadata.name as string, cpu, mem, known: !!u }
    })
    .filter((n) => n.known)
    .sort((a, b) => b.cpu - a.cpu)
    .slice(0, 5) : []

  const clusterMeters = nodes.data && clusterPods && (
      <div className="card">
        <h2>Cluster resources</h2>
        <Meter label="CPU: requests" value={requests('cpu')} total={allocatable('cpu')} format={cores} />
        <Meter label="Memory: requests" value={requests('memory')} total={allocatable('memory')} format={gib} />
        {usage.data ? (
          <>
            <Meter label="CPU: usage" value={sum(usage.data.items.map((n) => parseQuantity(n.usage.cpu)))} total={allocatable('cpu')} format={cores} />
            <Meter label="Memory: usage" value={sum(usage.data.items.map((n) => parseQuantity(n.usage.memory)))} total={allocatable('memory')} format={gib} />
          </>
        ) : usage.error && <div className="muted">Actual usage is unavailable (metrics-server is required).</div>}
      </div>
    )

  return (
    <div className="overview">
      <div className="page-head"><h1>Overview</h1></div>
      <div className="card">
        <h2>Cluster</h2>
        <dl className="fields">
          <div><dt>Name</dt><dd>{me.clusterName}</dd></div>
          <div><dt>Kubernetes version</dt><dd>{version.data?.gitVersion ?? '—'}</dd></div>
          <div><dt>Platform</dt><dd>{version.data?.platform ?? '—'}</dd></div>
          <div><dt>User</dt><dd>{me.user.username}</dd></div>
        </dl>
        <ErrorAlert error={version.error} />
      </div>

      <div className="grid">
        <Card to="/r/nodes" title="Nodes" list={nodes.data} error={nodes.error} classify={nodeStatus} />
        <Card to="/r/namespaces" title="Projects" list={namespaces.data} error={namespaces.error} />
        <Card to="/r/pods" title="Pods" list={pods.data} error={pods.error} classify={podStatus} />
        <Card to="/r/deployments" title="Deployments" list={deployments.data} error={deployments.error}
          classify={(d) => ((d.status?.readyReplicas ?? 0) >= (d.spec?.replicas ?? 0) ? 'Available' : 'Progressing')} />
        <Card to="/r/persistentvolumeclaims" title="PersistentVolumeClaims" list={pvcs.data} error={pvcs.error} classify={(p) => p.status?.phase} />
      </div>

      <div className="card">
        <h2>Needs attention</h2>
        {!attention ? <div className="muted">…</div> : attention.length === 0 ? (
          <div className="muted attention-ok"><StatusIcon name="check" /> Nothing needs attention</div>
        ) : (
          <ul className="attention">
            {attention.slice(0, 20).map((a) => (
              <li key={a.key}>
                <Status value={a.status} />
                <span className="muted">{a.kind}</span>
                <Link to={a.to}>{a.name}</Link>
                {a.note && <span className="muted">{a.note}</span>}
              </li>
            ))}
            {attention.length > 20 && <li className="muted">and {attention.length - 20} more</li>}
          </ul>
        )}
      </div>

      {clusterMeters}
      {busiest.length > 0 && (
        <div className="card">
          <h2>Busiest nodes</h2>
          {busiest.map((n) => (
            <div className="busy-node" key={n.name}>
              <Link to={detailsUrl('nodes', undefined, n.name)}>{n.name}</Link>
              <span>CPU</span>
              <span className={`stat-bar ${n.cpu > 0.9 ? 'bad' : n.cpu > 0.75 ? 'busy' : 'good'}`}><span style={{ width: `${Math.min(100, n.cpu * 100)}%` }} /></span>
              <b className="stat-n">{(n.cpu * 100).toFixed(0)}%</b>
              <span>Memory</span>
              <span className={`stat-bar ${n.mem > 0.9 ? 'bad' : n.mem > 0.75 ? 'busy' : 'good'}`}><span style={{ width: `${Math.min(100, n.mem * 100)}%` }} /></span>
              <b className="stat-n">{(n.mem * 100).toFixed(0)}%</b>
            </div>
          ))}
        </div>
      )}
      {/* Graphs from Prometheus; nothing is shown when it is not configured. */}
      <Utilization path="cluster" rows={clusterRows} unconfigured={<></>} />

      <div className="card">
        <h2>Recent warnings</h2>
        <ErrorAlert error={events.error} />
        {events.data && <Table rows={warnings} rowKey={(o) => o.metadata.uid!} columns={columnsFor(byKey('events')!, !ns)} empty="No warnings" />}
      </div>
    </div>
  )
}
