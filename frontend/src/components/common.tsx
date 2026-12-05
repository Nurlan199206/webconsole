import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { detailsUrl } from '../k8s'
import { builtinByKind } from '../resourceDefs'

const good = ['Admitted', 'Running', 'Ready', 'Active', 'Bound', 'Succeeded', 'Completed', 'Available', 'Complete', 'True']
const bad = /Rejected|Error|Fail|BackOff|NotReady|Lost|Evicted|OOMKilled|Invalid|ErrImage|False/
const busy = /Pending|Creating|Terminating|Init|Progressing|Released|Updating/

export const statusTone = (value: string) =>
  bad.test(value) ? 'bad' : busy.test(value) || value.includes('SchedulingDisabled') ? 'busy' : good.includes(value) ? 'good' : ''

type StatusIconName = 'check' | 'error' | 'warning' | 'pending' | 'progress' | 'ban' | 'pause' | 'info' | 'unknown'

// Filled icons, as in the OpenShift console: a disc (a triangle for warnings) in the status color with a white symbol.
const symbols: Record<StatusIconName, ReactNode> = {
  check: <path d="M7 12.4l3.3 3.3L17 8.8" />,
  error: <path d="M8.5 8.5l7 7M15.5 8.5l-7 7" />,
  warning: <path d="M12 8.5v5M12 16.7v.1" />,
  pending: <path d="M12 7v5.2l3.4 2" />,
  progress: <path className="spin" d="M12 6.5a5.5 5.5 0 1 1-5.5 5.5" />,
  ban: <><circle cx="12" cy="12" r="5" /><path d="M8.5 15.5l7-7" /></>,
  pause: <path d="M9.6 8.2v7.6M14.4 8.2v7.6" />,
  info: <path d="M12 11v5.5M12 7.6v.1" />,
  unknown: <path d="M9.6 9.7a2.5 2.5 0 1 1 4 2c-.9.6-1.6 1.1-1.6 2.2M12 17.2v.1" />,
}

export function StatusIcon({ name }: { name: StatusIconName }) {
  return (
    <svg className={`status-icon si-${name}`} width="20" height="20" viewBox="0 0 24 24" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {name === 'warning'
        ? <path d="M12 2.8L22.2 20.8H1.8z" fill="currentColor" stroke="currentColor" strokeWidth="2.4" />
        : <circle cx="12" cy="12" r="11" fill="currentColor" />}
      <g stroke="#fff" strokeWidth="2.2">{symbols[name]}</g>
    </svg>
  )
}

/** Status is shown by icon and label, never by color alone: the shape tells the states apart. */
export function Status({ value }: { value?: string }) {
  if (!value) return <>—</>
  const icon: StatusIconName =
    /Terminating/.test(value) ? 'ban'
    : /NotReady|^Warning$/.test(value) ? 'warning'
    : value === 'Normal' ? 'info'
    : bad.test(value) ? 'error'
    : /Pending/.test(value) ? 'pending'
    : busy.test(value) ? 'progress'
    : value.includes('SchedulingDisabled') ? 'pause'
    : good.includes(value) ? 'check'
    : 'unknown'
  return <span className="status"><StatusIcon name={icon} /><span className="status-text">{value}</span></span>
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
  disabled?: boolean
}

export function Menu({ items, label = '⋮' }: { items: MenuItem[]; label?: string }) {
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!pos) return
    const close = () => setPos(null)
    // Only scrolling that moves the button closes the menu: the logs and a long menu scroll by themselves.
    const scrolled = (e: Event) => { if (e.target instanceof Node && e.target.contains(toggle.current)) close() }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    window.addEventListener('click', close)
    window.addEventListener('resize', close)
    window.addEventListener('keydown', key)
    document.addEventListener('scroll', scrolled, true)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('resize', close)
      window.removeEventListener('keydown', key)
      document.removeEventListener('scroll', scrolled, true)
    }
  }, [pos])
  return (
    <>
      <button
        ref={toggle}
        className={label === '⋮' ? 'btn-icon' : 'btn menu-toggle'}
        aria-label={label === '⋮' ? 'Actions' : undefined}
        aria-expanded={!!pos}
        onClick={(e) => {
          e.stopPropagation()
          const r = e.currentTarget.getBoundingClientRect()
          const height = Math.min(items.length * 40 + 18, window.innerHeight - 8)
          // below the button, else above it, else as low as it fits
          const top = r.bottom + height <= window.innerHeight ? r.bottom
            : r.top - height >= 4 ? r.top - height
            : Math.max(4, window.innerHeight - height - 4)
          setPos(pos ? null : { top, right: window.innerWidth - r.right })
        }}
      >{label.endsWith(' ▾') ? <>{label.slice(0, -2)}<span className="caret" aria-hidden /></> : label}</button>
      {pos && (
        <div className="menu" style={pos} role="menu">
          {items.map((i) => (
            <button key={i.label} role="menuitem" disabled={i.disabled} onClick={i.run}>{i.label}</button>
          ))}
        </div>
      )}
    </>
  )
}
