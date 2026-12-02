import { useEffect, useRef, useState } from 'react'
import { mergePatch } from '../api'
import type { K8sObject } from '../k8s'
import { ErrorAlert } from './common'

const R = 45
const C = 2 * Math.PI * R

/**
 * Pod count with a ring and the two arrows of the OpenShift console. A click changes the number at once;
 * the requests go one after another, so quick clicks never overtake each other.
 */
export default function PodScaler({ obj, path, onChanged }: { obj: K8sObject; path: string; onChanged: () => void }) {
  const actual: number = obj.spec?.replicas ?? 0
  const ready: number = obj.status?.readyReplicas ?? 0
  const [wanted, setWanted] = useState<number | null>(null)
  const [error, setError] = useState<Error>()
  const queue = useRef<Promise<unknown>>(Promise.resolve())
  const shown = wanted ?? actual
  // the cluster caught up: show its number again
  useEffect(() => { if (wanted === actual) setWanted(null) }, [wanted, actual])

  const change = (delta: number) => {
    const next = Math.max(0, shown + delta)
    if (next === shown) return
    setWanted(next)
    setError(undefined)
    queue.current = queue.current
      .then(() => mergePatch(`${path}/scale`, { spec: { replicas: next } }))
      .then(onChanged, (e: Error) => { setError(e); setWanted(null); onChanged() })
  }
  const fill = shown > 0 ? Math.min(1, ready / shown) : 0

  return (
    <div className="pod-scaler">
      <div className="scaler-ring" role="img" aria-label={`${ready} of ${shown} pods ready`}>
        <svg viewBox="0 0 100 100" width="136" height="136" aria-hidden>
          <circle cx="50" cy="50" r={R} fill="none" strokeWidth="5" className="ring-track" />
          <circle cx="50" cy="50" r={R} fill="none" strokeWidth="5" className={`ring-fill ${ready < shown ? 'busy' : ''}`}
            strokeDasharray={`${C * fill} ${C}`} transform="rotate(-90 50 50)" />
        </svg>
        <div className="scaler-count"><b>{shown}</b><span>{shown === 1 ? 'pod' : 'pods'}</span></div>
      </div>
      <div className="scaler-buttons">
        <button type="button" className="btn-icon" aria-label="Increase the pod count" onClick={() => change(1)}>
          <svg viewBox="0 0 16 16" width="26" height="26" aria-hidden fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 10.5l5-5 5 5" /></svg>
        </button>
        <button type="button" className="btn-icon" aria-label="Decrease the pod count" disabled={shown === 0} onClick={() => change(-1)}>
          <svg viewBox="0 0 16 16" width="26" height="26" aria-hidden fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 5.5l5 5 5-5" /></svg>
        </button>
      </div>
      <div className="scaler-text">
        <div>{ready} of {shown} ready</div>
        {obj.status?.updatedReplicas !== undefined && obj.status.updatedReplicas !== actual && <div className="muted">{obj.status.updatedReplicas} updated</div>}
        <ErrorAlert error={error} />
      </div>
    </div>
  )
}
