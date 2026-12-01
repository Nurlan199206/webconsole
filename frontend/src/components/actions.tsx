import { useState, type FormEvent, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { create, mergePatch, remove } from '../api'
import { apiBase, detailsUrl, itemPath, kindLabel, type K8sObject, type ResourceDef } from '../k8s'
import { ErrorAlert, Modal, type MenuItem } from './common'

interface Dialog {
  title: string
  body: ReactNode
  confirm: string
  danger?: boolean
  /** this value must be typed to confirm */
  mustType?: string
  number?: number
  run: (value: number) => Promise<unknown>
}

function ActionDialog({ dialog, onClose }: { dialog: Dialog; onClose: () => void }) {
  const [typed, setTyped] = useState('')
  const [num, setNum] = useState(String(dialog.number ?? 0))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Error>()
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(undefined)
    try {
      await dialog.run(Number(num))
      onClose()
    } catch (err) {
      setError(err as Error)
      setBusy(false)
    }
  }
  return (
    <Modal title={dialog.title} onClose={onClose}>
      <form onSubmit={submit}>
        <div>{dialog.body}</div>
        {dialog.number !== undefined && (
          <input type="number" min={0} step={1} required value={num} onChange={(e) => setNum(e.target.value)} aria-label="Replica count" />
        )}
        {dialog.mustType && (
          <label>Type <b>{dialog.mustType}</b> to confirm
            <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
          </label>
        )}
        <ErrorAlert error={error} />
        <div className="modal-actions">
          <button type="submit" className={`btn ${dialog.danger ? 'btn-danger' : 'btn-primary'}`}
            disabled={busy || (!!dialog.mustType && typed !== dialog.mustType)}>{dialog.confirm}</button>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </Modal>
  )
}

/** Object actions: menu items and their dialog. */
export function useActions(def: ResourceDef, onDone: (deleted: boolean) => void) {
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [error, setError] = useState<Error>()
  const navigate = useNavigate()

  const items = (o: K8sObject): MenuItem[] => {
    const { name, namespace } = o.metadata
    const kind = kindLabel(def.kind)
    const path = itemPath(def, namespace, name)
    const quick = (p: Promise<unknown>) => { setError(undefined); p.then(() => onDone(false), setError) }
    const out: MenuItem[] = []
    if (def.key !== 'events') {
      out.push({ label: `Edit ${kind} YAML`, run: () => navigate(`${detailsUrl(def.key, namespace, name)}?tab=yaml`) })
    }
    if (['deployments', 'statefulsets', 'replicasets'].includes(def.key)) {
      out.push({
        label: `Scale ${kind}`,
        run: () => setDialog({
          title: `Scale ${kind} ${name}`,
          body: 'Desired number of replicas:',
          confirm: 'Save',
          number: o.spec?.replicas ?? 0,
          run: async (replicas) => { await mergePatch(`${path}/scale`, { spec: { replicas } }); onDone(false) },
        }),
      })
    }
    if (['deployments', 'statefulsets', 'daemonsets'].includes(def.key)) {
      out.push({
        label: `Restart ${kind}`,
        run: () => setDialog({
          title: `Restart ${kind} ${name}`,
          body: 'Pods will be recreated according to the update strategy.',
          confirm: 'Restart',
          run: async () => {
            await mergePatch(path, {
              spec: { template: { metadata: { annotations: { 'kubectl.kubernetes.io/restartedAt': new Date().toISOString() } } } },
            })
            onDone(false)
          },
        }),
      })
    }
    if (def.key === 'nodes') {
      const off = !!o.spec?.unschedulable
      out.push({ label: `${off ? 'Uncordon' : 'Cordon'} ${kind}`, run: () => quick(mergePatch(path, { spec: { unschedulable: !off } })) })
    }
    if (def.key === 'cronjobs') {
      const off = !!o.spec?.suspend
      out.push({ label: `${off ? 'Resume' : 'Suspend'} ${kind}`, run: () => quick(mergePatch(path, { spec: { suspend: !off } })) })
      out.push({
        label: `Run ${kind} now`,
        run: () => quick(create(`${apiBase(def)}/namespaces/${namespace}/jobs`, {
          apiVersion: 'batch/v1',
          kind: 'Job',
          metadata: {
            name: `${name.slice(0, 45)}-manual-${Math.floor(Date.now() / 1000)}`,
            labels: o.spec.jobTemplate.metadata?.labels,
            annotations: { ...o.spec.jobTemplate.metadata?.annotations, 'cronjob.kubernetes.io/instantiate': 'manual' },
            ownerReferences: [{ apiVersion: 'batch/v1', kind: 'CronJob', name, uid: o.metadata.uid, controller: true }],
          },
          spec: o.spec.jobTemplate.spec,
        })),
      })
    }
    out.push({
      label: `Delete ${kind}`,
      danger: true,
      run: () => setDialog({
        title: `Delete ${kind}?`,
        body: <>Object <b>{name}</b>{namespace && <> in project <b>{namespace}</b></>} will be permanently deleted.</>,
        confirm: `Delete ${kind}`,
        danger: true,
        mustType: ['namespaces', 'nodes', 'customresourcedefinitions', 'persistentvolumes', 'persistentvolumeclaims'].includes(def.key) ? name : undefined,
        run: async () => { await remove(path); onDone(true) },
      }),
    })
    return out
  }

  const element = (
    <>
      <ErrorAlert error={error} />
      {dialog && <ActionDialog dialog={dialog} onClose={() => setDialog(null)} />}
    </>
  )
  return { items, element }
}
