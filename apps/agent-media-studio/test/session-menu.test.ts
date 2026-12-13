import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { it, vi } from 'vitest'
import * as history from '../src/server/history'

it('keeps manual titles and atomically removes a conversation without resurrecting it from stale requests', () => {
  const directory = mkdtempSync(join(tmpdir(), 'session-menu-'))
  const path = join(directory, 'chat.sqlite')
  vi.stubEnv('CHAT_DB_PATH', path)
  try {
    assert.equal(history.renameThread('missing', 'title'), false)
    assert.equal(history.deleteThread('missing'), 'missing')
    history.claimSessionMode('unfinished', 'image')
    assert.equal(history.renameThread('unfinished', 'Still generating'), true)
    assert.deepEqual(history.readThreads(), [
      { id: 'unfinished', title: 'Still generating' },
    ])
    history.saveUploadedImage('unfinished', 'unfinished.png')
    assert.deepEqual(history.deleteThread('unfinished'), [
      { kind: 'image', filename: 'unfinished.png' },
    ])
    const user = { id: 'prompt', role: 'user', content: 'Draw a tree' } as const
    const assistant = {
      id: 'output',
      role: 'assistant',
      content: '',
      image: 'shared.png',
    } as const
    const generation = {
      input: {
        mode: 'image',
        model: 'demo',
        prompt: user.content,
        settings: { size: '1K', count: 1, aspectRatio: 'auto' },
      },
      modelName: 'Demo',
    } as const
    history.claimSessionMode('thread', 'image')
    history.saveMediaExchange('thread', { ...user, generation }, assistant)
    history.saveMessage('neighbor', { ...assistant, id: 'another-output' })
    history.saveUploadedImage('thread', 'upload.png')
    assert.equal(history.saveAutomaticTitle('thread', 'Auto'), true)
    assert.equal(history.renameThread('thread', 'Manual'), true)
    assert.equal(history.saveAutomaticTitle('thread', 'Stale'), false)
    assert.equal(history.readThreads().find(t => t.id === 'thread')?.title, 'Manual')
    const finish = history.trackThreadRun('thread')
    assert.equal(history.deleteThread('thread'), 'busy')
    finish()
    assert.deepEqual(history.deleteThread('thread'), [
      { kind: 'image', filename: 'upload.png' },
    ])
    assert.deepEqual(history.deleteThread('thread'), [])
    assert.equal(history.isDeletedThread('thread'), true)
    assert.equal(history.readSessionMode('thread'), null)
    assert.equal(history.hasImageArtifact('thread', 'upload.png'), false)
    assert.equal(history.hasImageArtifact('neighbor', 'shared.png'), true)
    assert.equal(history.claimSessionMode('thread', 'agent'), false)
    assert.equal(history.switchSessionMode('thread', 'video'), false)
    assert.equal(history.saveMessage('thread', user), false)
    assert.equal(history.saveAutomaticTitle('thread', 'Stale'), false)
    assert.equal(history.renameThread('thread', 'Stale'), false)
    assert.throws(() => history.saveMediaExchange('thread', { ...user, generation }, assistant))
    assert.throws(() => history.saveUploadedImage('thread', 'late.png'))
    assert.deepEqual(history.readThreads().map(thread => thread.id), ['neighbor'])
    const database = new DatabaseSync(path)
    try {
      for (const table of [
        'generation_records',
        'thread_titles',
        'thread_modes',
        'uploaded_images',
      ])
        assert.equal(database.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n, 0)
    }
    finally {
      database.close()
    }
  }
  finally {
    vi.unstubAllEnvs()
    rmSync(directory, { recursive: true, force: true })
  }
})
