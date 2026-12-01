import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { getLdapSettings, saveLdapSettings, testLdapSettings, type LdapConfig, type LdapSettings as Settings } from '../api'
import { ErrorAlert, Loading } from '../components/common'
import PasswordInput from '../components/PasswordInput'
import { useMe, useTitle } from '../hooks'

type TextKey = { [K in keyof LdapConfig]: LdapConfig[K] extends string ? K : never }[keyof LdapConfig]
type FlagKey = { [K in keyof LdapConfig]: LdapConfig[K] extends boolean ? K : never }[keyof LdapConfig]

/** Values typical for the two common directory kinds. */
const presets = {
  OpenLDAP: { usernameAttribute: 'uid', userFilter: '', groupFilter: '(|(member={dn})(uniqueMember={dn})(memberUid={username}))' },
  'Active Directory': {
    usernameAttribute: 'sAMAccountName',
    // disabled accounts are excluded
    userFilter: '(&(objectClass=user)(!(userAccountControl:1.2.840.113556.1.4.803:=2)))',
    // includes nested groups
    groupFilter: '(member:1.2.840.113556.1.4.1941:={dn})',
  },
}

export default function LdapSettings() {
  const { me } = useMe()
  const [settings, setSettings] = useState<Settings>()
  const [form, setForm] = useState<LdapConfig>()
  const [testUser, setTestUser] = useState('')
  const [testPassword, setTestPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Error>()
  const [result, setResult] = useState<ReactNode>()
  useTitle('LDAP authentication')

  const load = (s: Settings) => {
    const { hasBindPassword: _, impersonationAvailable: __, ...config } = s
    setSettings(s)
    setForm({ ...config, bindPassword: '' })
  }
  useEffect(() => { getLdapSettings().then(load, setError) }, [])

  if (!me.isAdmin) return <ErrorAlert error="Only cluster administrators can manage LDAP settings." />
  if (!form || !settings) return error ? <ErrorAlert error={error} /> : <Loading />

  const set = <K extends keyof LdapConfig>(key: K, value: LdapConfig[K]) => { setForm({ ...form, [key]: value }); setResult(undefined) }
  const run = async (action: () => Promise<ReactNode>) => {
    setBusy(true)
    setError(undefined)
    setResult(undefined)
    try { setResult(await action()) } catch (e) { setError(e as Error) }
    setBusy(false)
  }
  const save = (e: FormEvent) => {
    e.preventDefault()
    run(async () => { load(await saveLdapSettings(form)); return 'Settings saved' })
  }
  const test = () => run(async () => {
    const r = await testLdapSettings({ config: form, testUsername: testUser, testPassword })
    return (
      <>
        {r.message}
        {r.user && <div>Kubernetes user: <b>{r.user.username}</b><br />Groups: <b>{r.user.groups?.join(', ') || 'none'}</b></div>}
      </>
    )
  })

  const field = (key: TextKey, label: string, hint?: ReactNode, { secret, ...props }: { secret?: boolean; placeholder?: string } = {}) => {
    const Control = secret ? PasswordInput : 'input'
    return (
    <label className="field">
      <span>{label}</span>
      <Control value={form[key]} onChange={(e) => set(key, e.target.value)} spellCheck={false} autoComplete={secret ? 'new-password' : 'off'} {...props} />
      {hint && <small className="muted">{hint}</small>}
    </label>
    )
  }
  const flag = (key: FlagKey, label: string) => (
    <label className="inline"><input type="checkbox" checked={form[key]} onChange={(e) => set(key, e.target.checked)} /> {label}</label>
  )

  return (
    <>
      <div className="page-head"><h1>LDAP authentication</h1></div>
      {!settings.impersonationAvailable && (
        <div className="alert alert-error">
          LDAP sign-in cannot work yet: the console has no service account token for impersonation
          (<code>-impersonator-token-file</code>). See the README.
        </div>
      )}
      <form className="settings" onSubmit={save}>
        <div className="card">
          <h2>Server</h2>
          {flag('enabled', 'Enable LDAP sign-in')}
          {field('label', 'Tab title on the login page')}
          {field('url', 'Server URL', undefined, { placeholder: 'ldaps://ldap.example.com:636' })}
          {flag('startTLS', 'Use StartTLS (for ldap://)')}
          {flag('insecureSkipVerify', 'Skip TLS certificate verification (insecure)')}
          <label className="field">
            <span>CA certificate (PEM, optional)</span>
            <textarea rows={4} value={form.caCert} onChange={(e) => set('caCert', e.target.value)} spellCheck={false} />
          </label>
          {form.url.startsWith('ldap://') && !form.startTLS && (
            <div className="alert alert-error">Passwords will be sent to the LDAP server unencrypted. Use ldaps:// or StartTLS.</div>
          )}
          {field('bindDN', 'Bind DN', 'Service account used to search. Leave empty for anonymous search.', { placeholder: 'cn=reader,dc=example,dc=com' })}
          {field('bindPassword', 'Bind password',
            settings.hasBindPassword ? 'A password is stored. Leave empty to keep it.' : undefined,
            { secret: true, placeholder: settings.hasBindPassword ? '••••••••' : '' })}
        </div>

        <div className="card">
          <h2>Users and groups</h2>
          <div className="toolbar">
            <span>Fill in defaults for:</span>
            {Object.entries(presets).map(([name, values]) => (
              <button key={name} type="button" className="btn" onClick={() => setForm({ ...form, ...values })}>{name}</button>
            ))}
          </div>
          {field('userBaseDN', 'User base DN', undefined, { placeholder: 'ou=users,dc=example,dc=com' })}
          {field('usernameAttribute', 'Username attribute')}
          {field('userFilter', 'Additional user filter (optional)')}
          {field('groupBaseDN', 'Group base DN', 'Leave empty to ignore groups.', { placeholder: 'ou=groups,dc=example,dc=com' })}
          {field('groupFilter', 'Group filter', <>{'{dn}'} and {'{username}'} are replaced with the user's values.</>)}
          {field('groupNameAttribute', 'Group name attribute')}
          {field('requiredGroup', 'Required group (optional)', 'Only members of this group may sign in.')}
        </div>

        <div className="card">
          <h2>Test</h2>
          <p className="muted">Checks the values in the form without saving them. Without a username only the connection and bind are tested.</p>
          <div className="toolbar">
            <input value={testUser} onChange={(e) => setTestUser(e.target.value)} placeholder="Username (optional)" aria-label="Test username" autoComplete="off" />
            <PasswordInput value={testPassword} onChange={(e) => setTestPassword(e.target.value)} placeholder="Password (optional)" aria-label="Test password" autoComplete="new-password" />
            <button type="button" className="btn" disabled={busy} onClick={test}>Test connection</button>
          </div>
        </div>

        <ErrorAlert error={error} />
        {result && <div className="alert alert-ok" role="status">{result}</div>}
        <button className="btn btn-primary" disabled={busy}>Save settings</button>
      </form>

      <div className="card">
        <h2>Permissions</h2>
        <p>LDAP users get no rights by default. Grant them with RBAC; names carry the <code>ldap:</code> prefix:</p>
        <pre className="code">{`kubectl create clusterrolebinding ldap-admins --clusterrole=cluster-admin --group=ldap:<group>
kubectl -n <namespace> create rolebinding ldap-devs --clusterrole=edit --group=ldap:<group>`}</pre>
        <p className="muted">Saving signs out other LDAP sessions. Group membership is read at sign-in.</p>
      </div>
    </>
  )
}
