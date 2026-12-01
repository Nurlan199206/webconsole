import { useState, type FormEvent, type ReactNode } from 'react'
import { ErrorAlert, Modal } from './common'

/** A modal form: stays open with the error when saving fails. */
export default function FormDialog({ title, confirm = 'Save', danger, disabled, onSubmit, onClose, children }: {
  title: string
  confirm?: string
  danger?: boolean
  disabled?: boolean
  onSubmit: () => Promise<unknown>
  onClose: () => void
  children: ReactNode
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Error>()
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(undefined)
    try {
      await onSubmit()
      onClose()
    } catch (err) {
      setError(err as Error)
      setBusy(false)
    }
  }
  return (
    <Modal title={title} onClose={onClose}>
      <form onSubmit={submit}>
        {children}
        <ErrorAlert error={error} />
        <div className="modal-actions">
          <button type="submit" className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} disabled={busy || disabled}>{confirm}</button>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </Modal>
  )
}
