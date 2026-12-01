import { useState, type InputHTMLAttributes } from 'react'

const eye = 'M2 12s3.600-7 10-7 10 7 10 7-3.600 7-10 7-10-7-10-7zM12 9a3 3 0 100 6 3 3 0 000-6z'

/** A password field with an eye button that shows what was typed. */
export default function PasswordInput(props: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  const [shown, setShown] = useState(false)
  const title = shown ? 'Hide password' : 'Show password'
  return (
    <span className="password">
      <input {...props} type={shown ? 'text' : 'password'} spellCheck={false} autoCapitalize="none" />
      <button type="button" title={title} aria-label={title} aria-pressed={shown} onClick={() => setShown(!shown)}>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d={eye} />
          {shown && <path d="M4 4l16 16" />}
        </svg>
      </button>
    </span>
  )
}
