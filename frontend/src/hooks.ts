import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { getPodSparks, k8s, type Me, type PodSparks } from './api'
import { usageByName, type PodOrNodeUsage } from './k8s'

export interface Fetched<T> {
  data?: T
  error?: Error
  loading: boolean
  reload: () => void
}

/**
 * Fetch with polling. The next request is scheduled after the
 * response; the interval grows for slow (large) lists.
 */
export function useK8s<T = any>(path: string | null, interval = 5000): Fetched<T> {
  const [state, setState] = useState<{ path: string | null; data?: T; error?: Error }>({ path: null })
  const [tick, setTick] = useState(0)

  useEffect(() => {
    if (!path) return
    const ctrl = new AbortController()
    let timer: number | undefined
    const run = async () => {
      const started = Date.now()
      if (!document.hidden) {
        try {
          const data = await k8s<T>(path, { signal: ctrl.signal })
          if (ctrl.signal.aborted) return
          setState({ path, data })
        } catch (error) {
          if (ctrl.signal.aborted) return
          setState((s) => ({ path, data: s.path === path ? s.data : undefined, error: error as Error }))
        }
      }
      if (interval) timer = window.setTimeout(run, Math.max(interval, 5 * (Date.now() - started)))
    }
    run()
    return () => { ctrl.abort(); clearTimeout(timer) }
  }, [path, interval, tick])

  const reload = useCallback(() => setTick((t) => t + 1), [])
  const current = state.path === path
  return {
    data: current ? state.data : undefined,
    error: current ? state.error : undefined,
    loading: !!path && !current,
    reload,
  }
}

export interface Usage {
  /** empty until loaded, or when metrics are unavailable */
  items: Map<string, PodOrNodeUsage>
  error?: Error
}

/** Current CPU and memory from metrics-server, for pods and nodes only. */
export function useUsage(resource: string, ns?: string): Usage | undefined {
  const scope = ns ? `namespaces/${encodeURIComponent(ns)}/` : ''
  const path = resource === 'pods' ? `/apis/metrics.k8s.io/v1beta1/${scope}pods`
    : resource === 'nodes' ? '/apis/metrics.k8s.io/v1beta1/nodes'
    : null
  // metrics-server itself samples every 15 s.
  const { data, error } = useK8s<{ items: unknown[] }>(path, 15000)
  const items = useMemo(() => usageByName(data?.items ?? []), [data])
  return path ? { items, error } : undefined
}

/** Small graphs for the pod list. Quiet on purpose: without Prometheus or the right to read it, the list just has no graphs. */
export function usePodSparks(enabled: boolean, ns: string): PodSparks | undefined {
  const [sparks, setSparks] = useState<{ ns: string; data: PodSparks }>()
  useEffect(() => {
    if (!enabled) return
    const ctrl = new AbortController()
    let timer: number | undefined
    const run = async () => {
      if (!document.hidden) {
        try {
          const data = await getPodSparks(ns, ctrl.signal)
          if (ctrl.signal.aborted) return
          setSparks({ ns, data })
        } catch { if (ctrl.signal.aborted) return }
      }
      timer = window.setTimeout(run, 60_000)
    }
    run()
    return () => { ctrl.abort(); clearTimeout(timer) }
  }, [enabled, ns])
  return enabled && sparks?.ns === ns && sparks.data.configured ? sparks.data : undefined
}

export const MeContext = createContext<{ me: Me; signOut: () => void }>(null!)
export const useMe = () => useContext(MeContext)

export interface Project {
  /** '' means all projects */
  ns: string
  setNs: (ns: string) => void
  /** null means RBAC forbids listing namespaces */
  names: string[] | null
}
export const ProjectContext = createContext<Project>(null!)
export const useProject = () => useContext(ProjectContext)

export function useTitle(title: string) {
  const prev = useRef(document.title)
  useEffect(() => {
    document.title = `${title} · WebConsole`
    const initial = prev.current
    return () => { document.title = initial }
  }, [title])
}
