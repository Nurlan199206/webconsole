import { useParams } from 'react-router-dom'
import { useK8s } from '../hooks'
import { apiBase, type ResourceDef } from '../k8s'
import { byKey } from '../resourceDefs'

/**
 * Resource definition from the URL: built-in (pods) or custom
 * (group:version:plural), looked up through discovery.
 */
export function useResourceDef(): { def?: ResourceDef; error?: Error } {
  const { res = '' } = useParams()
  const builtin = byKey(res)
  const [group, version, plural] = builtin ? [] : res.split(':')
  const discovery = useK8s<{ resources: { name: string; kind: string; namespaced: boolean }[] }>(
    plural ? apiBase({ group, version }) : null, 0)
  if (builtin) return { def: builtin }
  if (!plural) return { error: new Error('Unknown resource type') }
  const found = discovery.data?.resources.find((r) => r.name === plural)
  if (found) return { def: { key: res, group, version, plural, kind: found.kind, namespaced: found.namespaced } }
  return { error: discovery.error ?? (discovery.data ? new Error('Resource type not found') : undefined) }
}
