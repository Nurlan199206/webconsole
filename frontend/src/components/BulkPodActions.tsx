import { useState } from 'react'
import { remove } from '../api'
import { itemPath, type K8sObject } from '../k8s'
import { builtinByKind } from '../resourceDefs'
import { Menu } from './common'
import FormDialog from './FormDialog'

type Mode = 'delete' | 'restart'

const owned = (pod: K8sObject) => !!pod.metadata.ownerReferences?.length

/** Delete the selected pods, or restart them (delete, so that their controllers create new ones). */
export default function BulkPodActions({ pods, selecting, onToggleSelecting, onDone }: {
  pods: K8sObject[]
  selecting: boolean
  onToggleSelecting: () => void
  onDone: () => void
}) {
  const [mode, setMode] = useState<Mode | null>(null)
  const def = builtinByKind('Pod')!

  // A pod without an owner is not recreated, so it is never restarted this way.
  const targets = mode === 'restart' ? pods.filter(owned) : pods
  const skipped = pods.length - targets.length
  const list = targets.map((p) => `${p.metadata.namespace}/${p.metadata.name}`)

  const run = async () => {
    const results = await Promise.allSettled(targets.map((p) => remove(itemPath(def, p.metadata.namespace, p.metadata.name))))
    const failed = results.flatMap((r, i) => (r.status === 'rejected' ? [`${list[i]}: ${(r.reason as Error).message}`] : []))
    onDone()
    if (failed.length) throw new Error(`${failed.length} of ${targets.length} failed:\n${failed.join('\n')}`)
  }

  return (
    <>
      <span className="muted selected-count">{pods.length > 0 && `Selected: ${pods.length}`}</span>
      <Menu label="Actions ▾" items={[
        { label: selecting ? 'Hide selection' : 'Enable selection', run: onToggleSelecting },
        // nothing to restart or delete until pods are ticked, so these cannot be clicked by accident
        { label: pods.length > 1 ? 'Restart Pods' : 'Restart Pod', run: () => setMode('restart'), disabled: !pods.length },
        { label: pods.length > 1 ? 'Delete Pods' : 'Delete Pod', run: () => setMode('delete'), disabled: !pods.length },
      ]} />
      {mode && (
        <FormDialog title={mode === 'delete' ? `Delete ${pods.length} Pod${pods.length > 1 ? 's' : ''}?` : `Restart ${targets.length} Pod${targets.length === 1 ? '' : 's'}?`}
          confirm={mode === 'delete' ? 'Delete' : 'Restart'} danger={mode === 'delete'} disabled={!targets.length}
          onClose={() => setMode(null)} onSubmit={run}>
          <p>
            {mode === 'delete'
              ? 'These pods will be deleted. Pods that belong to a controller are recreated; others are gone for good.'
              : 'These pods will be deleted, and their controllers will create new ones.'}
          </p>
          {skipped > 0 && <p className="muted">{skipped} without a controller will not be restarted: nothing would recreate them.</p>}
          <ul className="bulk-list">{list.map((n) => <li key={n}>{n}</li>)}</ul>
        </FormDialog>
      )}
    </>
  )
}
