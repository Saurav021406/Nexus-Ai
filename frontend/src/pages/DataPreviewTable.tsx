import { useState } from 'react'

export default function DataPreviewTable({ columns, rows, label }: {
  columns: string[]
  rows: string[][]
  label: string
}) {
  const [hidden, setHidden] = useState<Set<number>>(new Set())
  const visible = columns.map((name, index) => ({ name, index })).filter(({ index }) => !hidden.has(index))
  if (!columns.length) return <p className="nexus-muted">There are no columns to preview.</p>
  return <div className="nexus-preview">
    {columns.length > 4 && <details className="nexus-preview-columns">
      <summary>Columns ({visible.length} of {columns.length})</summary>
      <div>
        {columns.map((name, index) => <label key={index}>
          <input type="checkbox" checked={!hidden.has(index)} disabled={visible.length === 1 && !hidden.has(index)}
            onChange={(event) => setHidden((current) => {
              const next = new Set(current)
              if (event.target.checked) next.delete(index)
              else next.add(index)
              return next
            })} /> {name}
        </label>)}
      </div>
    </details>}
    {!rows.length && <p className="nexus-muted">This selection contains no data rows.</p>}
    <div className="nexus-preview-scroll" tabIndex={0} role="region" aria-label={label}>
      <table>
        <thead><tr>{visible.map(({ name, index }) => <th scope="col" key={index}>{name}</th>)}</tr></thead>
        <tbody>{rows.map((row, index) => <tr key={index}>
          {visible.map(({ index: column }) => <td key={column} title={row[column]}>{row[column]}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
  </div>
}
