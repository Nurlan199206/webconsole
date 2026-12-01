import { describe, expect, it } from 'vitest'
import { envPatch, intOrString, mapPatch, probeFields, probePatch, resourceFields, resourcesPatch } from './patches'

describe('action patches', () => {
  it('int or string', () => {
    expect([intOrString(' 2 '), intOrString('25%'), intOrString('http')]).toEqual([2, '25%', 'http'])
  })
  it('labels: only changes, removals as null', () => {
    expect(mapPatch({ a: '1', b: '2', c: '3' }, [['a', '1'], ['b', 'x'], ['d', '4'], ['', '']]))
      .toEqual({ b: 'x', d: '4', c: null })
    expect(() => mapPatch({}, [['a', '1'], ['a', '2']])).toThrow('Duplicate')
    expect(() => mapPatch({}, [['', '2']])).toThrow('no key')
  })
  it('resources', () => {
    const before = resourceFields({ resources: { requests: { cpu: '10m' } } })
    expect(resourcesPatch(before, before)).toBeNull()
    expect(resourcesPatch(before, { ...before, cpuRequest: '', memoryLimit: '64Mi' }))
      .toEqual({ requests: { cpu: null }, limits: { memory: '64Mi' } })
  })
  it('probes', () => {
    const old = probeFields({ exec: { command: ['cat', '/tmp/ok'] }, periodSeconds: 5 }, '80')
    expect(old).toMatchObject({ enabled: true, type: 'exec', command: 'cat\n/tmp/ok', periodSeconds: '5' })
    expect(probePatch({ ...old, type: 'httpGet', port: '8080' }))
      .toMatchObject({ httpGet: { path: '/', port: 8080 }, exec: null, tcpSocket: null, grpc: null, periodSeconds: 5 })
    expect(probePatch({ ...old, enabled: false })).toBeNull()
    expect(() => probePatch({ ...old, command: '' })).toThrow('command')
  })
  it('environment: order kept, concurrent changes detected', () => {
    const before = [{ name: 'A', value: '1' }]
    const ops = envPatch('containers', 0, 'web', before, [{ name: 'B', value: '' }, ...before, { name: '', value: '' }])
    expect(ops.map((o) => o.op)).toEqual(['test', 'test', 'add'])
    expect(ops[2].value).toEqual([{ name: 'B', value: '' }, { name: 'A', value: '1' }])
    expect(envPatch('initContainers', 1, 'i', undefined, []).map((o) => o.path))
      .toEqual(['/spec/template/spec/initContainers/1/name', '/spec/template/spec/initContainers/1/env'])
    expect(() => envPatch('containers', 0, 'w', undefined, [{ name: 'A' }, { name: 'A' }])).toThrow('Duplicate')
    expect(() => envPatch('containers', 0, 'w', undefined, [{ name: '', value: 'x' }])).toThrow('no name')
  })
})
