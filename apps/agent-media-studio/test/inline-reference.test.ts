import assert from 'node:assert/strict'
import { it } from 'vitest'
import { generationDocument, generationPrompt, referenceNode } from '../src/pages/studio/lib/inline-reference'
import { validReferencePositions } from '../src/shared/api'

const first = '00000000-0000-0000-0000-000000000001.png'
const second = '00000000-0000-0000-0000-000000000002.webp'
const text = (value: string) => ({ type: 'text', text: value })
function numberedReference(file: string, index: number) {
  return {
    type: 'imageReference',
    attrs: { file, index },
  }
}

it('round trips only inline attachments, with multiline text, emoji and repeated references', () => {
  const references = [first, second]
  const doc = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          text('  图片1🌊'),
          referenceNode(first),
          { type: 'hardBreak' },
          text('对比'),
        ],
      },
      {
        type: 'paragraph',
        content: [
          referenceNode(second),
          referenceNode(first),
          text('\u200B  '),
        ],
      },
    ],
  }
  const saved = generationPrompt(doc)
  assert.deepEqual(saved, {
    prompt: '图片1🌊图片1\n对比\n图片2图片1',
    references,
    referencePositions: [
      { offset: 5, referenceIndex: 0 },
      { offset: 12, referenceIndex: 1 },
      { offset: 15, referenceIndex: 0 },
    ],
  })
  const restored = generationDocument(saved)
  assert.deepEqual(restored.content?.[0]?.content, [
    text('图片1🌊'),
    numberedReference(first, 1),
  ])
  assert.deepEqual(generationPrompt(restored), saved)
})

it('renumbers references by first appearance after moving image 2 before image 1', () => {
  const content = [
    text('把'),
    numberedReference(second, 2),
    text('移到'),
    numberedReference(first, 1),
    text('前，再比较'),
    numberedReference(second, 2),
  ]
  const saved = generationPrompt({
    type: 'doc',
    content: [
      { type: 'paragraph', content },
    ],
  })
  assert.deepEqual(saved, {
    prompt: '把图片1移到图片2前，再比较图片1',
    references: [second, first],
    referencePositions: [
      { offset: 1, referenceIndex: 0 },
      { offset: 6, referenceIndex: 1 },
      { offset: 14, referenceIndex: 0 },
    ],
  })
  const restored = generationDocument(saved)
  assert.deepEqual(restored.content?.[0]?.content, [
    text('把'),
    numberedReference(second, 1),
    text('移到'),
    numberedReference(first, 2),
    text('前，再比较'),
    numberedReference(second, 1),
  ])
  assert.deepEqual(generationPrompt(restored), saved)
})

it('appends attachments in old records and leaves ambiguous or invalid positions as text', () => {
  const input = {
    prompt: '图片1',
    references: [first],
  }
  assert.deepEqual(generationDocument(input).content?.[0]?.content, [
    text('图片1'),
    numberedReference(first, 1),
  ])
  for (const positions of [
    [],
    [
      { offset: 1, referenceIndex: 0 },
    ],
    [
      { offset: 0, referenceIndex: 1 },
    ],
  ])
    assert.equal(validReferencePositions(input.prompt, input.references, positions), false)
})
