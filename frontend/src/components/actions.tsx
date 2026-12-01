import { useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { create, mergePatch, remove } from '../api'
import { apiBase, detailsUrl, itemPath, type K8sObject, type ResourceDef } from '../k8s'
import { AutoscalerForm, DisruptionBudgetForm, HealthChecksForm, MetadataForm, ResourcesForm, StorageForm, StrategyForm, type FormProps } from './actionForms'
import { ErrorAlert, type MenuItem } from './common'
import FormDialog from './FormDialog'

type Dialog = (close: () => void) => ReactNode

function PodCount({ obj, path, onClose, onSaved }: Omit<FormProps, 'def'>) {
  const [value, setValue] = useState(String(obj.spec?.replicas ?? 0))
  return (
    <FormDialog title="Edit Pod count" onClose={onClose}
      onSubmit={async () => { await mergePatch(`${path}/scale`, { spec: { replicas: Number(value) } }); onSaved() }}>
      <p>Desired number of Pods for <b>{obj.metadata.name}</b>:</p>
      <input type="number" min={0} step={1} required value={value} onChange={(e) => setValue(e.target.value)} aria-label="Pod count" />
    </FormDialog>
  )
}

function Delete({ kind, obj, path, mustType, onClose, onSaved }: Omit<FormProps, 'def'> & { kind: string; mustType: boolean }) {
  const [typed, setTyped] = useState('')
  const { name, namespace } = obj.metadata
  return (
    <FormDialog title={`Delete ${kind}?`} confirm={`Delete ${kind}`} danger onClose={onClose}
      disabled={mustType && typed !== name} onSubmit={async () => { await remove(path); onSaved() }}>
      <p>Object <b>{name}</b>{namespace && <> in project <b>{namespace}</b></>} will be permanently deleted.</p>
      {mustType && (
        <label>Type <b>{name}</b> to confirm
          <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
        </label>
      )}
    </FormDialog>
  )
}

/** Object actions in the order of the OpenShift console, with their dialogs. */
export function useActions(def: ResourceDef, onDone: (deleted: boolean) => void) {
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [error, setError] = useState<Error>()
  const navigate = useNavigate()

  const items = (o: K8sObject): MenuItem[] => {
    if (def.key === 'events') return []
    const { name, namespace } = o.metadata
    const path = itemPath(def, namespace, name)
    const kind = def.kind === 'Namespace' ? 'Project' : def.kind
    const saved = () => onDone(false)
    const quick = (p: Promise<unknown>) => { setError(undefined); p.then(saved, setError) }
    const open = (render: Dialog) => () => setDialog(() => render)
    const form = (Form: (p: FormProps) => ReactNode) =>
      open((close) => <Form def={def} obj={o} path={path} onClose={close} onSaved={saved} />)
    const is = (...keys: string[]) => keys.includes(def.key)
    const out: MenuItem[] = []
    const add = (label: string, run: () => void) => out.push({ label, run })

    if (is('deployments', 'statefulsets', 'replicasets')) {
      add('Edit Pod count', open((close) => <PodCount obj={o} path={path} onClose={close} onSaved={saved} />))
    }
    if (is('deployments', 'statefulsets')) {
      add('Add HorizontalPodAutoscaler', form(AutoscalerForm))
      add('Add PodDisruptionBudget', form(DisruptionBudgetForm))
    }
    if (is('deployments')) {
      const paused = !!o.spec?.paused
      add(paused ? 'Resume rollouts' : 'Pause rollouts', () => quick(mergePatch(path, { spec: { paused: !paused } })))
    }
    if (is('deployments', 'statefulsets', 'daemonsets')) {
      add('Restart rollout', open((close) => (
        <FormDialog title="Restart rollout" confirm="Restart" onClose={close} disabled={!!o.spec?.paused} onSubmit={async () => {
          await mergePatch(path, {
            spec: { template: { metadata: { annotations: { 'kubectl.kubernetes.io/restartedAt': new Date().toISOString() } } } },
          })
          saved()
        }}>
          <p>{o.spec?.paused ? 'Rollouts are paused. Resume them first.' : 'Pods will be recreated according to the update strategy.'}</p>
        </FormDialog>
      )))
      add('Add storage', form(StorageForm))
      if (is('deployments')) add('Edit update strategy', form(StrategyForm))
      add('Edit resource limits', form(ResourcesForm))
      add('Edit Health Checks', form(HealthChecksForm))
    }
    if (is('nodes')) {
      const off = !!o.spec?.unschedulable
      add(off ? 'Uncordon Node' : 'Cordon Node', () => quick(mergePatch(path, { spec: { unschedulable: !off } })))
    }
    if (is('cronjobs')) {
      const off = !!o.spec?.suspend
      add(off ? 'Resume CronJob' : 'Suspend CronJob', () => quick(mergePatch(path, { spec: { suspend: !off } })))
      add('Run CronJob now', () => quick(create(`${apiBase(def)}/namespaces/${namespace}/jobs`, {
        apiVersion: 'batch/v1',
        kind: 'Job',
        metadata: {
          name: `${name.slice(0, 45)}-manual-${Math.floor(Date.now() / 1000)}`,
          labels: o.spec.jobTemplate.metadata?.labels,
          annotations: { ...o.spec.jobTemplate.metadata?.annotations, 'cronjob.kubernetes.io/instantiate': 'manual' },
          ownerReferences: [{ apiVersion: 'batch/v1', kind: 'CronJob', name, uid: o.metadata.uid, controller: true }],
        },
        spec: o.spec.jobTemplate.spec,
      })))
    }
    for (const field of ['labels', 'annotations'] as const) {
      add(`Edit ${field}`, open((close) => <MetadataForm field={field} def={def} obj={o} path={path} onClose={close} onSaved={saved} />))
    }
    add(`Edit ${kind}`, () => navigate(`${detailsUrl(def.key, namespace, name)}?tab=yaml`))
    add(`Delete ${kind}`, open((close) => (
      <Delete kind={kind} obj={o} path={path} onClose={close} onSaved={() => onDone(true)}
        mustType={is('namespaces', 'nodes', 'customresourcedefinitions', 'persistentvolumes', 'persistentvolumeclaims')} />
    )))
    return out
  }

  const element = (
    <>
      <ErrorAlert error={error} />
      {dialog?.(() => setDialog(null))}
    </>
  )
  return { items, element }
}
