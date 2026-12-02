import { nearest, niceMax, segments } from './chart'
import { logBuffer, stampReader } from './logBuffer'
import { routeStatus, routeUrl } from './k8s'
import { scalarKind } from './yamlTheme'
import { mergeOrder, moveColumn } from './components/columnPrefs'
import { describe, expect, it } from 'vitest'
import { age, formatCpu, formatMemory, labelSelector, listPath, parseQuantity, podStatus, usageByName } from './k8s'
import { textOn } from './buttonColor'
import { parseYaml, toYaml } from './yaml'

describe('k8s helpers', () => {
  it('quantity', () => {
    expect(parseQuantity('250m')).toBeCloseTo(0.25)
    expect(parseQuantity('2')).toBe(2)
    expect(parseQuantity('1Gi')).toBe(1073741824)
    expect(parseQuantity('1500000n')).toBeCloseTo(0.0015)
    expect(parseQuantity('12e6')).toBe(12e6)
  })
  it('paths', () => {
    const pods = { key: 'pods', group: '', version: 'v1', plural: 'pods', kind: 'Pod', namespaced: true }
    expect(listPath(pods, 'a')).toBe('/api/v1/namespaces/a/pods')
    expect(listPath(pods, '')).toBe('/api/v1/pods')
  })
  it('selector', () => {
    expect(labelSelector({ matchLabels: { app: 'x' }, matchExpressions: [{ key: 't', operator: 'In', values: ['a', 'b'] }] }))
      .toBe('app=x,t in (a,b)')
  })
  it('pod status', () => {
    const meta = { name: 'p' }
    expect(podStatus({ metadata: meta, status: { phase: 'Running', containerStatuses: [{ ready: true, state: {} }] } })).toBe('Running')
    expect(podStatus({ metadata: meta, status: { phase: 'Pending', containerStatuses: [{ state: { waiting: { reason: 'ImagePullBackOff' } } }] } }))
      .toBe('ImagePullBackOff')
  })
  it('age', () => {
    expect(age('2026-01-01T00:00:00Z', Date.parse('2026-01-03T00:00:00Z'))).toBe('2d')
  })
})

describe('metrics', () => {
  it('sums pod containers and reads node usage', () => {
    const pods = usageByName([{ metadata: { namespace: 'a', name: 'p' }, containers: [
      { name: 'x', usage: { cpu: '1500000n', memory: '10Mi' } }, { name: 'y', usage: { cpu: '2m', memory: '1024Ki' } }] }])
    expect(pods.get('a/p')!.cpu).toBeCloseTo(0.0035)
    expect(pods.get('a/p')!.memory).toBe(11 * 2 ** 20)
    expect(pods.get('a/p')!.containers.y.cpu).toBeCloseTo(0.002)
    expect(usageByName([{ metadata: { name: 'n' }, usage: { cpu: '2', memory: '1Gi' } }]).get('/n')!.cpu).toBe(2)
  })
  it('formats', () => {
    expect([formatCpu(0), formatCpu(0.0004), formatCpu(0.25), formatCpu(1.5)]).toEqual(['0m', '<1m', '250m', '1.50 cores'])
    expect([formatMemory(34.5 * 2 ** 20), formatMemory(2 ** 31)]).toEqual(['34.5 MiB', '2.00 GiB'])
  })
})

describe('yaml', () => {
  it('multiple documents, List and octal numbers', () => {
    const docs = parseYaml('---\nkind: A\nmetadata: {name: a}\nmode: 0755\n---\nkind: List\nitems:\n- {kind: B, metadata: {name: b}}\n---\n')
    expect(docs.map((d) => d.kind)).toEqual(['A', 'B'])
    expect(docs[0].mode).toBe(493)
  })
  it('keeps strings intact on round-trip and hides managedFields', () => {
    const data = { a: '0755', b: 'yes', c: '2026-01-01', d: 'true', e: '123', f: 'null', g: '1_000', h: '0x1F' }
    const text = toYaml({ metadata: { name: 'x', managedFields: [{}] }, data })
    expect(text).not.toContain('managedFields')
    expect(parseYaml(text)[0].data).toEqual(data)
  })
})

describe('button color', () => {
  it('picks readable text', () => {
    expect([textOn('#f4b400'), textOn('#ffffff'), textOn('#1f6fd0'), textOn('#000000')])
      .toEqual(['#000000', '#000000', '#ffffff', '#ffffff'])
  })
})

describe('column order', () => {
  const titles = ['Name', 'Status', 'Age']
  it('moves a column to the place of the target', () => {
    expect(moveColumn(titles, 'Name', 'Age')).toEqual(['Status', 'Age', 'Name'])
    expect(moveColumn(titles, 'Age', 'Name')).toEqual(['Age', 'Name', 'Status'])
    expect(moveColumn(titles, 'Age', '')).toEqual(titles)
  })
  it('keeps the stored order and places unknown columns after their neighbor', () => {
    expect(mergeOrder([], titles)).toEqual(titles)
    expect(mergeOrder(['Age', 'Name', 'Status'], ['Name', 'Project', 'Status', 'Age'])).toEqual(['Age', 'Name', 'Project', 'Status'])
  })
})

describe('YAML value colors', () => {
  it('tells numbers and keywords from strings', () => {
    expect(['3', '-1.5', '1e6', '0x1F'].map(scalarKind)).toEqual(['number', 'number', 'number', 'number'])
    expect(['true', 'False', 'null', '~'].map(scalarKind)).toEqual(['keyword', 'keyword', 'keyword', 'keyword'])
    expect(['nginx', '100m', '10.42.0.1', 'v1', 'trueish'].map(scalarKind)).toEqual(['string', 'string', 'string', 'string', 'string'])
  })
})

