import { lazy, Suspense, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { create, k8s } from '../api'
import { ErrorAlert, Loading, ResourceLink } from '../components/common'
import { useProject, useTitle } from '../hooks'
import { apiBase, listPath, type K8sObject } from '../k8s'
import { byKey } from '../resourceDefs'
import { parseYaml } from '../yaml'

const YamlEditor = lazy(() => import('../components/YamlEditor'))

function template(key: string | null, ns: string): string {
  const def = byKey(key ?? '')
  if (key === 'deployments') {
    return `apiVersion: apps/v1
kind: Deployment
metadata:
  name: example
  namespace: ${ns}
spec:
  replicas: 2
  selector:
    matchLabels:
      app: example
  template:
    metadata:
      labels:
        app: example
    spec:
      containers:
        - name: web
          image: nginxinc/nginx-unprivileged:stable
          ports:
            - containerPort: 8080
`
  }
  if (!def) return ''
  const version = def.group ? `${def.group}/${def.version}` : def.version
  return `apiVersion: ${version}\nkind: ${def.kind}\nmetadata:\n  name: example\n${def.namespaced ? `  namespace: ${ns}\n` : ''}`
}

interface Result {
  doc: K8sObject
  namespace?: string
  error?: Error
}

async function createObject(doc: K8sObject, defaultNs: string): Promise<K8sObject> {
  if (!doc.apiVersion || !doc.kind) throw new Error('apiVersion and kind are required')
  const [group, version] = doc.apiVersion.includes('/') ? doc.apiVersion.split('/') : ['', doc.apiVersion]
  const discovery = await k8s<{ resources: { name: string; kind: string; namespaced: boolean }[] }>(apiBase({ group, version }))
  const res = discovery.resources.find((r) => r.kind === doc.kind && !r.name.includes('/'))
  if (!res) throw new Error(`The cluster has no resource ${doc.apiVersion} ${doc.kind}`)
  const def = { key: res.name, group, version, plural: res.name, kind: res.kind, namespaced: res.namespaced }
  return create(listPath(def, res.namespaced ? doc.metadata?.namespace || defaultNs : undefined), doc)
}

export default function Import() {
  const { ns } = useProject()
  const [params] = useSearchParams()
  const [initial] = useState(() => template(params.get('kind'), ns || 'default'))
  const [text, setText] = useState(initial)
  const [results, setResults] = useState<Result[]>([])
  const [error, setError] = useState<Error>()
  const [busy, setBusy] = useState(false)
  useTitle('Import YAML')

  const submit = async () => {
    setBusy(true)
    setError(undefined)
    setResults([])
    try {
      const done: Result[] = []
      // Sequentially: later documents may depend on earlier ones.
      for (const doc of parseYaml(text)) {
        try {
          const created = await createObject(doc, ns || 'default')
          done.push({ doc: created, namespace: created.metadata.namespace })
        } catch (e) {
          done.push({ doc, error: e as Error })
        }
        setResults([...done])
      }
      if (!done.length) throw new Error('There are no objects to create')
    } catch (e) {
      setError(e as Error)
    }
    setBusy(false)
  }

  return (
    <>
      <div className="page-head"><h1>Import YAML</h1></div>
      <p className="muted">Separate multiple documents with <code>---</code>. Objects without a namespace are created in project <b>{ns || 'default'}</b>.</p>
      <div className="card">
        <Suspense fallback={<Loading />}><YamlEditor initial={initial} onChange={setText} /></Suspense>
        <ErrorAlert error={error} />
        {results.map((r, i) => r.error ? (
          <ErrorAlert key={i} error={`${r.doc.kind ?? '?'} ${r.doc.metadata?.name ?? ''}: ${r.error.message}`} />
        ) : (
          <div key={i} className="alert alert-ok">Created <ResourceLink kind={r.doc.kind!} name={r.doc.metadata.name} namespace={r.namespace} /></div>
        ))}
        <div className="toolbar">
          <button className="btn btn-primary" onClick={submit} disabled={busy || !text.trim()}>Create</button>
        </div>
      </div>
    </>
  )
}
