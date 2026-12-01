/** The scaling of the utilization graphs, kept free of React for testing. */

export type Point = [time: number, value: number]

/** A round number at or above the largest value, in 1024 steps for bytes. */
export function niceMax(max: number, binary = false): number {
  if (!(max > 0)) return 1
  const unit = binary ? 1024 ** Math.floor(Math.max(0, Math.log2(max) / 10)) : 10 ** Math.floor(Math.log10(max))
  const scaled = max / unit
  const steps = binary ? [1, 2, 4, 8, 16, 32, 64, 128, 256, 512, 1024] : [1, 2, 2.5, 5, 10]
  return steps.find((s) => scaled <= s)! * unit
}

/** Splits where samples are missing, so that no line is drawn across a gap. */
export function segments(points: Point[], step: number): Point[][] {
  const out: Point[][] = []
  for (const p of points) {
    const last = out[out.length - 1]
    if (last && p[0] - last[last.length - 1][0] <= step * 1.5) last.push(p)
    else out.push([p])
  }
  return out
}

/** The sample closest to a moment, if it is near enough to be meant. */
export function nearest(points: Point[], time: number, step: number): Point | undefined {
  let best: Point | undefined
  for (const p of points) if (!best || Math.abs(p[0] - time) < Math.abs(best[0] - time)) best = p
  return best && Math.abs(best[0] - time) <= step * 1.5 ? best : undefined
}
