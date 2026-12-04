import { Link } from 'react-router-dom'
import { Badge, Labels, ResourceLink, Status } from './components/common'
import type { Column } from './components/Table'
import type { Usage } from './hooks'
import type { Sparks } from './api'
import Spark from './components/Spark'
import { age, detailsUrl, eventTime, formatCpu, formatMemory, nodeRoles, nodeStatus, parseQuantity, podStatus, restarts, routeStatus, routeUrl, usageKey, type K8sObject, type ResourceDef } from './k8s'

type Col = Column<K8sObject>

const text = (title: string, get: (o: K8sObject) => string | number | undefined): Col => ({
  title,
  render: (o) => get(o) ?? '—',
  sort: (o) => get(o) ?? '',
})
const status = (get: (o: K8sObject) => string | undefined, title = 'Status'): Col => ({
  title,
  render: (o) => <Status value={get(o)} />,
  sort: (o) => get(o) ?? '',
})
const list = (a?: unknown[]) => a?.join(', ') || undefined
const count = (o?: object) => Object.keys(o ?? {}).length

const nameColumn = (def: ResourceDef): Col => ({
  title: 'Name',
  sort: (o) => o.metadata.name,
  render: (o) => (
    <span className="res-link">
      <Badge kind={def.kind} />
      <Link to={detailsUrl(def.key, o.metadata.namespace, o.metadata.name)}>{o.metadata.name}</Link>
    </span>
  ),
})
const nsColumn: Col = {
  title: 'Project',
  sort: (o) => o.metadata.namespace ?? '',
  render: (o) => <ResourceLink kind="Namespace" name={o.metadata.namespace} />,
}
const ageColumn: Col = {
  title: 'Age',
  render: (o) => <span title={o.metadata.creationTimestamp}>{age(o.metadata.creationTimestamp)}</span>,
  sort: (o) => -Date.parse(o.metadata.creationTimestamp ?? '0'),
}

const ready = (o: K8sObject) => `${o.status?.readyReplicas ?? 0} of ${o.spec?.replicas ?? 0}`
const jobStatus = (o: K8sObject) =>
  o.status?.conditions?.find((c: any) => c.status === 'True' && (c.type === 'Complete' || c.type === 'Failed'))?.type
  ?? (o.spec?.suspend ? 'Suspended' : o.status?.active ? 'Running' : 'Pending')
const roleRef = text('Role', (o) => `${o.roleRef?.kind}/${o.roleRef?.name}`)
const subjects = text('Subjects', (o) => list(o.subjects?.map((s: any) => `${s.kind}: ${s.name}`)))
const accessModes = text('Access', (o) => list(o.spec?.accessModes))

