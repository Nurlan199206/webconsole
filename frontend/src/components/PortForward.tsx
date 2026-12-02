import { useEffect, useState, type FormEvent } from 'react'
import { listForwards, startForward, stopForward, type Forward } from '../api'
import type { K8sObject } from '../k8s'
import { ErrorAlert, Loading } from './common'

/** The ports the containers of the pod declare. */
export function declaredPorts(pod: K8sObject): { port: number; label: string }[] {
  const seen = new Set<number>()
  const out: { port: number; label: string }[] = []
  for (const c of pod.spec?.containers ?? []) {
    for (const p of c.ports ?? []) {
      if ((p.protocol ?? 'TCP') !== 'TCP' || seen.has(p.containerPort)) continue
      seen.add(p.containerPort)
      out.push({ port: p.containerPort, label: `${p.containerPort}${p.name ? ` (${p.name})` : ''} · ${c.name}` })
    }
  }
  return out
}

/** Opens a local port of the host that runs the console and carries it to a port of the pod. */
export default function PortForward({ pod }: { pod: K8sObject }) {
  const { name, namespace } = pod.metadata
  const ports = declaredPorts(pod)
  const [forwards, setForwards] = useState<Forward[]>()
  const [error, setError] = useState<Error>()
  const [port, setPort] = useState(ports[0] ? String(ports[0].port) : '')
  const [local, setLocal] = useState('')
  const [busy, setBusy] = useState(false)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    let live = true
    listForwards().then((r) => { if (live) setForwards(r.items) }, (e) => { if (live) setError(e) })
    return () => { live = false }
  }, [tick])

  const start = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(undefined)
    try {
      await startForward({ namespace: namespace!, pod: name, port: Number(port), localPort: local ? Number(local) : undefined })
      setLocal('')
      setTick((t) => t + 1)
    } catch (err) { setError(err as Error) }
    setBusy(false)
  }
  const stop = async (id: string) => {
    try { await stopForward(id) } catch (err) { setError(err as Error) }
    setTick((t) => t + 1)
  }

  return (
    <div className="card">
      <h2>Port forwarding</h2>
      <p className="muted">
        Opens a port on <b>127.0.0.1 of the host where the console runs</b> and carries it to a port of this pod, like
        <code> kubectl port-forward</code>. Anybody on that host can use the port; it closes when you stop it or sign out.
      </p>
      <form className="toolbar" onSubmit={start}>
        <label>Pod port{' '}
          {ports.length > 0 && (
            <select value={ports.some((p) => String(p.port) === port) ? port : ''} onChange={(e) => e.target.value && setPort(e.target.value)} aria-label="Declared ports">
              {ports.map((p) => <option key={p.port} value={p.port}>{p.label}</option>)}
              <option value="">other…</option>
            </select>
          )}{' '}
          <input type="number" min={1} max={65535} required value={port} onChange={(e) => setPort(e.target.value)} aria-label="Pod port" style={{ width: 90 }} />
        </label>
        <label>Local port{' '}
          <input type="number" min={1024} max={65535} placeholder="any free" value={local} onChange={(e) => setLocal(e.target.value)} aria-label="Local port" style={{ width: 110 }} />
        </label>
        <button className="btn btn-primary" disabled={busy || !port}>Forward</button>
      </form>
      <ErrorAlert error={error} />
      {!forwards ? (!error && <Loading />) : forwards.length === 0 ? <div className="muted">No active forwards.</div> : (
        <table className="table">
          <thead><tr><th>Local address</th><th>Pod</th><th>Port</th><th /></tr></thead>
          <tbody>
            {forwards.map((f) => (
              <tr key={f.id}>
                <td><a href={`http://${f.address}`} target="_blank" rel="noreferrer">{f.address}</a></td>
                <td>{f.namespace}/{f.pod}</td>
                <td>{f.port}</td>
                <td><button className="btn" onClick={() => stop(f.id)}>Stop</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}
