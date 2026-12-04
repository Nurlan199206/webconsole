import { useEffect, useState, type DragEvent, type PointerEvent, type ReactNode } from 'react'

export interface Column<T> {
  title: string
  render: (row: T) => ReactNode
  sort?: (row: T) => string | number
}

const PAGE = 100
const MIN_WIDTH = 50
const DEFAULT_WIDTH = 150 // a column shown after the others were resized
const MENU_WIDTH = 56

const SELECT_WIDTH = 40

export function Table<T>({ columns, rows, rowKey, empty = 'Nothing found', onMove, widths, onResize, selection }: {
  columns: Column<T>[]
  rows: T[]
  rowKey: (row: T) => string
  empty?: string
  /** when given, titled columns can be dragged left and right */
  onMove?: (from: string, to: string) => void
  widths?: Record<string, number>
  /** when given, titled columns can be made narrower and wider */
  onResize?: (widths: Record<string, number>) => void
  /** when given, every row gets a checkbox; the keys of the selected rows */
  selection?: { selected: Set<string>; onChange: (next: Set<string>) => void }
}) {
  const [sort, setSort] = useState<{ col: string; dir: 1 | -1 } | null>(null)
  const [page, setPage] = useState(0)
  const [drag, setDrag] = useState<{ from: string; over?: string } | null>(null)
  // While the pointer is down on a handle; saved only when released.
  const [resize, setResize] = useState<{ col: string; x: number; start: Record<string, number>; now: Record<string, number> } | null>(null)
  const sizes = resize?.now ?? widths ?? {}
  const fixed = Object.keys(sizes).length > 0
  const widthOf = (title: string) => (title ? sizes[title] ?? DEFAULT_WIDTH : undefined)
  const total = columns.reduce((sum, c) => sum + (widthOf(c.title) ?? MENU_WIDTH), selection ? SELECT_WIDTH : 0)
  const startResize = (e: PointerEvent<HTMLSpanElement>, col: string) => {
    if (e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    // Freeze what is on screen, so that only the dragged column changes.
    const start = { ...widths }
    e.currentTarget.closest('tr')!.querySelectorAll('th').forEach((th, i) => {
      const col = columns[i - (selection ? 1 : 0)]
      if (col?.title) start[col.title] = Math.round(th.getBoundingClientRect().width)
    })
    setResize({ col, x: e.clientX, start, now: start })
  }
  const moveResize = (e: PointerEvent) => {
    if (!resize) return
    const width = Math.max(MIN_WIDTH, resize.start[resize.col] + Math.round(e.clientX - resize.x))
    setResize({ ...resize, now: { ...resize.start, [resize.col]: width } })
  }
  const endResize = () => {
    if (resize && resize.now !== resize.start) onResize?.(resize.now)
    setResize(null)
  }
  // Where the dragged column will land: left or right of the one under it.
  const dropClass = (title: string) => {
    if (!drag || drag.over !== title || drag.from === title) return undefined
    const index = (t: string) => columns.findIndex((c) => c.title === t)
    return index(drag.from) < index(title) ? 'drop-after' : 'drop-before'
  }
  const by = columns.find((c) => c.title === sort?.col)?.sort
  const sorted = by
    ? [...rows].sort((a, b) => {
        const x = by(a), y = by(b)
        return sort!.dir * (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y)))
      })
    : rows
  const pages = Math.max(1, Math.ceil(sorted.length / PAGE))
  useEffect(() => { if (page >= pages) setPage(pages - 1) }, [page, pages])
  const keys = rows.map(rowKey)
  const chosen = selection ? keys.filter((k) => selection.selected.has(k)).length : 0
  const toggle = (key: string) => {
    const next = new Set(selection!.selected)
    if (!next.delete(key)) next.add(key)
    selection!.onChange(next)
  }
  const toggleAll = () => selection!.onChange(chosen === keys.length ? new Set() : new Set(keys))

  return (
    <div className="table-wrap">
      {/* the untitled menu column has no width and takes the space that is left */}
      <table className={`table ${fixed ? 'table-fixed' : ''}`}
        style={fixed ? { width: total, minWidth: columns.some((c) => !c.title) ? '100%' : undefined } : undefined}>
        {fixed && <colgroup>{selection && <col style={{ width: SELECT_WIDTH }} />}{columns.map((c) => <col key={c.title} style={{ width: widthOf(c.title) }} />)}</colgroup>}
        <thead>
          <tr>
            {selection && (
              <th className="select-cell">
                <input type="checkbox" aria-label="Select all" disabled={!keys.length}
                  checked={!!keys.length && chosen === keys.length}
                  ref={(el) => { if (el) el.indeterminate = chosen > 0 && chosen < keys.length }}
                  onChange={toggleAll} />
              </th>
            )}
            {columns.map((c) => (
              <th key={c.title} className={c.title ? undefined : 'menu-cell'} aria-sort={sort?.col === c.title ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}
                {...(onMove && c.title ? {
                  draggable: !resize,
                  className: dropClass(c.title),
                  title: 'Drag to move the column',
                  onDragStart: (e: DragEvent) => {
                    e.dataTransfer.effectAllowed = 'move'
                    e.dataTransfer.setData('text/plain', c.title) // Firefox needs data to start a drag
                    setDrag({ from: c.title })
                  },
                  onDragOver: (e: DragEvent) => {
                    if (!drag) return
                    e.preventDefault()
                    if (drag.over !== c.title) setDrag({ ...drag, over: c.title })
                  },
                  onDrop: (e: DragEvent) => {
                    e.preventDefault()
                    if (drag) onMove(drag.from, c.title)
                    setDrag(null)
                  },
                  onDragEnd: () => setDrag(null),
                } : {})}>
                {c.sort ? (
                  <button onClick={() => setSort({ col: c.title, dir: sort?.col === c.title && sort.dir === 1 ? -1 : 1 })}>
                    {c.title} {sort?.col === c.title ? (sort.dir === 1 ? '↑' : '↓') : '↕'}
                  </button>
                ) : c.title}
                {onResize && c.title && (
                  <span
                    className={`col-resize ${resize?.col === c.title ? 'active' : ''}`}
                    title="Drag to resize the column"
                    aria-hidden
                    onMouseDown={(e) => e.preventDefault()} // do not start moving the column
                    onPointerDown={(e) => startResize(e, c.title)}
                    onPointerMove={moveResize}
                    onPointerUp={endResize}
                    onPointerCancel={() => setResize(null)}
                  />
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.slice(page * PAGE, (page + 1) * PAGE).map((r) => (
            <tr key={rowKey(r)} className={selection?.selected.has(rowKey(r)) ? 'selected' : undefined}>
              {selection && <td className="select-cell"><input type="checkbox" aria-label="Select row" checked={selection.selected.has(rowKey(r))} onChange={() => toggle(rowKey(r))} /></td>}
              {columns.map((c) => <td key={c.title} className={c.title ? undefined : 'menu-cell'}>{c.render(r)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
      {!rows.length && <div className="empty">{empty}</div>}
      {pages > 1 && (
        <div className="pager">
          <button className="btn" disabled={page === 0} onClick={() => setPage(page - 1)}>‹ Previous</button>
          <span>Page {page + 1} of {pages} · {rows.length} total</span>
          <button className="btn" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>Next ›</button>
        </div>
      )}
    </div>
  )
}
