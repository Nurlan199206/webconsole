export interface K8sObject {
  apiVersion?: string
  kind?: string
  metadata: {
    name: string
    namespace?: string
    uid?: string
    creationTimestamp?: string
    deletionTimestamp?: string
    resourceVersion?: string
    labels?: Record<string, string>
    annotations?: Record<string, string>
    ownerReferences?: { kind: string; name: string; apiVersion: string; uid?: string }[]
    managedFields?: unknown
    [k: string]: unknown
  }
  spec?: any
  status?: any
  [k: string]: any
}

export interface ResourceDef {
  key: string
  group: string
  version: string
  plural: string
  kind: string
  namespaced: boolean
}

export const apiBase = (d: Pick<ResourceDef, 'group' | 'version'>) =>
  d.group ? `/apis/${d.group}/${d.version}` : `/api/${d.version}`

export function listPath(d: ResourceDef, ns?: string): string {
  const scope = d.namespaced && ns ? `/namespaces/${encodeURIComponent(ns)}` : ''
  return `${apiBase(d)}${scope}/${d.plural}`
}

export const itemPath = (d: ResourceDef, ns: string | undefined, name: string) =>
  `${listPath(d, ns)}/${encodeURIComponent(name)}`

export const detailsUrl = (key: string, ns: string | undefined, name: string) =>
  `/r/${key}/${ns || '-'}/${encodeURIComponent(name)}`

