import { useEffect, useRef, useState, type ReactNode } from 'react'
import { getMetrics, type Metrics } from '../api'
import { nearest, niceMax, segments, type Point } from '../chart'
import { formatCpu, formatMemory } from '../k8s'
import { ErrorAlert, Loading } from './common'

const REFRESH_MS = 30_000
const HEIGHT = 80
const ranges = [['1h', '1 hour'], ['6h', '6 hours'], ['24h', '24 hours']] as const

interface Row {
  title: string
  series: { key: string; label: string }[]
  format: (v: number) => string
  /** sizes are in bytes: round the axis to powers of two */
  binary?: boolean
  /** what the current value is compared with */
  total?: { key?: string; value?: number; label: string }
}

const bytes = (v: number) => formatMemory(v)
// Network traffic of a quiet pod is far below a MiB.
const rate = (v: number) => (v >= 2 ** 20 ? `${formatMemory(v)}/s` : v >= 1024 ? `${(v / 1024).toFixed(1)} KiB/s` : `${Math.round(v)} B/s`)
const one = (key: string) => [{ key, label: '' }]
const network: Row = { title: 'Network transfer', series: [{ key: 'networkIn', label: 'In' }, { key: 'networkOut', label: 'Out' }], format: rate, binary: true }

export const nodeRows: Row[] = [
  { title: 'CPU', series: one('cpu'), format: formatCpu, total: { key: 'cpuTotal', label: 'cores' } },
  { title: 'Memory', series: one('memory'), format: bytes, binary: true, total: { key: 'memoryTotal', label: '' } },
  { title: 'Filesystem', series: one('filesystem'), format: bytes, binary: true, total: { key: 'filesystemTotal', label: '' } },
  network,
  { title: 'Pod count', series: one('pods'), format: (v) => String(Math.round(v)) },
]

export const clusterRows: Row[] = [
  { title: 'CPU', series: [{ key: 'cpu', label: 'Usage' }, { key: 'cpuRequests', label: 'Requests' }], format: formatCpu, total: { key: 'cpuTotal', label: 'cores' } },
  { title: 'Memory', series: [{ key: 'memory', label: 'Usage' }, { key: 'memoryRequests', label: 'Requests' }], format: bytes, binary: true, total: { key: 'memoryTotal', label: '' } },
  { title: 'Filesystem', series: one('filesystem'), format: bytes, binary: true, total: { key: 'filesystemTotal', label: '' } },
  network,
  { title: 'Pod count', series: one('pods'), format: (v) => String(Math.round(v)) },
]

export const podRows = (limits: { cpu: number; memory: number }): Row[] => [
  { title: 'CPU', series: one('cpu'), format: formatCpu, total: limits.cpu ? { value: limits.cpu, label: 'limit' } : undefined },
  { title: 'Memory', series: one('memory'), format: bytes, binary: true, total: limits.memory ? { value: limits.memory, label: 'limit' } : undefined },
  { title: 'Filesystem', series: one('filesystem'), format: bytes, binary: true },
  network,
]

/** The sum over all pods of a Deployment, StatefulSet or DaemonSet that exist now. */
export const workloadRows: Row[] = [
  { title: 'CPU', series: one('cpu'), format: formatCpu },
  { title: 'Memory', series: one('memory'), format: bytes, binary: true },
  { title: 'Filesystem', series: one('filesystem'), format: bytes, binary: true },
  network,
]

/** Graphs from Prometheus, like the Utilization card of the OpenShift console. */
export default function Utilization({ path, rows, unconfigured }: { path: string; rows: Row[]; unconfigured?: ReactNode }) {
  const [range, setRange] = useState<string>('1h')
  const [data, setData] = useState<{ range: string; metrics: Metrics }>()
  const [error, setError] = useState<Error>()

  useEffect(() => {
    const ctrl = new AbortController()
    let timer: number | undefined
    const run = async () => {
      if (!document.hidden) {
        try {
          const metrics = await getMetrics(path, range, ctrl.signal)
          if (ctrl.signal.aborted) return
          setData({ range, metrics })
          setError(undefined)
        } catch (e) {
          if (ctrl.signal.aborted) return
          setError(e as Error)
        }
      }
      timer = window.setTimeout(run, REFRESH_MS)
    }
    run()
    return () => { ctrl.abort(); clearTimeout(timer) }
  }, [path, range])

  const metrics = data?.range === range ? data.metrics : undefined
  if (unconfigured && ((metrics && !metrics.configured) || (error as { status?: number } | undefined)?.status === 403)) return <>{unconfigured}</>
  return (
    <div className="card">
      <div className="util-head">
        <h2>Utilization</h2>
        <select value={range} onChange={(e) => setRange(e.target.value)} aria-label="Time range">
          {ranges.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </div>
      <ErrorAlert error={error} />
      {!metrics ? (!error && <Loading />)
        : !metrics.configured ? <p className="muted">Graphs need Prometheus: start the console with <code>-prometheus-url</code>.</p>
        : rows.map((row) => <ChartRow key={row.title} row={row} metrics={metrics} />)}
    </div>
  )
}

const clock = (t: number) => new Date(t * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })

