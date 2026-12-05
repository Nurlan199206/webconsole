import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { getClusterInfo, getMetrics, type ClusterInfo, type Metrics } from '../api'
import Spark from '../components/Spark'
import { ErrorAlert, Status, StatusIcon, statusTone } from '../components/common'
import Utilization, { clusterRows } from '../components/Utilization'
import { useK8s, useMe, useProject, useTitle } from '../hooks'
import { age, detailsUrl, eventTime, formatCpu, formatMemory, listPath, nodeStatus, parseQuantity, podStatus, restarts, type K8sObject } from '../k8s'
import { byKey } from '../resourceDefs'

type List = { items: K8sObject[] }

/** One line of the Inventory card: the number and the kind, with the count of items in each state at the right. */
function Inventory({ to, title, list, error, classify }: {
  to: string
  title: string
  list?: List
  error?: Error
  classify?: (o: K8sObject) => string
}) {
  const tones = { good: 0, busy: 0, bad: 0 }
  const names: Record<string, string[]> = { good: [], busy: [], bad: [] }
  if (classify) for (const o of list?.items ?? []) {
    const status = classify(o)
    const tone = statusTone(status) || 'busy'
    tones[tone as keyof typeof tones]++
    if (!names[tone].includes(status)) names[tone].push(status)
  }
  const icon = { good: 'check', busy: 'progress', bad: 'error' } as const
  return (
    <div className="ov-inv">
      <Link to={to}><b>{list ? list.items.length : error ? '—' : '…'}</b> {title}</Link>
      {error && <span className="muted" title={error.message}>Unavailable</span>}
      <span className="ov-inv-states">
        {(['bad', 'busy', 'good'] as const).filter((t) => tones[t]).map((t) => (
          <span key={t} title={names[t].join(', ')}><StatusIcon name={icon[t]} />{tones[t]}</span>
        ))}
      </span>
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

type Ongoing = { key: string; kind: string; name: string; to: string; note: string }

/** What is changing right now: rollouts, pods that start or stop, running jobs. */
function ongoing(lists: { deployments?: K8sObject[]; statefulsets?: K8sObject[]; daemonsets?: K8sObject[]; pods?: K8sObject[]; jobs?: K8sObject[] }): Ongoing[] {
  const out: Ongoing[] = []
  const rollout = (kind: string, key: string, o: K8sObject, ready: number, want: number) => {
    if (want > 0 && ready < want)
      out.push({ key: `${key}/${o.metadata.uid}`, kind, name: `${o.metadata.namespace}/${o.metadata.name}`, to: detailsUrl(key, o.metadata.namespace, o.metadata.name), note: `${ready} of ${want} ready` })
  }
  for (const d of lists.deployments ?? []) rollout('Deployment', 'deployments', d, d.status?.readyReplicas ?? 0, d.spec?.replicas ?? 0)
  for (const d of lists.statefulsets ?? []) rollout('StatefulSet', 'statefulsets', d, d.status?.readyReplicas ?? 0, d.spec?.replicas ?? 0)
  for (const d of lists.daemonsets ?? []) rollout('DaemonSet', 'daemonsets', d, d.status?.numberReady ?? 0, d.status?.desiredNumberScheduled ?? 0)
  for (const j of lists.jobs ?? [])
    if (j.status?.active > 0)
      out.push({ key: `j/${j.metadata.uid}`, kind: 'Job', name: `${j.metadata.namespace}/${j.metadata.name}`, to: detailsUrl('jobs', j.metadata.namespace, j.metadata.name), note: `${j.status.active} running` })
  for (const p of lists.pods ?? []) {
    const status = podStatus(p)
    if (statusTone(status) === 'busy')
      out.push({ key: `p/${p.metadata.uid}`, kind: 'Pod', name: `${p.metadata.namespace}/${p.metadata.name}`, to: detailsUrl('pods', p.metadata.namespace, p.metadata.name), note: status })
  }
  return out
}

/** The same graphs the Utilization card draws, read once more for the big numbers. */
function useClusterMetrics(): Metrics | undefined {
  const [metrics, setMetrics] = useState<Metrics>()
  useEffect(() => {
    const ctrl = new AbortController()
    let timer: number | undefined
    const run = async () => {
      if (!document.hidden) {
        try { const m = await getMetrics('cluster', '1h', ctrl.signal); if (!ctrl.signal.aborted) setMetrics(m) } catch { /* no rights or no Prometheus: the tiles fall back to metrics-server */ }
      }
      if (!ctrl.signal.aborted) timer = window.setTimeout(run, 30_000)
    }
    run()
    return () => { ctrl.abort(); clearTimeout(timer) }
  }, [])
  return metrics
}

/** The address of the API server and the end of its certificate; read once, the certificate changes rarely. */
function useClusterInfo(): ClusterInfo | undefined {
  const [info, setInfo] = useState<ClusterInfo>()
  useEffect(() => {
    const ctrl = new AbortController()
    getClusterInfo(ctrl.signal).then(setInfo, () => {})
    return () => ctrl.abort()
  }, [])
  return info
}

const DAY = 86_400_000

const rate = (v: number) => (v >= 2 ** 20 ? `${formatMemory(v)}/s` : v >= 1024 ? `${(v / 1024).toFixed(1)} KiB/s` : `${Math.round(v)} B/s`)
const last = (m: Metrics | undefined, key: string) => { const p = m?.series?.[key]?.points; return p?.length ? p[p.length - 1][1] : undefined }
const points = (m: Metrics | undefined, key: string) => m?.series?.[key]?.points

function Tile({ label, value, total, spark, format }: { label: string; value?: number; total?: string; spark?: [number, number][]; format: (v: number) => string }) {
  return (
    <div className="ov-tile">
      <div className="muted">{label}</div>
      <div className="ov-tile-value">{value === undefined ? '—' : format(value)}</div>
      <div className="ov-tile-foot"><span className="muted">{total}</span>{spark && <Spark points={spark} format={format} label={label} />}</div>
    </div>
  )
}

/** A short list with a bar behind each share, for the top consumers. */
function Top({ title, rows, format }: { title: string; rows: { key: string; name: string; to?: string; value: number }[]; format: (v: number) => string }) {
  const max = Math.max(...rows.map((r) => r.value), 0) || 1
  return (
    <>
      <h3>{title}</h3>
      {rows.length ? rows.map((r) => (
        <div className="ov-top" key={r.key}>
          {r.to ? <Link to={r.to}>{r.name}</Link> : <span>{r.name}</span>}
          <span className="stat-bar" aria-hidden><span style={{ width: `${(r.value / max) * 100}%` }} /></span>
          <b className="ov-top-n">{format(r.value)}</b>
        </div>
      )) : <div className="muted">No data</div>}
    </>
  )
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0)
const cores = (v: number) => `${v.toFixed(2)} CPU`
const gib = (v: number) => `${(v / 2 ** 30).toFixed(1)} GiB`

const extraKinds: { key: string; title: string; classify?: (o: K8sObject) => string }[] = [
  { key: 'statefulsets', title: 'StatefulSets', classify: (o) => ((o.status?.readyReplicas ?? 0) >= (o.spec?.replicas ?? 0) ? 'Available' : 'Progressing') },
  { key: 'daemonsets', title: 'DaemonSets', classify: (o) => ((o.status?.numberReady ?? 0) >= (o.status?.desiredNumberScheduled ?? 0) ? 'Available' : 'Progressing') },
  { key: 'jobs', title: 'Jobs', classify: (o) => (o.status?.failed ? 'Failed' : o.status?.active ? 'Progressing' : 'Complete') },
  { key: 'cronjobs', title: 'CronJobs' },
  { key: 'services', title: 'Services' },
  { key: 'ingresses', title: 'Ingresses' },
  { key: 'routes', title: 'Routes' },
  { key: 'persistentvolumes', title: 'PersistentVolumes', classify: (o) => o.status?.phase },
  { key: 'storageclasses', title: 'StorageClasses' },
  { key: 'configmaps', title: 'ConfigMaps' },
]

const unique = (values: (string | undefined)[]) => [...new Set(values.filter(Boolean))].join(', ') || '—'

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
  const events = useK8s<List>(listPath(byKey('events')!, ns), 15000)
  const usage = useK8s<{ items: { usage: { cpu: string; memory: string } }[] }>('/apis/metrics.k8s.io/v1beta1/nodes', 15000)
  const podUsage = useK8s<{ items: { metadata: { name: string; namespace: string }; containers: { usage: { cpu: string; memory: string } }[] }[] }>(
    `/apis/metrics.k8s.io/v1beta1/${ns ? `namespaces/${ns}/` : ''}pods`, 15000)
  const metrics = useClusterMetrics()
  const cluster = useClusterInfo()

  // The rest of the inventory is read less often; each kind is its own request and may be missing or forbidden.
  const extras = {
    statefulsets: useK8s<List>(listPath(byKey('statefulsets')!, ns), 30000),
    daemonsets: useK8s<List>(listPath(byKey('daemonsets')!, ns), 30000),
    jobs: useK8s<List>(listPath(byKey('jobs')!, ns), 30000),
    cronjobs: useK8s<List>(listPath(byKey('cronjobs')!, ns), 30000),
    services: useK8s<List>(listPath(byKey('services')!, ns), 30000),
    ingresses: useK8s<List>(listPath(byKey('ingresses')!, ns), 30000),
    routes: useK8s<List>(listPath(byKey('routes')!, ns), 30000),
    persistentvolumes: useK8s<List>(listPath(byKey('persistentvolumes')!), 30000),
    storageclasses: useK8s<List>(listPath(byKey('storageclasses')!), 30000),
    configmaps: useK8s<List>(listPath(byKey('configmaps')!, ns), 30000),
  }

  // Cluster load is computed from all pods, ignoring the project filter.
  const allPods = useK8s<List>(ns ? '/api/v1/pods' : null, 15000)
  const clusterPods = (ns ? allPods.data : pods.data)?.items
    .filter((p) => p.spec?.nodeName && !['Succeeded', 'Failed'].includes(p.status?.phase))
  const requests = (key: 'cpu' | 'memory') =>
    sum((clusterPods ?? []).flatMap((p) => p.spec.containers.map((c: any) => parseQuantity(c.resources?.requests?.[key]))))
  const allocatable = (key: 'cpu' | 'memory') => sum((nodes.data?.items ?? []).map((n) => parseQuantity(n.status?.allocatable?.[key])))

  const recent = [...(events.data?.items ?? [])].sort((a, b) => eventTime(b).localeCompare(eventTime(a))).slice(0, 50)

  const attention = nodes.data && pods.data && pvcs.data ? problems(nodes.data.items, pods.data.items, pvcs.data.items) : undefined
  const running = ongoing({
    deployments: deployments.data?.items, statefulsets: extras.statefulsets.data?.items, daemonsets: extras.daemonsets.data?.items,
    pods: pods.data?.items, jobs: extras.jobs.data?.items,
  })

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

  // Top consumers: pods by metrics-server, projects by the number of pods.
  const podTotals = (podUsage.data?.items ?? []).map((p) => ({
    key: `${p.metadata.namespace}/${p.metadata.name}`,
    name: `${p.metadata.namespace}/${p.metadata.name}`,
    to: detailsUrl('pods', p.metadata.namespace, p.metadata.name),
    cpu: sum(p.containers.map((c) => parseQuantity(c.usage?.cpu))),
    memory: sum(p.containers.map((c) => parseQuantity(c.usage?.memory))),
  }))
  const topBy = (key: 'cpu' | 'memory') => [...podTotals].sort((a, b) => b[key] - a[key]).slice(0, 5).map((p) => ({ key: p.key, name: p.name, to: p.to, value: p[key] }))
  const perProject = new Map<string, number>()
  for (const p of pods.data?.items ?? []) perProject.set(p.metadata.namespace!, (perProject.get(p.metadata.namespace!) ?? 0) + 1)
  const topProjects = [...perProject].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, n]) => ({ key: name, name, to: detailsUrl('namespaces', undefined, name), value: n }))

  // The tiles: Prometheus when there is one, otherwise what metrics-server knows.
  const prom = metrics?.configured ? metrics : undefined
  const usedCpu = last(prom, 'cpu') ?? (usage.data ? sum(usage.data.items.map((n) => parseQuantity(n.usage.cpu))) : undefined)
  const usedMem = last(prom, 'memory') ?? (usage.data ? sum(usage.data.items.map((n) => parseQuantity(n.usage.memory))) : undefined)
  const net = prom ? (last(prom, 'networkIn') ?? 0) + (last(prom, 'networkOut') ?? 0) : undefined
  const fsTotal = last(prom, 'filesystemTotal')

  const clusterMeters = nodes.data && clusterPods && (
    <>
      <Meter label="CPU: requests" value={requests('cpu')} total={allocatable('cpu')} format={cores} />
      <Meter label="Memory: requests" value={requests('memory')} total={allocatable('memory')} format={gib} />
      {usage.data ? (
        <>
          <Meter label="CPU: usage" value={sum(usage.data.items.map((n) => parseQuantity(n.usage.cpu)))} total={allocatable('cpu')} format={cores} />
          <Meter label="Memory: usage" value={sum(usage.data.items.map((n) => parseQuantity(n.usage.memory)))} total={allocatable('memory')} format={gib} />
        </>
      ) : usage.error && <div className="muted">Actual usage is unavailable (metrics-server is required).</div>}
    </>
  )

  // The Status card: one line per area.
  const area = (kind: string, ok: string) => {
    const n = attention?.filter((a) => a.kind === kind).length
    return n === undefined ? { icon: 'pending' as const, text: '…' }
      : n ? { icon: 'warning' as const, text: `${n} need${n === 1 ? 's' : ''} attention` } : { icon: 'check' as const, text: ok }
  }
  const notReady = nodes.data?.items.filter((n) => nodeStatus(n).startsWith('NotReady')).length ?? 0
  const days = cluster?.apiCertExpires ? Math.floor((Date.parse(cluster.apiCertExpires) - Date.now()) / DAY) : undefined
  const certificate = days === undefined
    ? { icon: (cluster ? 'info' : 'pending') as 'info' | 'pending', text: cluster ? 'Expiry is unknown' : '…' }
    : days < 0 ? { icon: 'error' as const, text: `API server certificate expired ${-days} days ago` }
    : days < 30 ? { icon: 'warning' as const, text: `API server certificate expires in ${days} days` }
    : { icon: 'check' as const, text: `API server certificate is valid for ${days} days` }
  const health = [
    { name: 'Cluster', ...(attention === undefined ? { icon: 'pending' as const, text: '…' } : attention.length ? { icon: 'warning' as const, text: 'Needs attention' } : { icon: 'check' as const, text: 'Cluster is healthy' }) },
    { name: 'API server', ...(version.data ? { icon: 'check' as const, text: `Reachable, ${version.data.gitVersion}` } : version.error ? { icon: 'error' as const, text: 'Unreachable' } : { icon: 'pending' as const, text: '…' }) },
    { name: 'Certificates', ...certificate },
    { name: 'Nodes', ...(nodes.data ? (notReady ? { icon: 'warning' as const, text: `${nodes.data.items.length - notReady} of ${nodes.data.items.length} ready` } : { icon: 'check' as const, text: `All ${nodes.data.items.length} ready` }) : { icon: 'pending' as const, text: '…' }) },
    { name: 'Pods', ...area('Pod', 'All pods are healthy') },
    { name: 'Volumes', ...area('PVC', 'All volume claims are bound') },
    { name: 'Metrics', ...(usage.data ? { icon: 'check' as const, text: 'metrics-server is available' } : usage.error ? { icon: 'warning' as const, text: 'metrics-server is not available' } : { icon: 'pending' as const, text: '…' }) },
    { name: 'Prometheus', ...(metrics ? (metrics.configured ? { icon: 'check' as const, text: 'Graphs are available' } : { icon: 'info' as const, text: 'Not configured' }) : { icon: 'pending' as const, text: '…' }) },
  ]

  const items = nodes.data?.items ?? []
  const oldest = (namespaces.data?.items ?? []).map((n) => n.metadata.creationTimestamp ?? '').filter(Boolean).sort()[0]
  const info = (pick: (n: any) => string | undefined) => unique(items.map((n) => pick(n.status?.nodeInfo)))

  return (
    <div className="overview">
      <div className="page-head"><h1>Overview</h1></div>
      <div className="ov-grid">
        <div className="ov-col">
          <div className="card">
            <h2>Details</h2>
            <dl className="ov-details">
              <div><dt>Cluster name</dt><dd>{me.clusterName}</dd></div>
              <div><dt>API server</dt><dd>{cluster?.apiServer ?? '—'}</dd></div>
              <div><dt>Kubernetes version</dt><dd>{version.data?.gitVersion ?? '—'}</dd></div>
              <div><dt>Platform</dt><dd>{version.data?.platform ?? '—'}</dd></div>
              <div><dt>Cluster age</dt><dd>{oldest ? age(oldest) : '—'}</dd></div>
              <div><dt>Nodes</dt><dd>{nodes.data ? `${items.length}: ${allocatable('cpu')} CPU, ${gib(allocatable('memory'))} memory` : '—'}</dd></div>
              <div><dt>API certificate expires</dt><dd>{cluster?.apiCertExpires ? new Date(cluster.apiCertExpires).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '—'}</dd></div>
              <div><dt>Operating system</dt><dd>{info((i) => i?.osImage)}</dd></div>
              <div><dt>Kernel</dt><dd>{info((i) => i?.kernelVersion)}</dd></div>
              <div><dt>Container runtime</dt><dd>{info((i) => i?.containerRuntimeVersion)}</dd></div>
              <div><dt>User</dt><dd>{me.user.username}</dd></div>
            </dl>
            <ErrorAlert error={version.error} />
          </div>

          <div className="card">
            <h2>Cluster inventory</h2>
            <Inventory to="/r/nodes" title="Nodes" list={nodes.data} error={nodes.error} classify={nodeStatus} />
            <Inventory to="/r/namespaces" title="Projects" list={namespaces.data} error={namespaces.error} />
            <Inventory to="/r/pods" title="Pods" list={pods.data} error={pods.error} classify={podStatus} />
            <Inventory to="/r/deployments" title="Deployments" list={deployments.data} error={deployments.error}
              classify={(d) => ((d.status?.readyReplicas ?? 0) >= (d.spec?.replicas ?? 0) ? 'Available' : 'Progressing')} />
            <Inventory to="/r/persistentvolumeclaims" title="PersistentVolumeClaims" list={pvcs.data} error={pvcs.error} classify={(p) => p.status?.phase} />
            {extraKinds.map((k) => {
              const f = extras[k.key as keyof typeof extras]
              // Routes exist on OpenShift only.
              if (k.key === 'routes' && (f.error as { status?: number } | undefined)?.status === 404) return null
              return <Inventory key={k.key} to={`/r/${k.key}`} title={k.title} list={f.data} error={f.error} classify={k.classify} />
            })}
          </div>
        </div>

        <div className="ov-col">
          <div className="card">
            <h2>Status</h2>
            <div className="ov-health">
              {health.map((h) => (
                <div key={h.name}><span className="ov-health-name">{h.name}</span><StatusIcon name={h.icon} /><span>{h.text}</span></div>
              ))}
            </div>
            {attention && attention.length > 0 && (
              <ul className="attention">
                {attention.slice(0, 10).map((a) => (
                  <li key={a.key}>
                    <Status value={a.status} />
                    <span className="muted">{a.kind}</span>
                    <Link to={a.to}>{a.name}</Link>
                    {a.note && <span className="muted">{a.note}</span>}
                  </li>
                ))}
                {attention.length > 10 && <li className="muted">and {attention.length - 10} more</li>}
              </ul>
            )}
          </div>

          <div className="card">
            <h2>Cluster utilization</h2>
            <div className="ov-tiles">
              <Tile label="CPU" value={usedCpu} total={allocatable('cpu') ? `of ${allocatable('cpu')} cores` : undefined} spark={points(prom, 'cpu')} format={formatCpu} />
              <Tile label="Memory" value={usedMem} total={allocatable('memory') ? `of ${gib(allocatable('memory'))}` : undefined} spark={points(prom, 'memory')} format={formatMemory} />
              {prom && <Tile label="Filesystem" value={last(prom, 'filesystem')} total={fsTotal ? `of ${formatMemory(fsTotal)}` : undefined} spark={points(prom, 'filesystem')} format={formatMemory} />}
              {prom && <Tile label="Network" value={net} total="in + out" spark={points(prom, 'networkIn')} format={rate} />}
            </div>
            {clusterMeters}
            {busiest.length > 0 && (
              <>
                <h3>Top nodes</h3>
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
              </>
            )}
          </div>

          <div className="card">
            <h2>Top consumers</h2>
            {podUsage.data ? (
              <>
                <Top title="Pods by CPU" rows={topBy('cpu')} format={formatCpu} />
                <Top title="Pods by memory" rows={topBy('memory')} format={formatMemory} />
              </>
            ) : <div className="muted">{podUsage.error ? 'Needs metrics-server.' : '…'}</div>}
            {!ns && <Top title="Projects by pods" rows={topProjects} format={(v) => String(v)} />}
          </div>
          {/* Graphs from Prometheus; nothing is shown when it is not configured. */}
          <Utilization path="cluster" rows={clusterRows} unconfigured={<></>} />
        </div>

        <div className="ov-col">
          <div className="card ov-activity">
            <h2>Activity</h2>
            <h3 className="ov-first">Ongoing</h3>
            {!pods.data ? <div className="muted">…</div> : running.length === 0 ? (
              <div className="muted attention-ok"><StatusIcon name="check" /> Nothing is changing</div>
            ) : (
              <ul className="ov-events">
                {running.slice(0, 10).map((r) => (
                  <li key={r.key}>
                    <StatusIcon name="progress" />
                    <div>
                      <div className="ov-ev-head"><Link to={r.to}>{r.name}</Link></div>
                      <div className="muted">{r.kind}: {r.note}</div>
                    </div>
                  </li>
                ))}
                {running.length > 10 && <li className="muted">and {running.length - 10} more</li>}
              </ul>
            )}
            <div className="ov-card-sub"><h3>Recent events</h3><Link to="/r/events">View events</Link></div>
            <ErrorAlert error={events.error} />
            {events.data && (recent.length ? (
              <ul className="ov-events ov-recent">
                {recent.map((e) => (
                  <li key={e.metadata.uid}>
                    <StatusIcon name={e.type === 'Warning' ? 'warning' : 'info'} />
                    <div>
                      <div className="ov-ev-head">
                        <span>{e.involvedObject?.kind} {e.involvedObject?.name}</span>
                        <time className="muted">{age(eventTime(e))} ago</time>
                      </div>
                      <div className="ov-ev-msg">{e.message}</div>
                    </div>
                  </li>
                ))}
              </ul>
            ) : <div className="muted">No events</div>)}
          </div>
        </div>
      </div>
    </div>
  )
}
