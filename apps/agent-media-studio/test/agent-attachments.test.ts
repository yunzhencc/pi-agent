import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, vi } from 'vitest'
import { readHistory, saveMessage } from '../src/server/history'
import { uploadReference } from '../src/server/media'
import { messagesForPi, qiniuChatModels } from '../src/server/qiniu-chat'

it('resolves persisted Agent images across turns and rejects unsupported models and cross-session files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-attachments-'))
  vi.stubEnv('CHAT_DB_PATH', join(dir, 'chat.sqlite'))
  const model = qiniuChatModels.find(item => item.input.includes('image'))!
  const textModel = qiniuChatModels.find(item => !item.input.includes('image'))!
  const data = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVyQAAAAASUVORK5CYII='
  try {
    const form = new FormData()
    form.append('file', new Blob([
      Buffer.from(data, 'base64'),
    ]), 'reference.png')
    const response = await uploadReference(new Request('http://localhost/api/uploads?sessionId=owner&mode=agent', { method: 'POST', body: form }))
    assert.equal(response.status, 200)
    const { file } = await response.json()
    const user = {
      id: 'first',
      role: 'user',
      content: '描述图片1',
      references: [file],
      referencePositions: [
        { offset: 2, referenceIndex: 0 },
      ],
    } as const
    const attachmentMessage = {
      ...user,
      references: [...user.references],
      referencePositions: [...user.referencePositions],
    }
    assert.ok(saveMessage('owner', attachmentMessage))
    assert.ok(saveMessage('owner', { id: 'second', role: 'user', content: '再说说它的颜色' }))
    assert.deepEqual(readHistory('owner')[0], attachmentMessage)
    const [first, second] = await messagesForPi('owner', model)
    assert.deepEqual(first.content, [
      { type: 'text', text: '描述图片1' },
      { type: 'image', data, mimeType: 'image/png' },
    ])
    assert.equal(second.content, '再说说它的颜色')
    await assert.rejects(messagesForPi('owner', textModel), /支持图片/)
    assert.ok(saveMessage('other', { ...attachmentMessage, id: 'foreign' }))
    await assert.rejects(messagesForPi('other', model), /找不到此会话/)
  }
  finally {
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  }
})
