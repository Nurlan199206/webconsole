import { useEffect, useRef, useState } from 'react'
import { Terminal as XTerm } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import type { K8sObject } from '../k8s'
import { containerNames } from './containers'
import { useExpand } from './useExpand'

// Exec protocol: the first byte of a message is the channel number.
const STDIN = 0, STDOUT = 1, STDERR = 2, ERROR = 3, RESIZE = 4

export default function Terminal({ pod }: { pod: K8sObject }) {
  const names = containerNames(pod)
  const [container, setContainer] = useState(names[0])
  const [attempt, setAttempt] = useState(0)
  const [closed, setClosed] = useState(false)
  const host = useRef<HTMLDivElement>(null)
  const expand = useExpand(false)
  const { name, namespace } = pod.metadata

  useEffect(() => {
    setClosed(false)
    const term = new XTerm({ cursorBlink: true, fontSize: 14, convertEol: false, ignoreBracketedPasteMode: true })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(host.current!)
    fit.fit()

    const query = new URLSearchParams({ container, stdin: 'true', stdout: 'true', stderr: 'true', tty: 'true' })
    for (const part of ['/bin/sh', '-c', 'TERM=xterm-256color; export TERM; [ -x /bin/bash ] && exec /bin/bash || exec /bin/sh']) {
      query.append('command', part)
    }
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws'
    const ws = new WebSocket(`${scheme}://${location.host}/api/k8s/api/v1/namespaces/${namespace}/pods/${name}/exec?${query}`, ['v4.channel.k8s.io'])
    ws.binaryType = 'arraybuffer'

    const encoder = new TextEncoder()
    const send = (channel: number, data: string) => {
      if (ws.readyState !== WebSocket.OPEN) return
      const body = encoder.encode(data)
      const msg = new Uint8Array(body.length + 1)
      msg[0] = channel
      msg.set(body, 1)
      ws.send(msg)
    }
    const resize = () => send(RESIZE, JSON.stringify({ Width: term.cols, Height: term.rows }))

    ws.onopen = () => { resize(); term.focus() }
    ws.onmessage = (e) => {
      const bytes = new Uint8Array(e.data as ArrayBuffer)
      const channel = bytes[0]
      const body = bytes.subarray(1)
      if (channel === STDOUT || channel === STDERR) term.write(body)
      if (channel === ERROR && body.length) {
        const status = JSON.parse(new TextDecoder().decode(body))
        if (status.status !== 'Success') term.write(`\r\n\x1b[31m${status.message}\x1b[0m\r\n`)
      }
    }
    ws.onclose = (e) => {
      term.write(`\r\n\x1b[90m[connection closed${e.code === 1006 ? ': check that the pod is running and you may use pods/exec' : ''}]\x1b[0m\r\n`)
      setClosed(true)
    }
    // Pasted text arrives in bracketed-paste markers; a shell that did not ask for them prints them.
    term.onData((d) => send(STDIN, d.replace(/\x1b\[20[01]~/g, '')))
    term.onResize(resize)
    const observer = new ResizeObserver(() => fit.fit())
    observer.observe(host.current!)

    return () => {
      ws.onclose = null
      observer.disconnect()
      ws.close()
      term.dispose()
    }
  }, [name, namespace, container, attempt])

  return (
    <div className={expand.className}>
      <div className="toolbar">
        <select value={container} onChange={(e) => setContainer(e.target.value)} aria-label="Container">
          {names.map((n) => <option key={n}>{n}</option>)}
        </select>
        {closed && <button className="btn" onClick={() => setAttempt(attempt + 1)}>Reconnect</button>}
        <div className="toolbar-right">{expand.button}</div>
      </div>
      <div className="terminal"><div ref={host} /></div>
    </div>
  )
}
