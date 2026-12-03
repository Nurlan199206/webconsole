import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { getNodeSparks, getPodSparks, k8s, k8sRaw, type Me, type Sparks } from './api'
import { usageByName, type K8sObject, type PodOrNodeUsage } from './k8s'
import { applyWatchEvent, lineSplitter, objectKey, sortedItems, type WatchEvent } from './watch'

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

const WATCH_SECONDS = 240
const RETRY_MS = 5000
// A burst of events (a rollout) is drawn once.
const FLUSH_MS = 150

/**
 * A list kept up to date by a watch: the list is read once, then the API server sends every change.
 * Where the user may not watch, or the watch fails, the list is read again every few seconds instead.
 * The watch is closed while the tab is hidden and the list is read again when it is shown.
 */
export function useWatchedList<T extends K8sObject = K8sObject>(path: string | null): Fetched<{ items: T[] }> {
  const [state, setState] = useState<{ path: string | null; data?: { items: T[] }; error?: Error }>({ path: null })
  const [tick, setTick] = useState(0)

  useEffect(() => {
    if (!path) return
    const ctrl = new AbortController()
    const items = new Map<string, K8sObject>()
    let flushTimer: number | undefined
    let wake: (() => void) | undefined
    const sleep = (ms: number) => new Promise<void>((resolve) => {
      const timer = window.setTimeout(resolve, ms)
      wake = () => { clearTimeout(timer); resolve() }
    })
    const flush = () => {
      flushTimer = undefined
      setState({ path, data: { items: sortedItems(items) as T[] } })
    }
    const schedule = () => { flushTimer ??= window.setTimeout(flush, FLUSH_MS) }
    const onVisible = () => { if (!document.hidden) wake?.() }
    document.addEventListener('visibilitychange', onVisible)

    ;(async () => {
      let polling = false
      while (!ctrl.signal.aborted) {
        if (document.hidden) { await sleep(60_000); continue }
        let version: string | undefined
        try {
          const list = await k8s<{ items: K8sObject[]; metadata?: { resourceVersion?: string } }>(path, { signal: ctrl.signal })
          items.clear()
          for (const o of list.items ?? []) items.set(objectKey(o), o)
          version = list.metadata?.resourceVersion
          clearTimeout(flushTimer)
          flush()
        } catch (error) {
          if (ctrl.signal.aborted) return
          setState((s) => ({ path, data: s.path === path ? s.data : undefined, error: error as Error }))
          await sleep(RETRY_MS)
          continue
        }
        if (polling || !version) { await sleep(RETRY_MS); continue }

        // Follow the changes until the server ends the watch; then continue from the last version.
        try {
          while (!ctrl.signal.aborted && !document.hidden) {
            const query = new URLSearchParams({ watch: '1', allowWatchBookmarks: 'true', resourceVersion: version, timeoutSeconds: String(WATCH_SECONDS) })
            const res = await k8sRaw(`${path}?${query}`, { signal: ctrl.signal })
            const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
            const split = lineSplitter()
            let expired = false
            for (;;) {
              const { value, done } = await reader.read()
              if (done) break
              for (const line of split(value)) {
                const applied = applyWatchEvent(items, JSON.parse(line) as WatchEvent)
                if (applied.version) version = applied.version
                if (applied.changed) schedule()
                if (applied.expired) expired = true
              }
              if (expired) break
            }
            if (expired) { await reader.cancel().catch(() => {}); break }
          }
        } catch (error) {
          if (ctrl.signal.aborted) return
          // no right to watch, or no watch at all: poll
          const status = (error as { status?: number }).status
          if (status !== undefined && status < 500) polling = true
          await sleep(RETRY_MS)
        }
      }
    })()

    return () => {
      ctrl.abort()
      clearTimeout(flushTimer)
      document.removeEventListener('visibilitychange', onVisible)
      wake?.()
    }
  }, [path, tick])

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

/** Small graphs for the pod and node lists. Quiet on purpose: without Prometheus or the right to read it, the list just has no graphs. */
export function useSparks(kind: string, project: string): Sparks | undefined {
  const enabled = kind === 'pods' || kind === 'nodes'
  const ns = kind === 'nodes' ? '' : project // nodes belong to no project
  const [sparks, setSparks] = useState<{ kind: string; ns: string; data: Sparks }>()
  useEffect(() => {
    if (!enabled) return
    const ctrl = new AbortController()
    let timer: number | undefined
    const run = async () => {
      if (!document.hidden) {
        try {
          const data = await (kind === 'nodes' ? getNodeSparks(ctrl.signal) : getPodSparks(ns, ctrl.signal))
          if (ctrl.signal.aborted) return
          setSparks({ kind, ns, data })
        } catch { if (ctrl.signal.aborted) return }
      }
      timer = window.setTimeout(run, 60_000)
    }
    run()
    return () => { ctrl.abort(); clearTimeout(timer) }
  }, [enabled, kind, ns])
  return enabled && sparks?.kind === kind && sparks.ns === ns && sparks.data.configured ? sparks.data : undefined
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
