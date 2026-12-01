import { useState } from 'react'
import { jsonPatch, k8s } from '../api'
import type { K8sObject } from '../k8s'
import { envPatch, envSource, type EnvVar } from '../patches'
import { ErrorAlert } from './common'

interface Target { list: 'containers' | 'initContainers'; index: number; name: string; env?: EnvVar[]; envFrom?: any[] }

const targets = (obj: K8sObject): Target[] =>
  (['containers', 'initContainers'] as const).flatMap((list) =>
    (obj.spec?.template?.spec?.[list] ?? []).map((c: any, index: number) => ({ list, index, name: c.name, env: c.env, envFrom: c.envFrom })))

/** Environment variables of a workload's containers. */
export default function Environment({ path, initial }: { path: string; initial: K8sObject }) {
  // A snapshot is edited, so polling never overwrites unsaved changes.
  const [obj, setObj] = useState(initial)
  const [selected, setSelected] = useState(0)
  const [version, setVersion] = useState(0)
  const all = targets(obj)
  const target = all[selected] ?? all[0]
  const load = (next: K8sObject) => { setObj(next); setVersion((v) => v + 1) }

  return (
    <div className="card">
      <div className="toolbar">
        <label>Container:{' '}
          <select value={selected} onChange={(e) => setSelected(Number(e.target.value))}>
            {all.map((t, i) => <option key={`${t.list}-${t.name}`} value={i}>{t.name}{t.list === 'initContainers' ? ' (init)' : ''}</option>)}
          </select>
        </label>
      </div>
      <Editor key={`${selected}-${version}`} path={path} target={target} onLoad={load} />
    </div>
  )
}

function Editor({ path, target, onLoad }: { path: string; target: Target; onLoad: (obj: K8sObject) => void }) {
  const [rows, setRows] = useState<EnvVar[]>(() => target.env ?? [])
  const [error, setError] = useState<Error>()
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState(false)
  const changed = JSON.stringify(rows) !== JSON.stringify(target.env ?? [])
  const update = (next: EnvVar[]) => { setRows(next); setSaved(false) }
  const set = (i: number, change: Partial<EnvVar>) => update(rows.map((r, n) => (n === i ? { ...r, ...change } : r)))
  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    setError(undefined)
    try { await action() } catch (e) { setError(e as Error) }
    setBusy(false)
  }
  const reload = () => run(async () => onLoad(await k8s<K8sObject>(path)))
  const save = () => run(async () => {
    const next = await jsonPatch(path, envPatch(target.list, target.index, target.name, target.env, rows))
    setSaved(true)
    // keep this editor (and its message) mounted until the values are shown
    target.env = next.spec.template.spec[target.list][target.index].env
    setRows(target.env ?? [])
  })

  return (
    <>
      {!rows.length && <p className="muted">No environment variables.</p>}
      {rows.length > 0 && (
        <div className="env-rows">
          <b>Name</b><b>Value</b><span />
          {rows.map((r, i) => (
            <div className="pair" key={i}>
              <input value={r.name} onChange={(e) => set(i, { name: e.target.value })} aria-label={`Name ${i + 1}`} spellCheck={false} />
              {r.valueFrom
                ? <span className="muted">{envSource(r.valueFrom)}</span>
                : <input value={r.value ?? ''} onChange={(e) => set(i, { value: e.target.value })} aria-label={`Value ${i + 1}`} spellCheck={false} />}
              <button type="button" className="btn-icon" aria-label={`Remove variable ${i + 1}`} onClick={() => update(rows.filter((_, n) => n !== i))}>✕</button>
            </div>
          ))}
        </div>
      )}
      <button type="button" className="btn-link" onClick={() => update([...rows, { name: '', value: '' }])}>+ Add variable</button>
      {target.envFrom && (
        <ul className="env-from muted">
          {target.envFrom.map((f, i) => (
            <li key={i}>All keys from {f.configMapRef ? `ConfigMap ${f.configMapRef.name}` : `Secret ${f.secretRef?.name}`}{f.prefix && ` with prefix ${f.prefix}`}</li>
          ))}
        </ul>
      )}
      <ErrorAlert error={error} />
      {saved && <div className="alert alert-ok">Saved. Pods are being updated.</div>}
      <div className="toolbar">
        <button className="btn btn-primary" disabled={busy || !changed} onClick={save}>Save</button>
        <button className="btn" disabled={busy} onClick={reload}>Reload</button>
      </div>
    </>
  )
}
