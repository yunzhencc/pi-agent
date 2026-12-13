import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, it, vi } from 'vitest'
import { readDocument, resolveDocumentAttachments, uploadDocument } from '../src/server/documents'
import { deleteThread, readHistory, saveMessage } from '../src/server/history'

const { writeMediaObject, deleteMediaObject } = vi.hoisted(() => ({
  writeMediaObject: vi.fn(),
  deleteMediaObject: vi.fn(),
}))

vi.mock('../src/server/media-storage', () => ({ writeMediaObject, deleteMediaObject }))

let directory: string

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), 'example-documents-'))
  vi.stubEnv('CHAT_DB_PATH', join(directory, 'chat.sqlite'))
})

afterAll(() => {
  vi.unstubAllEnvs()
  rmSync(directory, { recursive: true, force: true })
})

function pdf(): string {
  const stream = 'BT /F1 12 Tf 20 80 Td (Sample document) Tj ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ]
  let source = '%PDF-1.4\n'
  const offsets = objects.map((object, index) => {
    const offset = source.length
    source += `${index + 1} 0 obj\n${object}\nendobj\n`
    return offset.toString().padStart(10, '0')
  })
  return `${source}xref\n0 6\n0000000000 65535 f \n${offsets.map(offset => `${offset} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${source.length}\n%%EOF\n`
}

function upload(threadId: string, content: BlobPart, name: string, type = 'application/pdf'): Promise<Response> {
  const form = new FormData()
  form.set('file', new File([content], name, { type }))
  return uploadDocument(new Request(`http://localhost/api/uploads?sessionId=${threadId}&kind=document`, {
    method: 'POST',
    body: form,
  }))
}

it('parses and persists an uploaded PDF, scopes references to its conversation and deletes stored text', async () => {
  assert.equal((await upload('one', 'not a document', 'fake.pdf')).status, 415)
  const response = await upload('one', pdf(), 'sample.pdf')
  assert.equal(response.status, 200)
  const { id, name } = await response.json()
  assert.equal(name, 'sample.pdf')
  assert.equal(writeMediaObject.mock.lastCall?.[0], 'document')
  assert.equal(writeMediaObject.mock.lastCall?.[1], id)
  assert.equal(writeMediaObject.mock.lastCall?.[2].toString(), pdf())
  assert.match(readDocument('one', id)?.text ?? '', /Sample document/)
  assert.equal(readDocument('two', id), undefined)
  assert.equal(resolveDocumentAttachments('two', [id]), undefined)
  assert.equal(resolveDocumentAttachments('one', [id, id]), undefined)
  const documentAttachments = resolveDocumentAttachments('one', [id])
  assert.deepEqual(documentAttachments, [
    { id, name },
  ])
  const message = {
    id: 'msg',
    role: 'user' as const,
    content: 'Summarize',
    documents: [id],
    documentAttachments,
  }
  assert.equal(saveMessage('one', message), true)
  assert.deepEqual(readHistory('one'), [message])
  assert.deepEqual(deleteThread('one'), [
    { kind: 'document', filename: id },
  ])
  assert.equal(readDocument('one', id), undefined)
  assert.equal((await upload('one', pdf(), 'sample.pdf')).status, 410)
})

it('cleans up the uploaded original if its conversation is deleted during upload', async () => {
  saveMessage('removed-during-upload', { id: 'existing-message', role: 'user', content: 'hello' })
  writeMediaObject.mockImplementationOnce(() => deleteThread('removed-during-upload'))
  const response = await upload('removed-during-upload', 'sample', 'sample.txt', 'text/plain')
  assert.equal(response.status, 410)
  assert.deepEqual(deleteMediaObject.mock.lastCall, writeMediaObject.mock.lastCall?.slice(0, 2))
})

it('accepts TXT, Markdown and RTF without treating invalid binary or empty files as readable text', async () => {
  const cases: [string, BlobPart, string, string][] = [
    [
      '原始  文件名.TXT',
      '纯文本正文',
      'text/plain',
      '纯文本正文',
    ],
    [
      'readme.md',
      '# Heading\n\n- markdown content',
      'text/markdown',
      '# Heading\n\n- markdown content',
    ],
    [
      'other.markdown',
      '    另一种后缀\n',
      'application/octet-stream',
      '    另一种后缀\n',
    ],
    [
      'win.txt',
      Uint8Array.of(0xFF, 0xFE, 0x48, 0, 0x69, 0),
      'text/plain',
      'Hi',
    ],
    [
      'notes.rtf',
      '{\\rtf1\\ansi Rich \\b text\\b0}',
      'application/rtf',
      'Rich **text**',
    ],
  ]
  for (const [name, body, type, expected] of cases) {
    const response = await upload('text-documents', body, name, type)
    assert.equal(response.status, 200, name)
    const { id, name: uploadedName } = await response.json()
    assert.equal(uploadedName, name)
    assert.equal(readDocument('text-documents', id)?.text, expected)
  }
  assert.equal((await upload('text-documents', Uint8Array.of(0, 0xFF), 'binary.txt', 'text/plain')).status, 422)
  assert.equal((await upload('text-documents', '  ', 'empty.md', 'text/markdown')).status, 422)
  assert.equal((await upload('text-documents', 'file', 'fake.rtf', 'application/rtf')).status, 415)
})
