/** Builds the patch bodies of the action forms. Kept free of React for testing. */

/** "3" → 3, "25%" and named ports stay strings. */
export const intOrString = (v: string): number | string => (/^\d+$/.test(v.trim()) ? Number(v.trim()) : v.trim())

export type Pair = [key: string, value: string]

/** A merge patch with only what changed; removed keys become null. */
export function mapPatch(before: Record<string, string>, rows: Pair[]): Record<string, string | null> {
  const after = new Map<string, string>()
  for (const [key, value] of rows) {
    if (!key.trim()) {
      if (value) throw new Error('A value has no key')
      continue
    }
    if (after.has(key.trim())) throw new Error(`Duplicate key: ${key.trim()}`)
    after.set(key.trim(), value)
  }
  const patch: Record<string, string | null> = {}
  for (const [k, v] of after) if (before[k] !== v) patch[k] = v
  for (const k of Object.keys(before)) if (!after.has(k)) patch[k] = null
  return patch
}

export interface ResourceFields { cpuRequest: string; cpuLimit: string; memoryRequest: string; memoryLimit: string }

export const resourceFields = (c: any): ResourceFields => ({
  cpuRequest: c.resources?.requests?.cpu ?? '',
  cpuLimit: c.resources?.limits?.cpu ?? '',
  memoryRequest: c.resources?.requests?.memory ?? '',
  memoryLimit: c.resources?.limits?.memory ?? '',
})

/** null when nothing changed. An emptied field removes the value. */
export function resourcesPatch(before: ResourceFields, after: ResourceFields) {
  const out: { requests?: Record<string, string | null>; limits?: Record<string, string | null> } = {}
  const put = (field: keyof ResourceFields, section: 'requests' | 'limits', name: 'cpu' | 'memory') => {
    const value = after[field].trim()
    if (value !== before[field]) (out[section] ??= {})[name] = value || null
  }
  put('cpuRequest', 'requests', 'cpu')
  put('memoryRequest', 'requests', 'memory')
  put('cpuLimit', 'limits', 'cpu')
  put('memoryLimit', 'limits', 'memory')
  return Object.keys(out).length ? out : null
}

export type ProbeType = 'httpGet' | 'tcpSocket' | 'exec' | 'grpc'

export interface ProbeFields {
  enabled: boolean
  type: ProbeType
  path: string
  port: string
  command: string
  initialDelaySeconds: string
  periodSeconds: string
  timeoutSeconds: string
  failureThreshold: string
}

const handlers: ProbeType[] = ['httpGet', 'tcpSocket', 'exec', 'grpc']

export function probeFields(probe: any, defaultPort: string): ProbeFields {
  const type = handlers.find((h) => probe?.[h]) ?? 'httpGet'
  return {
    enabled: !!probe,
    type,
    path: probe?.httpGet?.path ?? '/',
    port: String(probe?.[type]?.port ?? defaultPort),
    command: (probe?.exec?.command ?? []).join('\n'),
    initialDelaySeconds: String(probe?.initialDelaySeconds ?? 0),
    periodSeconds: String(probe?.periodSeconds ?? 10),
    timeoutSeconds: String(probe?.timeoutSeconds ?? 1),
    failureThreshold: String(probe?.failureThreshold ?? 3),
  }
}

/**
 * The value for a strategic merge patch: null removes the probe. The other
 * handler types are nulled, otherwise the merge would leave two handlers.
 */
export function probePatch(f: ProbeFields) {
  if (!f.enabled) return null
  const unused = Object.fromEntries(handlers.filter((h) => h !== f.type).map((h) => [h, null]))
  let handler: object
  if (f.type === 'exec') {
    const command = f.command.split('\n').filter((l) => l !== '')
    if (!command.length) throw new Error('Enter the probe command')
    handler = { command }
  } else {
    if (!f.port.trim()) throw new Error('Enter the probe port')
    handler = f.type === 'httpGet' ? { path: f.path || '/', port: intOrString(f.port) }
      : { port: intOrString(f.port) }
  }
  return {
    ...unused,
    [f.type]: handler,
    initialDelaySeconds: Number(f.initialDelaySeconds),
    periodSeconds: Number(f.periodSeconds),
    timeoutSeconds: Number(f.timeoutSeconds),
    failureThreshold: Number(f.failureThreshold),
  }
}

export interface EnvVar { name: string; value?: string; valueFrom?: Record<string, any> }

/** Where a referenced variable takes its value from. */
export function envSource(from: Record<string, any>): string {
  if (from.configMapKeyRef) return `ConfigMap ${from.configMapKeyRef.name}, key ${from.configMapKeyRef.key}`
  if (from.secretKeyRef) return `Secret ${from.secretKeyRef.name}, key ${from.secretKeyRef.key}`
  if (from.fieldRef) return `Field ${from.fieldRef.fieldPath}`
  if (from.resourceFieldRef) return `Resource ${from.resourceFieldRef.resource}`
  return 'Another source'
}

/**
 * A JSON patch replacing one container's variables, keeping their order. The
 * "test" operations make it fail if someone else changed them meanwhile.
 */
export function envPatch(list: 'containers' | 'initContainers', index: number, name: string, before: EnvVar[] | undefined, rows: EnvVar[]) {
  const env = rows.filter((r) => r.name.trim() || r.value || r.valueFrom)
  const seen = new Set<string>()
  for (const r of env) {
    if (!r.name.trim()) throw new Error('A variable has no name')
    if (seen.has(r.name)) throw new Error(`Duplicate variable: ${r.name}`)
    seen.add(r.name)
  }
  const base = `/spec/template/spec/${list}/${index}`
  return [
    { op: 'test', path: `${base}/name`, value: name },
    ...(before ? [{ op: 'test', path: `${base}/env`, value: before }] : []),
    { op: 'add', path: `${base}/env`, value: env },
  ]
}
