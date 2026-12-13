import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { it, vi } from 'vitest'
import { readHistory, readHistoryPage, saveMediaExchange, saveMessage } from '../src/server/history'

it('pages newest history first without splitting generated artifacts or mixing sessions', () => {
  const directory = mkdtempSync(join(tmpdir(), 'example-history-pages-'))
  vi.stubEnv('CHAT_DB_PATH', join(directory, 'chat.sqlite'))
  try {
    saveMessage('one', { id: 'earliest', role: 'user', content: 'Earlier question' })
    saveMessage('other', { id: 'other', role: 'user', content: 'Other session' })
    saveMediaExchange('one', { id: 'prompt', role: 'user', content: 'Generate images' }, {
      id: 'image-1',
      role: 'assistant',
      content: '',
      image: 'one.png',
    }, {
      id: 'image-2',
      role: 'assistant',
      content: '',
      image: 'two.png',
    })
    saveMessage('one', { id: 'latest', role: 'user', content: 'New question' })

    const first = readHistoryPage('one', undefined, 2)
    assert.deepEqual(first.messages.map(message => message.id), [
      'prompt',
      'image-1',
      'image-2',
      'latest',
    ])
    assert.ok(!('publicMediaUrls' in first))
    assert.ok(first.before)
    saveMessage('one', { id: 'new', role: 'assistant', content: 'New response' })
    const second = readHistoryPage('one', first.before, 2)
    assert.deepEqual(second.messages.map(message => message.id), ['earliest'])
    assert.equal(second.before, null)
    assert.deepEqual(readHistory('one').map(message => message.id), [
      'earliest',
      'prompt',
      'image-1',
      'image-2',
      'latest',
      'new',
    ])
  }
  finally {
    vi.unstubAllEnvs()
    rmSync(directory, { recursive: true, force: true })
  }
})

it('migrates saved generation provider IDs while preserving prompt text', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'example-history-provider-'))
  const path = join(directory, 'chat.sqlite')
  vi.stubEnv('CHAT_DB_PATH', path)
  const database = new DatabaseSync(path)
  try {
    database.exec(`
      CREATE TABLE messages (id TEXT PRIMARY KEY, role TEXT NOT NULL, content TEXT NOT NULL);
      CREATE TABLE generation_records (message_id TEXT PRIMARY KEY, details TEXT NOT NULL);
      INSERT INTO messages VALUES ('prompt', 'user', 'modelink-volcengine');
      INSERT INTO generation_records VALUES ('invalid', '{');
    `)
    const input = {
      model: 'seedream',
      provider: 'modelink-volcengine',
      mode: 'image',
      prompt: 'modelink-volcengine',
    }
    database.prepare('INSERT INTO generation_records VALUES (\'prompt\', ?)').run(JSON.stringify({ modelName: 'Seedream', input }))

    vi.resetModules()
    const { readGenerations } = await import('../src/server/history')
    const expected = {
      modelName: 'Seedream',
      input: { ...input, provider: 'qiniu-volcengine' },
    }
    assert.deepEqual(readGenerations('default').prompt, expected)
    const stored = database.prepare('SELECT details FROM generation_records WHERE message_id = ?')
    assert.deepEqual(JSON.parse(String(stored.get('prompt')?.details)), expected)
    assert.equal(stored.get('invalid')?.details, '{')
  }
  finally {
    database.close()
    vi.unstubAllEnvs()
    rmSync(directory, { recursive: true, force: true })
  }
})