const extra: Record<string, Col[]> = {
  namespaces: [status((o) => o.status?.phase)],
  pods: [
    status(podStatus),
    text('Ready', (o) => `${o.status?.containerStatuses?.filter((c: any) => c.ready).length ?? 0}/${o.spec?.containers?.length ?? 0}`),
    text('Restarts', restarts),
    { title: 'Node', sort: (o) => o.spec?.nodeName ?? '', render: (o) => <ResourceLink kind="Node" name={o.spec?.nodeName} /> },
    text('IP', (o) => o.status?.podIP),
  ],
  deployments: [text('Ready', ready), text('Up-to-date', (o) => o.status?.updatedReplicas ?? 0), text('Available', (o) => o.status?.availableReplicas ?? 0)],
  statefulsets: [text('Ready', ready)],
  replicasets: [text('Ready', ready)],
  daemonsets: [text('Ready', (o) => `${o.status?.numberReady ?? 0} of ${o.status?.desiredNumberScheduled ?? 0}`)],
  jobs: [status(jobStatus), text('Succeeded', (o) => `${o.status?.succeeded ?? 0} of ${o.spec?.completions ?? 1}`)],
  cronjobs: [
    text('Schedule', (o) => o.spec?.schedule),
    text('Suspended', (o) => (o.spec?.suspend ? 'Yes' : 'No')),
    text('Last schedule', (o) => (o.status?.lastScheduleTime ? `${age(o.status.lastScheduleTime)} ago` : undefined)),
  ],
  horizontalpodautoscalers: [
    text('Target', (o) => `${o.spec?.scaleTargetRef?.kind}/${o.spec?.scaleTargetRef?.name}`),
    text('Replicas', (o) => `${o.status?.currentReplicas ?? 0} (${o.spec?.minReplicas ?? 1}–${o.spec?.maxReplicas})`),
  ],
  poddisruptionbudgets: [text('Min available', (o) => o.spec?.minAvailable), text('Max unavailable', (o) => o.spec?.maxUnavailable)],
  services: [
    text('Type', (o) => o.spec?.type),
    text('Cluster IP', (o) => o.spec?.clusterIP),
    text('Ports', (o) => list(o.spec?.ports?.map((p: any) => `${p.port}${p.nodePort ? `:${p.nodePort}` : ''}/${p.protocol}`))),
  ],
  routes: [
    status(routeStatus),
    {
      title: 'Location',
      sort: (o) => routeUrl(o) ?? '',
      render: (o) => {
        const url = routeUrl(o)
        return url ? <a className="wrap" href={url} target="_blank" rel="noreferrer">{url}</a> : '—'
      },
    },
    { title: 'Service', sort: (o) => o.spec?.to?.name ?? '', render: (o) => <ResourceLink kind="Service" name={o.spec?.to?.name} namespace={o.metadata.namespace} /> },
    text('Target port', (o) => o.spec?.port?.targetPort),
    text('TLS', (o) => o.spec?.tls?.termination),
  ],
  ingresses: [
    text('Class', (o) => o.spec?.ingressClassName),
    text('Hosts', (o) => list(o.spec?.rules?.map((r: any) => r.host ?? '*'))),
    text('Address', (o) => list(o.status?.loadBalancer?.ingress?.map((i: any) => i.ip ?? i.hostname))),
  ],
  networkpolicies: [text('Types', (o) => list(o.spec?.policyTypes))],
  persistentvolumeclaims: [
    status((o) => o.status?.phase),
    text('Volume', (o) => o.spec?.volumeName),
    text('Capacity', (o) => o.status?.capacity?.storage ?? o.spec?.resources?.requests?.storage),
    accessModes,
    text('StorageClass', (o) => o.spec?.storageClassName),
  ],
  persistentvolumes: [
    status((o) => o.status?.phase),
    text('Capacity', (o) => o.spec?.capacity?.storage),
    accessModes,
    text('Claim', (o) => o.spec?.claimRef && `${o.spec.claimRef.namespace}/${o.spec.claimRef.name}`),
    text('Reclaim', (o) => o.spec?.persistentVolumeReclaimPolicy),
  ],
  storageclasses: [text('Provisioner', (o) => o.provisioner), text('Reclaim', (o) => o.reclaimPolicy), text('Binding', (o) => o.volumeBindingMode)],
  configmaps: [text('Keys', (o) => count(o.data) + count(o.binaryData))],
  secrets: [text('Type', (o) => o.type), text('Keys', (o) => count(o.data))],
  nodes: [
    status(nodeStatus),
    text('Roles', nodeRoles),
    text('Version', (o) => o.status?.nodeInfo?.kubeletVersion),
    text('IP', (o) => o.status?.addresses?.find((a: any) => a.type === 'InternalIP')?.address),
    text('CPU allocatable', (o) => o.status?.allocatable?.cpu),
    { title: 'Memory allocatable', render: (o) => formatMemory(parseQuantity(o.status?.allocatable?.memory)), sort: (o) => parseQuantity(o.status?.allocatable?.memory) },
  ],
  roles: [text('Rules', (o) => o.rules?.length ?? 0)],
  clusterroles: [text('Rules', (o) => o.rules?.length ?? 0)],
  rolebindings: [roleRef, subjects],
  clusterrolebindings: [roleRef, subjects],
  customresourcedefinitions: [
    text('Kind', (o) => o.spec?.names?.kind),
    text('Group', (o) => o.spec?.group),
    text('Scope', (o) => o.spec?.scope),
  ],
}

const eventColumns: Col[] = [
  status((o) => o.type, 'Type'),
  text('Reason', (o) => o.reason),
  {
    title: 'Object',
    sort: (o) => o.involvedObject?.name ?? '',
    render: (o) => <ResourceLink kind={o.involvedObject?.kind} name={o.involvedObject?.name} namespace={o.involvedObject?.namespace} />,
  },
  { title: 'Message', render: (o) => <span className="wrap">{o.message}</span> },
  text('Count', (o) => o.series?.count ?? o.count ?? 1),
  { title: 'Last seen', sort: (o) => -Date.parse(eventTime(o) || '0'), render: (o) => `${age(eventTime(o))} ago` },
]

