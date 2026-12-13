import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { it } from 'vitest'
import { agentPrompt, documentReferenceNode, referenceNode } from '../src/pages/studio/lib/inline-reference'
import { UserMessageContent } from '../src/pages/studio/ui/user-message-content'

const report = { id: '00000000-0000-0000-0000-000000000001', name: '报告.docx' }
const budget = { id: '00000000-0000-0000-0000-000000000002', name: '预算.xlsx' }
const image = '00000000-0000-0000-0000-000000000003.webp'

it('places documents and images in the same bubble at their original text offsets', () => {
  const { prompt, ...attachments } = agentPrompt({
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: '  ' },
          documentReferenceNode(report),
          { type: 'text', text: '先看' },
          documentReferenceNode(budget),
          referenceNode(image),
          { type: 'hardBreak' },
          { type: 'text', text: '再看  ' },
          documentReferenceNode(report),
        ],
      },
    ],
  })
  assert.equal(prompt, '先看图片1\n再看')
  assert.deepEqual(attachments.documentPositions, [
    { offset: 0, documentIndex: 0 },
    { offset: 2, documentIndex: 1 },
    { offset: prompt.length, documentIndex: 0 },
  ])
  const html = renderToStaticMarkup(createElement(UserMessageContent, {
    message: { content: prompt, ...attachments },
  }))
  assert.match(html, /<div class="bubble(?: [^"]*)?">.*报告\.docx<\/span><\/span>先看.*预算\.xlsx<\/span><\/span><span class="inline-image-reference(?: [^"]*)?">.*图片1<\/span><\/span>\n再看.*报告\.docx<\/span><\/span><\/div>/)
})

it('renders older attachments at the beginning of the same message bubble', () => {
  const html = renderToStaticMarkup(createElement(UserMessageContent, {
    message: {
      content: '请读旧附件',
      documentAttachments: [report],
    },
  }))
  assert.match(html, /<div class="bubble(?: [^"]*)?"><span class="inline-document-reference(?: [^"]*)?".*报告\.docx<\/span><\/span>请读旧附件<\/div>/)
})
