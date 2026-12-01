import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { detailsUrl } from '../k8s'
import { builtinByKind } from '../resourceDefs'

const good = ['Running', 'Ready', 'Active', 'Bound', 'Succeeded', 'Completed', 'Available', 'Complete', 'True']
const bad = /Error|Fail|BackOff|NotReady|Lost|Evicted|OOMKilled|Invalid|ErrImage|False/
const busy = /Pending|Creating|Terminating|Init|Progressing|Released|Updating/

/** Status is shown by icon and label, never by color alone. */
export function Status({ value }: { value?: string }) {
  if (!value) return <>—</>
  const [cls, icon] = bad.test(value) ? ['bad', '✖']
    : busy.test(value) ? ['busy', '◔']
    : value.includes('SchedulingDisabled') ? ['busy', '⏸']
    : good.includes(value) ? ['good', '✔']
    : ['', '○']
  return <span className="status"><span className={`status-icon ${cls}`} aria-hidden>{icon}</span>{value}</span>
}

const badgeColors = ['#009596', '#004080', '#8461f7', '#2b9af3', '#486b00', '#a18fff', '#8f4700', '#3e8635']

export function Badge({ kind }: { kind: string }) {
  const abbr = kind.replace(/[^A-Z]/g, '').slice(0, 3) || kind.slice(0, 1).toUpperCase()
  const hash = [...kind].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 0)
  return <span className="badge" style={{ background: badgeColors[hash % badgeColors.length] }} title={kind}>{abbr}</span>
}

export const Logo = () => <img className="logo" src="/kubernetes.svg" alt="" />

export function ResourceLink({ kind, name, namespace }: { kind: string; name?: string; namespace?: string }) {
  if (!name) return <>—</>
  const def = builtinByKind(kind)
  return (
    <span className="res-link">
      <Badge kind={kind} />
      {def ? <Link to={detailsUrl(def.key, def.namespaced ? namespace : undefined, name)}>{name}</Link> : name}
    </span>
  )
}

export function ErrorAlert({ error }: { error?: Error | string }) {
  if (!error) return null
  return <div className="alert alert-error" role="alert">{typeof error === 'string' ? error : error.message}</div>
}

export const Loading = () => <div className="empty">Loading…</div>

export function Labels({ labels }: { labels?: Record<string, string> }) {
  const entries = Object.entries(labels ?? {})
  if (!entries.length) return <>—</>
  return <div className="labels">{entries.map(([k, v]) => <span className="label" key={k}>{k}={v}</span>)}</div>
}

export function Modal({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { if (!ref.current?.open) ref.current?.showModal() }, [])
  return (
    <dialog ref={ref} className="modal" onClose={onClose}>
      <h2>{title}</h2>
      {children}
    </dialog>
  )
}

export interface MenuItem {
  label: string
  run: () => void
  danger?: boolean
}

export function Menu({ items, label = '⋮' }: { items: MenuItem[]; label?: string }) {
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null)
  useEffect(() => {
    if (!pos) return
    const close = () => setPos(null)
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    window.addEventListener('click', close)
    window.addEventListener('resize', close)
    window.addEventListener('keydown', key)
    document.addEventListener('scroll', close, true)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('resize', close)
      window.removeEventListener('keydown', key)
      document.removeEventListener('scroll', close, true)
    }
  }, [pos])
  return (
    <>
      <button
        className={label === '⋮' ? 'btn-icon' : 'btn'}
        aria-label={label === '⋮' ? 'Actions' : undefined}
        aria-expanded={!!pos}
        onClick={(e) => {
          e.stopPropagation()
          const r = e.currentTarget.getBoundingClientRect()
          const height = items.length * 36 + 8
          const top = r.bottom + height > window.innerHeight ? Math.max(4, r.top - height) : r.bottom
          setPos(pos ? null : { top, right: window.innerWidth - r.right })
        }}
      >{label}</button>
      {pos && (
        <div className="menu" style={pos} role="menu">
          {items.map((i) => (
            <button key={i.label} role="menuitem" className={i.danger ? 'danger' : ''} onClick={i.run}>{i.label}</button>
          ))}
        </div>
      )}
    </>
  )
}
