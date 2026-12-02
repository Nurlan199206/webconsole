import type { K8sObject } from './k8s'

export interface WatchEvent {
  type: 'ADDED' | 'MODIFIED' | 'DELETED' | 'BOOKMARK' | 'ERROR'
  object: any
}

/** Splits a stream of JSON lines: a chunk may end in the middle of a line. */
export function lineSplitter() {
  let rest = ''
  return (chunk: string): string[] => {
    const parts = (rest + chunk).split('\n')
    rest = parts.pop()!
    return parts.filter((l) => l.trim())
  }
}

export const objectKey = (o: K8sObject) => o.metadata.uid ?? `${o.metadata.namespace ?? ''}/${o.metadata.name}`

export interface Applied {
  /** the newest resourceVersion seen, to continue the watch from */
  version?: string
  /** the server no longer has that version: the list must be read again */
  expired?: boolean
  changed: boolean
}

/** Applies one event to the objects by key. */
export function applyWatchEvent(items: Map<string, K8sObject>, ev: WatchEvent): Applied {
  const version = ev.object?.metadata?.resourceVersion as string | undefined
  switch (ev.type) {
    case 'ADDED':
    case 'MODIFIED':
      items.set(objectKey(ev.object), ev.object)
      return { version, changed: true }
    case 'DELETED':
      items.delete(objectKey(ev.object))
      return { version, changed: true }
    case 'BOOKMARK':
      return { version, changed: false }
    default:
      // a Status object: 410 Gone means the version is too old
      return { expired: true, changed: false }
  }
}

/** The list in the order of the API server: by project, then name. */
export function sortedItems(items: Map<string, K8sObject>): K8sObject[] {
  const key = (o: K8sObject) => `${o.metadata.namespace ?? ''}/${o.metadata.name}`
  return [...items.values()].sort((a, b) => { const x = key(a), y = key(b); return x < y ? -1 : x > y ? 1 : 0 })
}
