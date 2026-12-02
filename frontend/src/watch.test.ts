import { describe, expect, it } from 'vitest'
import { findHits } from './components/Logs'
import type { K8sObject } from './k8s'
import { applyWatchEvent, lineSplitter, sortedItems } from './watch'

const pod = (name: string, rv: string, uid = name): K8sObject => ({ metadata: { name, namespace: 'demo', uid, resourceVersion: rv } })

describe('watch', () => {
  it('cuts lines that arrive in pieces', () => {
    const split = lineSplitter()
    expect(split('{"a":1}\n{"b"')).toEqual(['{"a":1}'])
    expect(split(':2}\n\n{"c":3}\n')).toEqual(['{"b":2}', '{"c":3}'])
  })

  it('applies added, modified and deleted objects', () => {
    const items = new Map<string, K8sObject>()
    expect(applyWatchEvent(items, { type: 'ADDED', object: pod('b', '5') })).toEqual({ version: '5', changed: true })
    applyWatchEvent(items, { type: 'ADDED', object: pod('a', '6') })
    applyWatchEvent(items, { type: 'MODIFIED', object: { ...pod('b', '7'), status: { phase: 'Running' } } })
    expect(sortedItems(items).map((o) => o.metadata.name)).toEqual(['a', 'b'])
    expect(items.get('b')!.status?.phase).toBe('Running')
    applyWatchEvent(items, { type: 'DELETED', object: pod('a', '8') })
    expect([...items.keys()]).toEqual(['b'])
  })

  it('a bookmark moves the version only, an error asks for a new list', () => {
    const items = new Map<string, K8sObject>()
    expect(applyWatchEvent(items, { type: 'BOOKMARK', object: { metadata: { resourceVersion: '9' } } })).toEqual({ version: '9', changed: false })
    expect(items.size).toBe(0)
    expect(applyWatchEvent(items, { type: 'ERROR', object: { kind: 'Status', code: 410 } }).expired).toBe(true)
  })
})

describe('log search', () => {
  const lines = ['GET /a 200', 'get /b 500', 'nothing', 'GET GET']
  it('finds every occurrence, by default ignoring case', () => {
    expect(findHits(lines, 10, 'get', false).map((h) => [h.line, h.start])).toEqual([[10, 0], [11, 0], [13, 0], [13, 4]])
  })
  it('can match case', () => {
    expect(findHits(lines, 0, 'GET', true).map((h) => h.line)).toEqual([0, 3, 3])
  })
  it('finds nothing for an empty query', () => {
    expect(findHits(lines, 0, '', false)).toEqual([])
  })
})
