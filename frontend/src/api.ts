export interface Me {
  user: { username: string; groups?: string[] }
  clusterName: string
  authMethod: 'token' | 'ldap'
  isAdmin: boolean
  /** the console may open ports of its host that lead to pods */
  portForward?: boolean
}

export interface Providers {
  clusterName: string
  loginLabel: string
  ldap: { enabled: boolean; label: string }
}

export interface LdapConfig {
  enabled: boolean
  label: string
  url: string
  startTLS: boolean
  insecureSkipVerify: boolean
  caCert: string
  bindDN: string
  bindPassword: string
  userBaseDN: string
  usernameAttribute: string
  userFilter: string
  groupBaseDN: string
  groupFilter: string
  groupNameAttribute: string
  requiredGroup: string
}

export type LdapSettings = LdapConfig & { hasBindPassword: boolean; impersonationAvailable: boolean }

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

let onSessionLost = () => {}
export const setSessionLostHandler = (fn: () => void) => { onSessionLost = fn }

async function errorFrom(res: Response): Promise<ApiError> {
  const text = await res.text()
  let message = text || res.statusText
  try { message = JSON.parse(text).message ?? message } catch { /* not JSON */ }
  return new ApiError(res.status, message)
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/${path}`, init)
  if (!res.ok) throw await errorFrom(res)
  return (res.status === 204 ? undefined : await res.json()) as T
}

const json = (method: string, body: unknown): RequestInit =>
  ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

export const getMe = () => api<Me>('auth/me')
export const getProviders = () => api<Providers>('auth/providers')
export const logout = () => api<void>('auth/logout', { method: 'POST' })
export const login = (token: string) => api<Me>('auth/login', json('POST', { token }))
export const loginLdap = (username: string, password: string) => api<Me>('auth/ldap', json('POST', { username, password }))

export const getLdapSettings = () => api<LdapSettings>('settings/ldap')
export const saveLdapSettings = (config: LdapConfig) => api<LdapSettings>('settings/ldap', json('PUT', config))
export const testLdapSettings = (body: { config: LdapConfig; testUsername: string; testPassword: string }) =>
  api<{ message: string; user?: Me['user'] }>('settings/ldap/test', json('POST', body))

export interface Metrics {
  /** false: the console has no Prometheus */
  configured: boolean
  start?: number
  end?: number
  step?: number
  series?: Record<string, { points: [number, number][] }>
}

export interface Sparks {
  /** false: the console has no Prometheus */
  configured: boolean
  /** by "namespace/pod" (pods) or the short host name (nodes): the last hour, one sample per couple of minutes */
  cpu?: Record<string, [number, number][]>
  memory?: Record<string, [number, number][]>
}

/** The recent usage of every pod of a project ('' is all), for the small graphs of the pod list. */
export const getPodSparks = (namespace: string, signal?: AbortSignal) =>
  api<Sparks>(`metrics/pod-sparks?namespace=${encodeURIComponent(namespace)}`, { signal })

/** The recent usage of every node, for the small graphs of the node list. */
export const getNodeSparks = (signal?: AbortSignal) => api<Sparks>('metrics/node-sparks', { signal })

/** path: "nodes/<name>" or "pods/<namespace>/<name>" */
export interface ClusterInfo {
  apiServer: string
  /** when the certificate of the API server ends; absent if it could not be read */
  apiCertExpires?: string
}

export const getClusterInfo = (signal?: AbortSignal) => api<ClusterInfo>('cluster/info', { signal })

export const getMetrics = (path: string, range: string, signal?: AbortSignal) =>
  api<Metrics>(`metrics/${path}?range=${range}`, { signal })

/** Calls the Kubernetes API through the backend proxy. */
export async function k8sRaw(path: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(`/api/k8s${path}`, init)
  if (res.ok) return res
  if (res.status === 401) {
    // Re-check the session: a 401 may also come from an aggregated API.
    getMe().catch((e) => { if (e instanceof ApiError && e.status === 401) onSessionLost() })
  }
  throw await errorFrom(res)
}

export async function k8s<T = any>(path: string, init?: RequestInit): Promise<T> {
  return (await k8sRaw(path, init)).json() as Promise<T>
}

const send = (method: string, path: string, body: unknown, type = 'application/json') =>
  k8s(path, { method, headers: { 'Content-Type': type }, body: JSON.stringify(body) })

export const create = (path: string, body: unknown) => send('POST', path, body)
export const replace = (path: string, body: unknown) => send('PUT', path, body)
/** Merges list items by their keys (containers by name, mounts by path). */
export const strategicPatch = (path: string, body: unknown) => send('PATCH', path, body, 'application/strategic-merge-patch+json')
export const jsonPatch = (path: string, ops: unknown[]) => send('PATCH', path, ops, 'application/json-patch+json')
export const mergePatch = (path: string, body: unknown) => send('PATCH', path, body, 'application/merge-patch+json')
export const remove = (path: string) => send('DELETE', path, { propagationPolicy: 'Background' })

export interface Forward {
  id: string
  namespace: string
  pod: string
  port: number
  localPort: number
  address: string
  created: string
}

export const listForwards = () => api<{ enabled: boolean; items: Forward[] }>('portforward')
export const startForward = (body: { namespace: string; pod: string; port: number; localPort?: number }) =>
  api<Forward>('portforward', json('POST', body))
export const stopForward = (id: string) => api<void>(`portforward/${id}`, { method: 'DELETE' })
