/**
 * The colors of the YAML editor of the OpenShift console (its Monaco theme
 * "console": frontend/packages/console-shared/src/components/editor/theme.ts).
 */
import { HighlightStyle, syntaxHighlighting, syntaxTree } from '@codemirror/language'
import { RangeSetBuilder, type Extension } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { tags } from '@lezer/highlight'

export type ScalarKind = 'number' | 'keyword' | 'string'

/** The kind of an unquoted value: the parser does not tell them apart. */
export function scalarKind(text: string): ScalarKind {
  if (/^(true|True|TRUE|false|False|FALSE|null|Null|NULL|~)$/.test(text)) return 'keyword'
  if (/^[-+]?(0x[0-9a-fA-F]+|0o[0-7]+|(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?|\.(inf|Inf|INF))$|^\.(nan|NaN|NAN)$/.test(text)) return 'number'
  return 'string'
}

const marks = {
  key: Decoration.mark({ class: 'cm-yaml-key' }),
  number: Decoration.mark({ class: 'cm-yaml-number' }),
  keyword: Decoration.mark({ class: 'cm-yaml-keyword' }),
  string: Decoration.mark({ class: 'cm-yaml-string' }),
}

function decorate(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>()
  for (const { from, to } of view.visibleRanges) {
    syntaxTree(view.state).iterate({
      from,
      to,
      enter: ({ name, from, to, node }) => {
        if (name !== 'Literal' && name !== 'QuotedLiteral' && name !== 'BlockLiteralContent') return
        const kind = node.parent?.name === 'Key' ? 'key'
          : name === 'Literal' ? scalarKind(view.state.sliceDoc(from, to))
          : 'string'
        if (from < to) builder.add(from, to, marks[kind])
      },
    })
  }
  return builder.finish()
}

const scalars = ViewPlugin.fromClass(class {
  decorations: DecorationSet
  constructor(view: EditorView) { this.decorations = decorate(view) }
  update(u: ViewUpdate) {
    // the tree also changes when parsing of a long document goes on
    if (u.docChanged || u.viewportChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) this.decorations = decorate(u.view)
  }
}, { decorations: (p) => p.decorations })

const theme = EditorView.theme({
  '&': { color: '#d4d4d4', backgroundColor: '#151515' },
  '.cm-content': { caretColor: '#ffffff' },
  '.cm-cursor': { borderLeftColor: '#ffffff' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: '#264f78' },
  '.cm-gutters': { backgroundColor: '#292e34', color: '#f0f0f0', border: 'none' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: '#ffffff', fontWeight: 'bold' },
  '.cm-activeLine': { backgroundColor: '#ffffff0d' },
  '.cm-panels': { backgroundColor: '#292e34', color: '#f0f0f0' },
  '.cm-searchMatch': { backgroundColor: '#515c6a' },
  '.cm-yaml-key': { color: '#73bcf7' },
  '.cm-yaml-string': { color: '#f0ab00' },
  '.cm-yaml-number': { color: '#ace12e' },
  '.cm-yaml-keyword': { color: '#cbc0ff' },
}, { dark: true })

// Having a style of our own also turns off the default one of basicSetup.
const comments = syntaxHighlighting(HighlightStyle.define([{ tag: tags.comment, color: '#608b4e' }]))

export const consoleTheme: Extension = [theme, comments, scalars]
