import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { it } from 'vitest'
import * as history from '../src/server/history'

it('only the first user message can set a persistent title', () => {
  const dir = mkdtempSync(join(tmpdir(), 'chat-title-'))
  process.env.CHAT_DB_PATH = join(dir, 'chat.sqlite')
  try {
    history.saveMessage('first', { id: 'u1', role: 'user', content: '  Design a\n forest scene  ' })
    history.saveMessage('first', { id: 'u2', role: 'user', content: 'Change the lighting' })
    history.saveMessage('second', { id: 'u3', role: 'user', content: 'Draw a river' })
    assert.equal(history.readThreads().find(thread => thread.id === 'first')?.title, 'Design a forest scene')
    assert.equal(history.readTitlePrompt('first', 'u2'), undefined)
    assert.equal(history.readTitlePrompt('second', 'u1'), undefined)
    assert.equal(history.readTitlePrompt('first', 'u1')?.trim(), 'Design a\n forest scene')
    assert.equal(history.saveAutomaticTitle('first', 'Forest concept'), true)
    assert.equal(history.saveAutomaticTitle('first', 'Late result'), false)
    assert.equal(history.readTitlePrompt('first', 'u1'), undefined)
    assert.deepEqual(history.readThreads(), [
      { id: 'second', title: 'Draw a river' },
      { id: 'first', title: 'Forest concept' },
    ])
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