/** Columns hidden until enabled in "Manage columns". */
export function additionalColumnsFor(def: ResourceDef): Col[] {
  const labels: Col = { title: 'Labels', render: (o) => <Labels labels={o.metadata.labels} /> }
  const owner: Col = {
    title: 'Owner',
    sort: (o) => o.metadata.ownerReferences?.[0]?.name ?? '',
    render: (o) => {
      const ref = o.metadata.ownerReferences?.[0]
      return <ResourceLink kind={ref?.kind ?? ''} name={ref?.name} namespace={o.metadata.namespace} />
    },
  }
  if (def.key === 'events') return []
  const out = [labels, ...(def.namespaced ? [owner] : [])]
  if (def.key === 'pods') {
    out.push(
      text('QoS class', (o) => o.status?.qosClass),
      text('Service account', (o) => o.spec?.serviceAccountName),
      text('Images', (o) => list(o.spec?.containers?.map((c: any) => c.image))),
    )
  }
  if (['deployments', 'statefulsets', 'daemonsets', 'replicasets'].includes(def.key)) {
    out.push(
      text('Images', (o) => list(o.spec?.template?.spec?.containers?.map((c: any) => c.image))),
      text('Selector', (o) => list(Object.entries(o.spec?.selector?.matchLabels ?? {}).map(([k, v]) => `${k}=${v}`))),
    )
  }
  return out
}

/** The node graphs are keyed by the short host name of node-exporter (an address stays whole). */
const shortHost = (name: string) => (/^[\d.]+$|:/.test(name) ? name : name.split('.')[0])

/** Live CPU and memory; for nodes also the share of what can be allocated. */
function usageColumns(def: ResourceDef, usage: Usage, sparks?: Sparks): Col[] {
  const column = (title: string, key: 'cpu' | 'memory', format: (v: number) => string): Col => {
    const graphOf = (o: K8sObject) => sparks?.[key]?.[def.key === 'nodes' ? shortHost(o.metadata.name) : `${o.metadata.namespace}/${o.metadata.name}`]
    // Without metrics-server the last sample of the graph is the best number there is.
    const get = (o: K8sObject) => usage.items.get(usageKey(o.metadata.namespace, o.metadata.name))?.[key] ?? graphOf(o)?.at(-1)?.[1]
    // The numbers are right-aligned in a box as wide as the longest of them, so every graph of the column
    // starts at the same place, 5 px after its number. The share of a node adds at most " (100%)".
    const values = [...[...usage.items.values()].map((u) => u[key]), ...Object.values(sparks?.[key] ?? {}).map((p) => p.at(-1)?.[1])]
    const longest = Math.max(0, ...values.map((v) => (v === undefined ? 0 : format(v).length)))
    const width = `${longest + (def.key === 'nodes' ? 7 : 0)}ch`
    return {
      title,
      sort: (o) => get(o) ?? -1,
      render: (o) => {
        const value = get(o)
        if (value === undefined) return <span title={usage.error ? `Metrics unavailable: ${usage.error.message}` : 'No data yet'}>—</span>
        const total = def.key === 'nodes' ? parseQuantity(o.status?.allocatable?.[key]) : 0
        return (
          <span className="nowrap usage-cell">
            <span className="usage-value" style={sparks ? { minWidth: width } : undefined}>{format(value)}{total > 0 && ` (${Math.round((value / total) * 100)}%)`}</span>
            {sparks && <Spark points={graphOf(o)} format={format} label={title} />}
          </span>
        )
      },
    }
  }
  return [column('CPU', 'cpu', formatCpu), column('Memory', 'memory', formatMemory)]
}

export function columnsFor(def: ResourceDef, showNamespace: boolean, usage?: Usage, sparks?: Sparks): Col[] {
  const ns = showNamespace && def.namespaced ? [nsColumn] : []
  if (def.key === 'events') return [...ns, ...eventColumns]
  return [nameColumn(def), ...ns, ...(extra[def.key] ?? []), ...(usage ? usageColumns(def, usage, sparks) : []), ageColumn]
}