export function age(ts?: string, now = Date.now()): string {
  if (!ts) return '—'
  const s = Math.max(0, Math.floor((now - Date.parse(ts)) / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
  return `${Math.floor(s / 86400)}d`
}

const units: Record<string, number> = {
  n: 1e-9, u: 1e-6, m: 1e-3, '': 1, k: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15, E: 1e18,
  Ki: 2 ** 10, Mi: 2 ** 20, Gi: 2 ** 30, Ti: 2 ** 40, Pi: 2 ** 50, Ei: 2 ** 60,
}

/** Parses a Kubernetes quantity: "250m", "1Gi", "12e6". */
export function parseQuantity(q?: string | number): number {
  if (q === undefined) return 0
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)([a-zA-Z]*)$/.exec(String(q))
  if (!m || !(m[2] in units)) return 0
  return Number(m[1]) * units[m[2]]
}

/** The address a Route is reachable at. */
export const routeUrl = (r: K8sObject): string | undefined =>
  r.spec?.host ? `${r.spec.tls ? 'https' : 'http'}://${r.spec.host}${r.spec.path ?? ''}` : undefined

/** "Admitted" when a router has accepted the Route. */
export function routeStatus(r: K8sObject): string {
  const admitted = (r.status?.ingress ?? []).flatMap((i: any) => i.conditions ?? []).filter((c: any) => c.type === 'Admitted')
  if (admitted.some((c: any) => c.status === 'True')) return 'Admitted'
  return admitted.length ? 'Rejected' : 'Pending'
}

/** Pod status similar to the kubectl STATUS column. */
export function podStatus(p: K8sObject): string {
  if (p.metadata.deletionTimestamp) return 'Terminating'
  const st = p.status ?? {}
  const inits: any[] = st.initContainerStatuses ?? []
  for (const [i, c] of inits.entries()) {
    if (c.state?.terminated?.exitCode === 0) continue
    const sidecar = p.spec?.initContainers?.find((x: any) => x.name === c.name)?.restartPolicy === 'Always'
    if (sidecar && c.started) continue
    const reason = c.state?.terminated?.reason ?? c.state?.waiting?.reason
    return reason && reason !== 'PodInitializing' ? `Init:${reason}` : `Init:${i}/${p.spec?.initContainers?.length ?? inits.length}`
  }
  const cs: any[] = st.containerStatuses ?? []
  const waiting = cs.find((c) => c.state?.waiting?.reason)
  if (waiting) return waiting.state.waiting.reason
  const failed = cs.find((c) => c.state?.terminated && c.state.terminated.exitCode !== 0)
  if (failed) return failed.state.terminated.reason ?? 'Error'
  if (st.phase === 'Running' && cs.some((c) => !c.ready)) return 'NotReady'
  return st.reason ?? st.phase ?? 'Unknown'
}

export const restarts = (p: K8sObject): number =>
  (p.status?.containerStatuses ?? []).reduce((n: number, c: any) => n + (c.restartCount ?? 0), 0)

export function nodeStatus(n: K8sObject): string {
  const ready = n.status?.conditions?.find((c: any) => c.type === 'Ready')?.status === 'True'
  return `${ready ? 'Ready' : 'NotReady'}${n.spec?.unschedulable ? ', SchedulingDisabled' : ''}`
}

export const nodeRoles = (n: K8sObject): string =>
  Object.keys(n.metadata.labels ?? {})
    .filter((l) => l.startsWith('node-role.kubernetes.io/'))
    .map((l) => l.split('/')[1])
    .join(', ') || 'worker'

export const selectorString = (labels?: Record<string, string>) =>
  Object.entries(labels ?? {}).map(([k, v]) => `${k}=${v}`).join(',')

/** Turns a LabelSelector into a query string. */
export function labelSelector(sel?: { matchLabels?: Record<string, string>; matchExpressions?: any[] }): string {
  const parts = [selectorString(sel?.matchLabels)]
  for (const e of sel?.matchExpressions ?? []) {
    const values = (e.values ?? []).join(',')
    if (e.operator === 'In') parts.push(`${e.key} in (${values})`)
    if (e.operator === 'NotIn') parts.push(`${e.key} notin (${values})`)
    if (e.operator === 'Exists') parts.push(e.key)
    if (e.operator === 'DoesNotExist') parts.push(`!${e.key}`)
  }
  return parts.filter(Boolean).join(',')
}

export const eventTime = (e: K8sObject): string =>
  e.series?.lastObservedTime ?? e.lastTimestamp ?? e.eventTime ?? e.metadata.creationTimestamp ?? ''

export interface Resources { cpu: number; memory: number }

export interface PodOrNodeUsage extends Resources {
  /** per container, pods only */
  containers: Record<string, Resources>
}

export const usageKey = (namespace: string | undefined, name: string) => `${namespace ?? ''}/${name}`

const quantities = (u?: { cpu?: string; memory?: string }): Resources =>
  ({ cpu: parseQuantity(u?.cpu), memory: parseQuantity(u?.memory) })

/** Items of metrics.k8s.io: pods report per container, nodes as a whole. */
export function usageByName(items: any[]): Map<string, PodOrNodeUsage> {
  return new Map(items.map((item) => {
    const containers: Record<string, Resources> = {}
    for (const c of item.containers ?? []) containers[c.name] = quantities(c.usage)
    const total = item.containers
      ? Object.values(containers).reduce((a, b) => ({ cpu: a.cpu + b.cpu, memory: a.memory + b.memory }), { cpu: 0, memory: 0 })
      : quantities(item.usage)
    return [usageKey(item.metadata.namespace, item.metadata.name), { ...total, containers }]
  }))
}

/** Millicores below one core, as kubectl top shows them. */
export const formatCpu = (cores: number) =>
  cores >= 1 ? `${cores.toFixed(2)} cores` : cores > 0 && cores < 0.001 ? '<1m' : `${Math.round(cores * 1000)}m`

export const formatMemory = (bytes: number) =>
  bytes >= 2 ** 30 ? `${(bytes / 2 ** 30).toFixed(2)} GiB` : `${(bytes / 2 ** 20).toFixed(1)} MiB`

/** The heading of a resource list, also shown in the breadcrumbs. */
export const listTitle = (def: ResourceDef) =>
  def.key === 'namespaces' ? 'Projects' : `${def.kind}s`.replace(/ss$/, 'ses').replace(/ys$/, 'ies')
