import { useEffect, useRef } from 'react'
import { basicSetup, EditorView } from 'codemirror'
import { yaml } from '@codemirror/lang-yaml'
import { oneDark } from '@codemirror/theme-one-dark'

/** Uncontrolled editor: change the key to replace the content. */
export default function YamlEditor({ initial, onChange }: { initial: string; onChange: (text: string) => void }) {
  const host = useRef<HTMLDivElement>(null)
  const change = useRef(onChange)
  change.current = onChange
  useEffect(() => {
    // The CSP forbids inline scripts but allows CodeMirror styles.
    const view = new EditorView({
      doc: initial,
      parent: host.current!,
      extensions: [
        basicSetup,
        yaml(),
        oneDark,
        EditorView.lineWrapping,
        EditorView.updateListener.of((u) => { if (u.docChanged) change.current(u.state.doc.toString()) }),
      ],
    })
    return () => view.destroy()
  }, [])
  return <div className="editor" ref={host} />
}
