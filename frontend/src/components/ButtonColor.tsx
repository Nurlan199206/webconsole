import { useState } from 'react'
import { presets, saveColor, storedColor, textOn } from '../buttonColor'
import { Modal } from './common'

export default function ButtonColor() {
  const [open, setOpen] = useState(false)
  const [color, setColor] = useState(storedColor)
  const choose = (value: string | null) => { saveColor(value); setColor(value) }
  return (
    <>
      <button type="button" className="btn-icon theme-toggle" title="Button and menu color" aria-label="Button and menu color" onClick={() => setOpen(true)}>
        <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M12 3a9 9 0 100 18c1.5 0 2-1 1.5-2.2-.6-1.4.3-2.8 2-2.8H18a3 3 0 003-3c0-5.500-4-10-9-10zM7.500 11h.01M10.500 7.500h.01M15 7.500h.01" />
        </svg>
      </button>
      {open && (
        <Modal title="Button and menu color" onClose={() => setOpen(false)}>
          <div className="swatches">
            {presets.map((p) => (
              <button key={p.value} type="button" className="swatch" title={p.name} aria-label={p.name}
                aria-pressed={color === p.value} style={{ background: p.value, color: textOn(p.value) }}
                onClick={() => choose(p.value)}>{color === p.value ? '✓' : ''}</button>
            ))}
          </div>
          <label className="inline">
            <input type="color" value={color ?? presets[0].value} onChange={(e) => choose(e.target.value)} />
            Custom color
          </label>
          <p>Preview: <span className="btn btn-primary">Button</span></p>
          <div className="modal-actions">
            <button type="button" className="btn btn-primary" onClick={() => setOpen(false)}>Done</button>
            <button type="button" className="btn" disabled={!color} onClick={() => choose(null)}>Reset to default</button>
          </div>
        </Modal>
      )}
    </>
  )
}
