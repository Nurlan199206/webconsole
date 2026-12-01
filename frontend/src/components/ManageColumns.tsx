import { useState, type FormEvent } from 'react'
import { isVisible, type ColumnPrefs } from './columnPrefs'
import { Modal } from './common'

export interface ColumnChoice {
  title: string
  byDefault: boolean
  /** identifies the row, cannot be hidden */
  fixed: boolean
}

export default function ManageColumns({ choices, prefs, onSave, onClose }: {
  choices: ColumnChoice[]
  prefs: ColumnPrefs
  onSave: (prefs: ColumnPrefs) => void
  onClose: () => void
}) {
  const [draft, setDraft] = useState(prefs)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    // Store only what differs from the defaults. Entries of columns that are
    // not on screen now (e.g. Project inside one project) are kept.
    const next = { ...draft }
    for (const c of choices) if (next[c.title] === c.byDefault) delete next[c.title]
    onSave(next)
    onClose()
  }
  const group = (title: string, items: ColumnChoice[]) => items.length > 0 && (
    <fieldset>
      <legend>{title}</legend>
      {items.map((c) => (
        <label key={c.title} className="inline">
          <input
            type="checkbox"
            checked={c.fixed || isVisible(draft, c.title, c.byDefault)}
            disabled={c.fixed}
            onChange={(e) => setDraft({ ...draft, [c.title]: e.target.checked })}
          />
          {c.title}
        </label>
      ))}
    </fieldset>
  )
  return (
    <Modal title="Manage columns" onClose={onClose}>
      <form onSubmit={submit}>
        <p className="muted">Selected columns will appear in the table.</p>
        <div className="column-groups">
          {group('Default columns', choices.filter((c) => c.byDefault))}
          {group('Additional columns', choices.filter((c) => !c.byDefault))}
        </div>
        <button type="button" className="btn-link" onClick={() => setDraft({})}>Restore default columns</button>
        <div className="modal-actions">
          <button type="submit" className="btn btn-primary">Save</button>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </Modal>
  )
}
