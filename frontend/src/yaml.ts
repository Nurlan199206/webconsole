import { CORE_SCHEMA, dump, intYaml11Tag, loadAll, mergeTag } from 'js-yaml'
import type { K8sObject } from './k8s'

// Like kubectl: 0755 is read as an octal number.
const schema = CORE_SCHEMA.withTags(intYaml11Tag, mergeTag)

export function toYaml(obj: K8sObject): string {
  const { managedFields: _, ...metadata } = obj.metadata
  const { apiVersion, kind, metadata: __, ...rest } = obj
  // Conventional field order; missing apiVersion/kind are omitted.
  const head = { ...(apiVersion && { apiVersion }), ...(kind && { kind }) }
  return dump({ ...head, metadata, ...rest }, { noRefs: true, lineWidth: -1 })
}

export function parseYaml(text: string): K8sObject[] {
  return loadAll(text, { schema })
    .filter((d) => d !== null && d !== undefined)
    .flatMap((d: any) => {
      if (typeof d !== 'object' || Array.isArray(d)) throw new Error('A YAML document must be an object')
      return d.kind === 'List' ? (d.items as K8sObject[]) : [d as K8sObject]
    })
}
