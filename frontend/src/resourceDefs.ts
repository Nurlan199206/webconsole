import type { ResourceDef } from './k8s'

const def = (plural: string, kind: string, group = '', version = 'v1', namespaced = true): ResourceDef =>
  ({ key: plural, plural, kind, group, version, namespaced })

const rbac = 'rbac.authorization.k8s.io'
const net = 'networking.k8s.io'

export const builtins: ResourceDef[] = [
  def('namespaces', 'Namespace', '', 'v1', false),
  def('events', 'Event'),
  def('pods', 'Pod'),
  def('deployments', 'Deployment', 'apps'),
  def('deploymentconfigs', 'DeploymentConfig', 'apps.openshift.io'),
  def('statefulsets', 'StatefulSet', 'apps'),
  def('replicationcontrollers', 'ReplicationController'),
  def('daemonsets', 'DaemonSet', 'apps'),
  def('replicasets', 'ReplicaSet', 'apps'),
  def('jobs', 'Job', 'batch'),
  def('cronjobs', 'CronJob', 'batch'),
  def('horizontalpodautoscalers', 'HorizontalPodAutoscaler', 'autoscaling', 'v2'),
  def('poddisruptionbudgets', 'PodDisruptionBudget', 'policy'),
  def('services', 'Service'),
  def('routes', 'Route', 'route.openshift.io'),
  def('ingresses', 'Ingress', net),
  def('networkpolicies', 'NetworkPolicy', net),
  def('persistentvolumeclaims', 'PersistentVolumeClaim'),
  def('persistentvolumes', 'PersistentVolume', '', 'v1', false),
  def('storageclasses', 'StorageClass', 'storage.k8s.io', 'v1', false),
  def('configmaps', 'ConfigMap'),
  def('secrets', 'Secret'),
  def('nodes', 'Node', '', 'v1', false),
  def('serviceaccounts', 'ServiceAccount'),
  def('roles', 'Role', rbac),
  def('rolebindings', 'RoleBinding', rbac),
  def('clusterroles', 'ClusterRole', rbac, 'v1', false),
  def('clusterrolebindings', 'ClusterRoleBinding', rbac, 'v1', false),
  def('customresourcedefinitions', 'CustomResourceDefinition', 'apiextensions.k8s.io', 'v1', false),
  def('resourcequotas', 'ResourceQuota'),
  def('limitranges', 'LimitRange'),
]

export const byKey = (key: string) => builtins.find((d) => d.key === key)
export const builtinByKind = (kind: string) => builtins.find((d) => d.kind === kind)

export const navigation: { title: string; items: { key: string; title: string }[] }[] = [
  { title: 'Home', items: [{ key: 'namespaces', title: 'Projects' }, { key: 'events', title: 'Events' }] },
  {
    title: 'Workloads',
    items: ['Pods', 'Deployments', 'DeploymentConfigs', 'StatefulSets', 'Secrets', 'ConfigMaps', '-', 'CronJobs', 'Jobs', 'DaemonSets', 'ReplicaSets', 'ReplicationControllers', 'HorizontalPodAutoscalers']
      .map((title) => ({ key: title.toLowerCase(), title })),
  },
  { title: 'Networking', items: ['Services', 'Routes', 'Ingresses', 'NetworkPolicies'].map((title) => ({ key: title.toLowerCase(), title })) },
  { title: 'Storage', items: ['PersistentVolumeClaims', 'PersistentVolumes', 'StorageClasses'].map((title) => ({ key: title.toLowerCase(), title })) },
  { title: 'Configuration', items: ['PodDisruptionBudgets', 'ResourceQuotas', 'LimitRanges'].map((title) => ({ key: title.toLowerCase(), title })) },
  { title: 'Compute', items: [{ key: 'nodes', title: 'Nodes' }] },
  {
    title: 'User Management',
    items: ['ServiceAccounts', 'Roles', 'RoleBindings', 'ClusterRoles', 'ClusterRoleBindings'].map((title) => ({ key: title.toLowerCase(), title })),
  },
  { title: 'Administration', items: [{ key: 'customresourcedefinitions', title: 'CustomResourceDefinitions' }] },
]