function ChartRow({ row, metrics }: { row: Row; metrics: Metrics }) {
  const box = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [hover, setHover] = useState<number>()
  useEffect(() => {
    if (!box.current) return
    const observer = new ResizeObserver(([e]) => setWidth(e.contentRect.width))
    observer.observe(box.current)
    return () => observer.disconnect()
  }, [])

  const { start = 0, end = 1, step = 30, series = {} } = metrics
  const lines = row.series.map((s) => ({ ...s, points: (series[s.key]?.points ?? []) as Point[] }))
  const values = lines.flatMap((l) => l.points.map((p) => p[1]))
  const max = niceMax(Math.max(0, ...values), row.binary)
  const x = (t: number) => ((t - start) / (end - start)) * width
  const y = (v: number) => HEIGHT - (Math.min(v, max) / max) * (HEIGHT - 4)
  const last = (points: Point[]) => points[points.length - 1]?.[1]
  const totalPoints = row.total?.key ? (series[row.total.key]?.points ?? []) as Point[] : []
  const total = row.total?.value ?? last(totalPoints)
  const current = lines.map((l) => {
    const v = last(l.points)
    return v === undefined ? undefined : `${l.label ? `${l.label} ` : ''}${row.format(v)}`
  }).filter(Boolean)
  const at = hover === undefined ? [] : lines.map((l) => nearest(l.points, hover, step))
  const hoverTime = at.find(Boolean)?.[0]
  const ticks = [0, 1, 2, 3, 4].map((i) => start + ((end - start) * i) / 4)

  return (
    <div className="util-row">
      <div className="util-label">
        <b>{row.title}</b>
        <span>{current.length ? current.join(' · ') : 'Not available'}</span>
        {current.length > 0 && total !== undefined && (
          <span className="muted">of {row.total!.label === 'cores' ? `${total} cores` : `${row.format(total)} ${row.total!.label}`}</span>
        )}
        {lines.length > 1 && (
          <span className="util-legend">
            {lines.map((l, i) => <span key={l.key}><i className={`util-key util-s${i}`} />{l.label}</span>)}
          </span>
        )}
      </div>
      <div className="util-chart" ref={box}>
        {!values.length ? <div className="util-empty muted">No datapoints found.</div> : width > 0 && (
          <>
            <div className="util-max muted">{row.format(max)}</div>
            <svg width={width} height={HEIGHT} role="img" aria-label={`${row.title}: ${current.join(', ')}`}
              onPointerMove={(e) => setHover(start + ((e.clientX - e.currentTarget.getBoundingClientRect().left) / width) * (end - start))}
              onPointerLeave={() => setHover(undefined)}>
              {[y(max), y(max / 2), HEIGHT - 0.5].map((v) => <line key={v} className="util-grid" x1={0} x2={width} y1={v} y2={v} />)}
              {lines.map((l, i) => segments(l.points, step).map((s) => {
                const d = s.map((p, n) => `${n ? 'L' : 'M'}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join('')
                return (
                  <g key={`${l.key}-${s[0][0]}`} className={`util-s${i}`}>
                    <path className="util-area" d={`${d}L${x(s[s.length - 1][0])},${HEIGHT}L${x(s[0][0])},${HEIGHT}Z`} />
                    {/* a single sample has no line: draw a dot */}
                    {s.length === 1 ? <circle cx={x(s[0][0])} cy={y(s[0][1])} r={2.5} /> : <path className="util-line" d={d} />}
                  </g>
                )
              }))}
              {hoverTime !== undefined && <line className="util-cursor" x1={x(hoverTime)} x2={x(hoverTime)} y1={0} y2={HEIGHT} />}
              {at.map((p, i) => p && <circle key={i} className={`util-point util-s${i}`} cx={x(p[0])} cy={y(p[1])} r={4} />)}
            </svg>
            {hoverTime !== undefined && (
              <div className="util-tip" style={x(hoverTime) < width / 2 ? { left: x(hoverTime) + 10 } : { right: width - x(hoverTime) + 10 }}>
                <span className="muted">{clock(hoverTime)}</span>
                {lines.map((l, i) => at[i] && <span key={l.key}><i className={`util-key util-s${i}`} /><b>{row.format(at[i]![1])}</b> {l.label}</span>)}
              </div>
            )}
          </>
        )}
        <div className="util-times muted">{ticks.map((t) => <span key={t}>{clock(t)}</span>)}</div>
      </div>
    </div>
  )
}
