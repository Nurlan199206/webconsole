import { useState } from 'react'
import { create, mergePatch, strategicPatch } from '../api'
import { useK8s } from '../hooks'
import { apiBase, type K8sObject, type ResourceDef } from '../k8s'
import { intOrString, mapPatch, probeFields, probePatch, resourceFields, resourcesPatch, type Pair, type ProbeFields, type ProbeType } from '../patches'
import FormDialog from './FormDialog'

export interface FormProps {
  def: ResourceDef
  obj: K8sObject
  path: string
  onClose: () => void
  onSaved: () => void
}

const containersOf = (obj: K8sObject): any[] => obj.spec?.template?.spec?.containers ?? []
const templatePatch = (spec: object) => ({ spec: { template: { spec } } })

function Input({ label, value, onChange, hint, ...props }: {
  label: string
  value: string
  onChange: (v: string) => void
  hint?: string
  type?: string
  min?: number
  placeholder?: string
  required?: boolean
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <input value={value} onChange={(e) => onChange(e.target.value)} spellCheck={false} autoComplete="off" {...props} />
      {hint && <small className="muted">{hint}</small>}
    </label>
  )
}

function Select({ label, value, options, onChange }: {
  label: string
  value: string
  options: [value: string, title: string][]
  onChange: (v: string) => void
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, title]) => <option key={v} value={v}>{title}</option>)}
      </select>
    </label>
  )
}

/** Labels or annotations as key/value rows. */
export function MetadataForm({ field, obj, path, onClose, onSaved }: FormProps & { field: 'labels' | 'annotations' }) {
  const [before] = useState<Record<string, string>>(() => obj.metadata[field] ?? {})
  const [rows, setRows] = useState<Pair[]>(() => {
    const entries = Object.entries(before) as Pair[]
    return entries.length ? entries : [['', '']]
  })
  const set = (i: number, j: 0 | 1, v: string) => setRows(rows.map((r, n) => (n === i ? (j ? [r[0], v] : [v, r[1]]) : r)))
  return (
    <FormDialog title={`Edit ${field}`} onClose={onClose} onSubmit={async () => {
      const patch = mapPatch(before, rows)
      if (Object.keys(patch).length) await mergePatch(path, { metadata: { [field]: patch } })
      onSaved()
    }}>
      <div className="pairs">
        <b>Key</b><b>Value</b><span />
        {rows.map(([k, v], i) => (
          <div className="pair" key={i}>
            <input value={k} onChange={(e) => set(i, 0, e.target.value)} aria-label={`Key ${i + 1}`} spellCheck={false} />
            <textarea rows={1} value={v} onChange={(e) => set(i, 1, e.target.value)} aria-label={`Value ${i + 1}`} spellCheck={false} />
            <button type="button" className="btn-icon" aria-label={`Remove row ${i + 1}`} onClick={() => setRows(rows.filter((_, n) => n !== i))}>✕</button>
          </div>
        ))}
      </div>
      <button type="button" className="btn-link" onClick={() => setRows([...rows, ['', '']])}>+ Add more</button>
    </FormDialog>
  )
}

