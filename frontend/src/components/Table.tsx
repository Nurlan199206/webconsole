import { useEffect, useState, type ReactNode } from 'react'

export interface Column<T> {
  title: string
  render: (row: T) => ReactNode
  sort?: (row: T) => string | number
}

const PAGE = 100

export function Table<T>({ columns, rows, rowKey, empty = 'Nothing found' }: {
  columns: Column<T>[]
  rows: T[]
  rowKey: (row: T) => string
  empty?: string
}) {
  const [sort, setSort] = useState<{ col: string; dir: 1 | -1 } | null>(null)
  const [page, setPage] = useState(0)
  const by = columns.find((c) => c.title === sort?.col)?.sort
  const sorted = by
    ? [...rows].sort((a, b) => {
        const x = by(a), y = by(b)
        return sort!.dir * (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y)))
      })
    : rows
  const pages = Math.max(1, Math.ceil(sorted.length / PAGE))
  useEffect(() => { if (page >= pages) setPage(pages - 1) }, [page, pages])

  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.title} aria-sort={sort?.col === c.title ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}>
                {c.sort ? (
                  <button onClick={() => setSort({ col: c.title, dir: sort?.col === c.title && sort.dir === 1 ? -1 : 1 })}>
                    {c.title} {sort?.col === c.title ? (sort.dir === 1 ? '↑' : '↓') : '↕'}
                  </button>
                ) : c.title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.slice(page * PAGE, (page + 1) * PAGE).map((r) => (
            <tr key={rowKey(r)}>{columns.map((c) => <td key={c.title}>{c.render(r)}</td>)}</tr>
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
