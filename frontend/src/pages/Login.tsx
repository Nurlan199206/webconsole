import { useEffect, useState, type FormEvent } from 'react'
import { getProviders, login, loginLdap, type Me, type Providers } from '../api'
import { ErrorAlert, Logo } from '../components/common'
import PasswordInput from '../components/PasswordInput'
import ThemeToggle from '../components/ThemeToggle'
import { useTitle } from '../hooks'

type Method = 'ldap' | 'token'

export default function Login({ notice, onLogin }: { notice: string; onLogin: (me: Me) => void }) {
  const [providers, setProviders] = useState<Providers>()
  const [method, setMethod] = useState<Method>('token')
  const [token, setToken] = useState('')
  const [show, setShow] = useState(false)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Error>()
  useTitle('Log in')

  // As in GitLab, LDAP is preselected once it is configured.
  useEffect(() => {
    getProviders().then((p) => {
      setProviders(p)
      if (p.ldap.enabled) setMethod('ldap')
    }, setError)
  }, [])

  const ldap = providers?.ldap
  const select = (m: Method) => { setMethod(m); setError(undefined) }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(undefined)
    try {
      onLogin(await (method === 'ldap' ? loginLdap(username, password) : login(token)))
    } catch (err) {
      setError(err as Error)
      setPassword('')
      setBusy(false)
    }
  }

  const ready = method === 'token' ? !!token : !!ldap?.enabled && !!username && !!password

  return (
    <div className="login">
      {providers?.loginLabel && <div className="login-label">{providers.loginLabel}</div>}
      <ThemeToggle className="login-theme" />
      <div className="login-box">
        <div className="login-brand"><Logo /> WebConsole</div>
        <div className="login-card">
          <div className="login-tabs" role="tablist" aria-label="Authentication method">
            <button type="button" role="tab" aria-selected={method === 'ldap'} onClick={() => select('ldap')}>{ldap?.label ?? 'LDAP'}</button>
            <button type="button" role="tab" aria-selected={method === 'token'} onClick={() => select('token')}>Token</button>
          </div>
          <form onSubmit={submit}>
            {notice && <div className="alert">{notice}</div>}
            {method === 'token' ? (
              <>
                <label htmlFor="token">API token</label>
                <textarea
                  id="token"
                  className={show ? '' : 'masked'}
                  rows={5}
                  value={token}
                  onChange={(e) => setToken(e.target.value.replace(/\s+/g, ''))}
                  placeholder="eyJhbGciOiJSUzI1NiIs…"
                  spellCheck={false}
                  autoComplete="off"
                  autoFocus
                  required
                />
                <label className="inline"><input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} /> Show token</label>
              </>
            ) : ldap?.enabled ? (
              <>
                <label htmlFor="username">Username</label>
                <input id="username" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" autoCapitalize="none" autoFocus required />
                <label htmlFor="password">Password</label>
                <PasswordInput id="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
              </>
            ) : (
              <div className="alert">
                LDAP sign-in is not configured. Log in with an administrator token and open <b>Administration → LDAP authentication</b>.
              </div>
            )}
            <ErrorAlert error={error} />
            <button className="btn btn-primary btn-login" disabled={busy || !ready}>{busy ? 'Checking…' : 'Log in'}</button>
          </form>
        </div>
      </div>
    </div>
  )
}