export function AutoscalerForm({ def, obj, onClose, onSaved }: FormProps) {
  const { name, namespace } = obj.metadata
  const [hpa, setName] = useState(name)
  const [min, setMin] = useState(String(Math.max(1, obj.spec?.replicas ?? 1)))
  const [max, setMax] = useState(String(Math.max(3, (obj.spec?.replicas ?? 1) * 2)))
  const [cpu, setCpu] = useState('80')
  const [memory, setMemory] = useState('')
  return (
    <FormDialog title="Add HorizontalPodAutoscaler" confirm="Create" onClose={onClose} onSubmit={async () => {
      if (Number(max) < Number(min)) throw new Error('Maximum Pods must not be less than minimum Pods')
      const metrics = ([['cpu', cpu], ['memory', memory]] as const)
        .filter(([, v]) => v)
        .map(([resource, v]) => ({ type: 'Resource', resource: { name: resource, target: { type: 'Utilization', averageUtilization: Number(v) } } }))
      if (!metrics.length) throw new Error('Set a CPU or memory utilization target')
      await create(`/apis/autoscaling/v2/namespaces/${namespace}/horizontalpodautoscalers`, {
        apiVersion: 'autoscaling/v2',
        kind: 'HorizontalPodAutoscaler',
        metadata: { name: hpa, namespace },
        spec: { scaleTargetRef: { apiVersion: apiBase(def).replace(/^\/apis\//, ''), kind: def.kind, name }, minReplicas: Number(min), maxReplicas: Number(max), metrics },
      })
      onSaved()
    }}>
      <Input label="Name" value={hpa} onChange={setName} required />
      <Input label="Minimum Pods" type="number" min={1} value={min} onChange={setMin} required />
      <Input label="Maximum Pods" type="number" min={1} value={max} onChange={setMax} required />
      <Input label="CPU utilization, %" type="number" min={1} value={cpu} onChange={setCpu} />
      <Input label="Memory utilization, %" type="number" min={1} value={memory} onChange={setMemory}
        hint="Utilization is relative to the requests: containers need resource requests." />
    </FormDialog>
  )
}

export function DisruptionBudgetForm({ obj, onClose, onSaved }: FormProps) {
  const { name, namespace } = obj.metadata
  const [pdb, setName] = useState(name)
  const [mode, setMode] = useState('minAvailable')
  const [value, setValue] = useState('1')
  return (
    <FormDialog title="Add PodDisruptionBudget" confirm="Create" onClose={onClose} onSubmit={async () => {
      if (!/^\d+%?$/.test(value.trim())) throw new Error('Enter a number of Pods or a percentage')
      await create(`/apis/policy/v1/namespaces/${namespace}/poddisruptionbudgets`, {
        apiVersion: 'policy/v1',
        kind: 'PodDisruptionBudget',
        metadata: { name: pdb, namespace },
        spec: { selector: obj.spec.selector, [mode]: intOrString(value) },
      })
      onSaved()
    }}>
      <Input label="Name" value={pdb} onChange={setName} required />
      <Select label="Requirement" value={mode} onChange={setMode} options={[['minAvailable', 'Minimum available'], ['maxUnavailable', 'Maximum unavailable']]} />
      <Input label="Pods" value={value} onChange={setValue} hint="A number or a percentage, e.g. 1 or 50%" required />
    </FormDialog>
  )
}

export function StorageForm({ obj, path, onClose, onSaved }: FormProps) {
  const { namespace } = obj.metadata
  const claims = useK8s<{ items: K8sObject[] }>(`/api/v1/namespaces/${namespace}/persistentvolumeclaims`, 0)
  const containers = containersOf(obj)
  const [source, setSource] = useState('existing')
  const [claim, setClaim] = useState('')
  const [newName, setNewName] = useState(`${obj.metadata.name}-data`)
  const [size, setSize] = useState('1Gi')
  const [accessMode, setAccessMode] = useState('ReadWriteOnce')
  const [storageClass, setStorageClass] = useState('')
  const [mountPath, setMountPath] = useState('')
  const [subPath, setSubPath] = useState('')
  const [readOnly, setReadOnly] = useState(false)
  const [selected, setSelected] = useState<string[]>(() => containers.map((c) => c.name))
  const [created, setCreated] = useState('')
  const existing = claim || claims.data?.items[0]?.metadata.name || ''

  return (
    <FormDialog title="Add storage" onClose={onClose} onSubmit={async () => {
      if (!mountPath.startsWith('/')) throw new Error('Mount path must be absolute, e.g. /data')
      if (!selected.length) throw new Error('Select at least one container')
      // A merge by mount path would silently replace an existing mount.
      const busy = containers.find((c) => selected.includes(c.name) && c.volumeMounts?.some((m: any) => m.mountPath === mountPath))
      if (busy) throw new Error(`${mountPath} is already mounted in container ${busy.name}`)
      const claimName = source === 'existing' ? existing : newName
      if (!claimName) throw new Error('Choose a PersistentVolumeClaim')
      if (source === 'new' && created !== claimName) {
        await create(`/api/v1/namespaces/${namespace}/persistentvolumeclaims`, {
          apiVersion: 'v1',
          kind: 'PersistentVolumeClaim',
          metadata: { name: claimName, namespace },
          spec: { accessModes: [accessMode], resources: { requests: { storage: size } }, ...(storageClass && { storageClassName: storageClass }) },
        })
        setCreated(claimName) // do not create it twice if the next step fails
      }
      const volume = obj.spec.template.spec.volumes?.find((v: any) => v.persistentVolumeClaim?.claimName === claimName)?.name
        ?? `storage-${Math.random().toString(36).slice(2, 7)}`
      await strategicPatch(path, templatePatch({
        volumes: [{ name: volume, persistentVolumeClaim: { claimName } }],
        containers: selected.map((name) => ({ name, volumeMounts: [{ name: volume, mountPath, ...(subPath && { subPath }), ...(readOnly && { readOnly }) }] })),
      }))
      onSaved()
    }}>
      <Select label="PersistentVolumeClaim" value={source} onChange={setSource} options={[['existing', 'Use existing claim'], ['new', 'Create new claim']]} />
      {source === 'existing' ? (
        claims.data?.items.length
          ? <Select label="Claim" value={existing} onChange={setClaim} options={claims.data.items.map((c) => [c.metadata.name, c.metadata.name])} />
          : <p className="muted">{claims.error?.message ?? (claims.loading ? 'Loading…' : 'This project has no claims yet.')}</p>
      ) : (
        <>
          <Input label="Claim name" value={newName} onChange={setNewName} required />
          <Input label="Size" value={size} onChange={setSize} hint="e.g. 500Mi or 10Gi" required />
          <Select label="Access mode" value={accessMode} onChange={setAccessMode}
            options={[['ReadWriteOnce', 'Single user (RWO)'], ['ReadWriteMany', 'Shared access (RWX)'], ['ReadOnlyMany', 'Read only (ROX)']]} />
          <Input label="StorageClass" value={storageClass} onChange={setStorageClass} placeholder="cluster default" />
        </>
      )}
      <Input label="Mount path" value={mountPath} onChange={setMountPath} placeholder="/data" required />
      <Input label="Subpath (optional)" value={subPath} onChange={setSubPath} />
      <label className="inline"><input type="checkbox" checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} /> Mount as read-only</label>
      {containers.length > 1 && (
        <fieldset className="plain">
          <legend>Containers</legend>
          {containers.map((c) => (
            <label key={c.name} className="inline">
              <input type="checkbox" checked={selected.includes(c.name)}
                onChange={(e) => setSelected(e.target.checked ? [...selected, c.name] : selected.filter((n) => n !== c.name))} /> {c.name}
            </label>
          ))}
        </fieldset>
      )}
    </FormDialog>
  )
}

export function StrategyForm({ obj, path, onClose, onSaved }: FormProps) {
  const [type, setType] = useState<string>(obj.spec?.strategy?.type ?? 'RollingUpdate')
  const [surge, setSurge] = useState(String(obj.spec?.strategy?.rollingUpdate?.maxSurge ?? '25%'))
  const [unavailable, setUnavailable] = useState(String(obj.spec?.strategy?.rollingUpdate?.maxUnavailable ?? '25%'))
  return (
    <FormDialog title="Edit update strategy" onClose={onClose} onSubmit={async () => {
      const rollingUpdate = type === 'RollingUpdate' ? { maxSurge: intOrString(surge), maxUnavailable: intOrString(unavailable) } : null
      await mergePatch(path, { spec: { strategy: { type, rollingUpdate } } })
      onSaved()
    }}>
      <Select label="Strategy" value={type} onChange={setType}
        options={[['RollingUpdate', 'Rolling update: replace Pods gradually'], ['Recreate', 'Recreate: stop all Pods first']]} />
      {type === 'RollingUpdate' && (
        <>
          <Input label="Maximum unavailable" value={unavailable} onChange={setUnavailable} hint="A number or a percentage" required />
          <Input label="Maximum surge" value={surge} onChange={setSurge} hint="Extra Pods allowed during the update" required />
        </>
      )}
    </FormDialog>
  )
}

export function ResourcesForm({ obj, path, onClose, onSaved }: FormProps) {
  const [before] = useState(() => containersOf(obj).map((c) => ({ name: c.name as string, fields: resourceFields(c) })))
  const [values, setValues] = useState(() => before.map((c) => c.fields))
  const titles = { cpuRequest: 'CPU request', cpuLimit: 'CPU limit', memoryRequest: 'Memory request', memoryLimit: 'Memory limit' } as const
  return (
    <FormDialog title="Edit resource limits" onClose={onClose} onSubmit={async () => {
      const containers = before.flatMap((c, i) => {
        const resources = resourcesPatch(c.fields, values[i])
        return resources ? [{ name: c.name, resources }] : []
      })
      if (containers.length) await strategicPatch(path, templatePatch({ containers }))
      onSaved()
    }}>
      <p className="muted">CPU in cores or millicores (0.5, 500m), memory in bytes with a suffix (128Mi, 1Gi). Empty means not set.</p>
      {before.map((c, i) => (
        <fieldset className="plain" key={c.name}>
          <legend>Container {c.name}</legend>
          <div className="form-grid">
            {(Object.keys(titles) as (keyof typeof titles)[]).map((key) => (
              <Input key={key} label={titles[key]} value={values[i][key]}
                onChange={(v) => setValues(values.map((x, n) => (n === i ? { ...x, [key]: v } : x)))} />
            ))}
          </div>
        </fieldset>
      ))}
    </FormDialog>
  )
}

const probes = [
  ['readinessProbe', 'Readiness probe', 'Is the container ready to receive requests?'],
  ['livenessProbe', 'Liveness probe', 'Is the container still running? A failure restarts it.'],
  ['startupProbe', 'Startup probe', 'Has the application started? Other probes wait for it.'],
] as const

export function HealthChecksForm({ obj, path, onClose, onSaved }: FormProps) {
  const [before] = useState(() => containersOf(obj).map((c) => ({
    name: c.name as string,
    fields: Object.fromEntries(probes.map(([key]) => [key, probeFields(c[key], String(c.ports?.[0]?.containerPort ?? 8080))])) as Record<string, ProbeFields>,
  })))
  const [values, setValues] = useState(() => before.map((c) => c.fields))
  const [index, setIndex] = useState(0)
  const set = (key: string, change: Partial<ProbeFields>) =>
    setValues(values.map((c, n) => (n === index ? { ...c, [key]: { ...c[key], ...change } } : c)))

  return (
    <FormDialog title="Edit Health Checks" onClose={onClose} onSubmit={async () => {
      // Only edited probes are sent, so untouched settings stay as they are.
      const containers = before.flatMap((c, i) => {
        const changed = probes.filter(([key]) => JSON.stringify(values[i][key]) !== JSON.stringify(c.fields[key])
          && (values[i][key].enabled || c.fields[key].enabled))
        return changed.length ? [{ name: c.name, ...Object.fromEntries(changed.map(([key]) => [key, probePatch(values[i][key])])) }] : []
      })
      if (containers.length) await strategicPatch(path, templatePatch({ containers }))
      onSaved()
    }}>
      {before.length > 1 && <Select label="Container" value={String(index)} onChange={(v) => setIndex(Number(v))} options={before.map((c, i) => [String(i), c.name])} />}
      {probes.map(([key, title, hint]) => {
        const p = values[index][key]
        const number = (label: string, field: 'initialDelaySeconds' | 'periodSeconds' | 'timeoutSeconds' | 'failureThreshold', min: number) =>
          <Input label={label} type="number" min={min} value={p[field]} onChange={(v) => set(key, { [field]: v })} required />
        return (
          <fieldset className="plain" key={`${index}-${key}`}>
            <legend>{title}</legend>
            <label className="inline"><input type="checkbox" checked={p.enabled} onChange={(e) => set(key, { enabled: e.target.checked })} aria-label={`Enable ${title.toLowerCase()}`} /> Enabled</label>
            <small className="muted">{hint}</small>
            {p.enabled && (
              <div className="form-grid">
                <Select label="Type" value={p.type} onChange={(v) => set(key, { type: v as ProbeType })}
                  options={[['httpGet', 'HTTP GET'], ['tcpSocket', 'TCP socket'], ['exec', 'Command'], ['grpc', 'gRPC']]} />
                {p.type !== 'exec' && <Input label="Port" value={p.port} onChange={(v) => set(key, { port: v })} required />}
                {p.type === 'httpGet' && <Input label="Path" value={p.path} onChange={(v) => set(key, { path: v })} />}
                {p.type === 'exec' && (
                  <label className="field">
                    <span>Command, one argument per line</span>
                    <textarea rows={3} value={p.command} onChange={(e) => set(key, { command: e.target.value })} spellCheck={false} />
                  </label>
                )}
                {number('Initial delay, s', 'initialDelaySeconds', 0)}
                {number('Period, s', 'periodSeconds', 1)}
                {number('Timeout, s', 'timeoutSeconds', 1)}
                {number('Failure threshold', 'failureThreshold', 1)}
              </div>
            )}
          </fieldset>
        )
      })}
    </FormDialog>
  )
}