describe('routes', () => {
  const route = (spec: object, status?: object) => ({ metadata: { name: 'r' }, spec, status })
  it('builds the address', () => {
    expect(routeUrl(route({ host: 'a.example.com' }))).toBe('http://a.example.com')
    expect(routeUrl(route({ host: 'a.example.com', path: '/api', tls: { termination: 'edge' } }))).toBe('https://a.example.com/api')
    expect(routeUrl(route({}))).toBeUndefined()
  })
  it('reads the admission by the router', () => {
    const admitted = (value: string) => ({ ingress: [{ conditions: [{ type: 'Admitted', status: value }] }] })
    expect(routeStatus(route({}, admitted('True')))).toBe('Admitted')
    expect(routeStatus(route({}, admitted('False')))).toBe('Rejected')
    expect(routeStatus(route({}))).toBe('Pending')
  })
})

describe('log buffer', () => {
  it('joins chunks into lines and keeps an unfinished one', () => {
    const b = logBuffer()
    b.add('one\ntw')
    expect(b.view()).toEqual({ first: 0, lines: ['one', 'tw'] })
    b.add('o\n\n')
    expect(b.view()).toEqual({ first: 0, lines: ['one', 'two', ''] })
  })
  it('drops the oldest lines and remembers how many', () => {
    const b = logBuffer(3)
    b.add('1\n2\n3\n4\n5\n')
    expect(b.view()).toEqual({ first: 2, lines: ['3', '4', '5'] })
    const c = logBuffer(100, 8)
    c.add('aaa\nbbb\nccc\n')
    expect(c.view()).toEqual({ first: 1, lines: ['bbb', 'ccc'] })
  })
})

describe('graph scaling', () => {
  it('rounds the axis up', () => {
    expect([0, 0.013, 3.2, 70].map((v) => niceMax(v))).toEqual([1, 0.02, 5, 100])
    expect(niceMax(700 * 1024 ** 2, true)).toBe(1024 ** 3)
    expect(niceMax(3 * 1024 ** 3, true)).toBe(4 * 1024 ** 3)
  })
  it('does not connect or pick samples across a gap', () => {
    expect(segments([[0, 1], [30, 2], [300, 3]], 30)).toEqual([[[0, 1], [30, 2]], [[300, 3]]])
    expect(nearest([[0, 1], [30, 2]], 20, 30)).toEqual([30, 2])
    expect(nearest([[0, 1]], 500, 30)).toBeUndefined()
  })
})

describe('stampReader', () => {
  it('strips stamps, joins split lines and skips lines already seen after a reconnect', () => {
    const r = stampReader()
    expect(r.feed('2026-12-02T10:00:00.5Z one\n2026-12-02T10:00:01.123456789Z tw')).toBe('one\n')
    expect(r.feed('o\n')).toBe('two\n')
    expect(r.since).toBe('2026-12-02T10:00:01.123456789Z')
    r.reset()
    expect(r.feed('2026-12-02T10:00:01.123456789Z two\n2026-12-02T10:00:01.2Z three\n')).toBe('three\n')
  })
  it('never drops a line while the log runs: bursts share a stamp, stamps may go back', () => {
    const r = stampReader()
    expect(r.feed('2026-12-02T10:00:00.1Z a\n2026-12-02T10:00:00.1Z b\n2026-12-02T10:00:00.09Z c\n2026-12-02T10:00:00.100000001Z d\n')).toBe('a\nb\nc\nd\n')
  })
  it('after a reconnect skips only the lines of the same stamp that were shown', () => {
    const r = stampReader()
    expect(r.feed('2026-12-02T10:00:00Z a\n2026-12-02T10:00:01Z b\n2026-12-02T10:00:01Z c\n')).toBe('a\nb\nc\n')
    r.reset()
    // b and c were shown, d (same stamp) was not
    expect(r.feed('2026-12-02T10:00:01Z b\n2026-12-02T10:00:01Z c\n2026-12-02T10:00:01Z d\n2026-12-02T10:00:02Z e\n')).toBe('d\ne\n')
    expect(r.feed('2026-12-02T10:00:02Z f\n')).toBe('f\n')
  })
  it('understands the time zone offset of the node', () => {
    const r = stampReader()
    expect(r.feed('2026-12-02T17:42:58.062656860+05:00 a\n2026-12-02T12:42:58.062656860Z b\n2026-12-02T17:42:59+05:00 c\n')).toBe('a\nb\nc\n')
    expect(r.since).toBe('2026-12-02T17:42:59+05:00')
  })
  it('finds out whether a log has lines newer than the last one shown', () => {
    const r = stampReader()
    r.feed('2026-12-02T10:00:01Z a\n')
    expect(r.hasNewer('2026-12-02T10:00:01Z a\n')).toBe(false)
    expect(r.hasNewer('2026-12-02T10:00:01Z a\n2026-12-02T10:00:02Z b\n')).toBe(true)
    expect(r.hasNewer('')).toBe(false)
  })
  it('drops the empty lines that keep the connection alive', () => {
    const r = stampReader()
    expect(r.feed('\n2026-12-02T10:00:00Z a\n\n\n2026-12-02T10:00:01Z \n')).toBe('a\n\n')
  })
  it('hides the kubelet failure but keeps other unstamped text', () => {
    const r = stampReader()
    expect(r.feed('failed to watch file "/var/log/pods/x/0.log": no such file or directory\nplain\n')).toBe('plain\n')
  })
})
