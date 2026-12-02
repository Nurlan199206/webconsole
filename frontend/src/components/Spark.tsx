import type { CSSProperties } from 'react'

const W = 56
const H = 16

/** A tiny graph of the recent values, scaled to its own maximum: it shows the shape, the number next to it the size. */
export default function Spark({ points, format, label }: { points?: [number, number][]; format: (v: number) => string; label: string }) {
  if (!points || points.length < 2) return <span className="spark spark-empty" aria-hidden />
  const t0 = points[0][0]
  const span = points[points.length - 1][0] - t0 || 1
  const max = Math.max(...points.map((p) => p[1])) || 1
  const x = (t: number) => ((t - t0) / span) * W
  const y = (v: number) => H - 1 - (v / max) * (H - 3)
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join('')
  return (
    <svg className="spark" width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${label} over the last hour, up to ${format(max)}`}
      style={{ '--series': 'var(--series-0)' } as CSSProperties}>
      <title>{`${label}, last hour: up to ${format(max)}`}</title>
      <path className="spark-area" d={`${line}L${W},${H}L0,${H}Z`} />
      <path className="spark-line" d={line} />
    </svg>
  )
}
