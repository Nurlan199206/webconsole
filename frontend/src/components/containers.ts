import type { K8sObject } from '../k8s'

export const containerNames = (pod: K8sObject): string[] =>
  [...(pod.spec?.containers ?? []), ...(pod.spec?.initContainers ?? []), ...(pod.spec?.ephemeralContainers ?? [])]
    .map((c: any) => c.name)
