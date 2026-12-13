import assert from 'node:assert/strict'
import { closeHistory, redo, undo } from '@tiptap/pm/history'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { Editor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { it } from 'vitest'
import { generationPrompt, InlineReference, referenceNode } from '../src/pages/studio/lib/inline-reference'

const first = '00000000-0000-0000-0000-000000000001.png'
const second = '00000000-0000-0000-0000-000000000002.webp'
const text = (value: string) => ({ type: 'text', text: value })

it('places the caret after a dropped chip and restores both reference numbers on undo', () => {
  const editor = new Editor({
    element: null,
    extensions: [StarterKit, InlineReference],
    content: {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            text('ab'),
            referenceNode(first, 1),
            text('c'),
            referenceNode(second, 2),
            text('d'),
          ],
        },
      ],
    },
  })
  let state = editor.state.reconfigure({ plugins: editor.extensionManager.plugins })
  const moved = state.tr.delete(5, 6).insert(2, state.doc.nodeAt(5)!)
  moved.setSelection(NodeSelection.create(moved.doc, 2)).setMeta('uiEvent', 'drop')
  state = state.apply(moved)
  assert.ok(state.selection instanceof TextSelection)
  assert.equal(state.selection.empty, true)
  assert.equal(state.selection.from, 3)
  const saved = generationPrompt(state.doc.toJSON())
  assert.equal(saved.prompt, 'a图片1b图片2cd')
  assert.deepEqual(saved.references, [second, first])
  assert.equal(state.doc.nodeAt(2)?.attrs.index, 1)
  assert.equal(state.doc.nodeAt(4)?.attrs.index, 2)

  state = state.apply(closeHistory(state.tr).delete(4, 5))
  assert.equal(generationPrompt(state.doc.toJSON()).prompt, 'a图片1bcd')
  assert.equal(undo(state, (tr) => {
    state = state.apply(tr)
  }), true)
  assert.deepEqual(generationPrompt(state.doc.toJSON()), saved)
  assert.equal(redo(state, (tr) => {
    state = state.apply(tr)
  }), true)
  assert.deepEqual(generationPrompt(state.doc.toJSON()).references, [second])
})
