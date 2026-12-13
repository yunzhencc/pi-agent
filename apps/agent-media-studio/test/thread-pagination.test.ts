import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { it, vi } from 'vitest'
import { deleteThread, parseThreadCursor, readThreadPage, readThreadTitle, saveMessage } from '../src/server/history'

it('paginates recent conversations with a stable cursor across deleted boundaries and ties', () => {
  const directory = mkdtempSync(join(tmpdir(), 'example-thread-pages-'))
  const dbPath = join(directory, 'chat.sqlite')
  vi.stubEnv('CHAT_DB_PATH', dbPath)
  try {
    for (let n = 1; n <= 23; n++) {
      saveMessage(`thread-${n}`, { id: `message-${n}`, role: 'user', content: `Prompt ${n}` })
    }
    using legacy = new DatabaseSync(dbPath)
    const title = legacy.prepare('INSERT INTO thread_titles (thread_id, title) VALUES (?, ?)')
    for (let n = 0; n < 20; n++)
      title.run(`legacy-${String(n).padStart(2, '0')}`, `Saved ${n}`)

    const first = readThreadPage()
    assert.equal(first.sessions.length, 20)
    assert.equal(first.sessions[0]?.id, 'thread-23')
    assert.equal(first.sessions[19]?.id, 'thread-4')
    assert.equal(first.hasMore, true)
    assert.ok(first.nextCursor)
    const firstCursor = parseThreadCursor(first.nextCursor)
    assert.ok(firstCursor)
    assert.equal(readThreadTitle('thread-1'), 'Prompt 1')
    deleteThread('thread-4')

    const second = readThreadPage(firstCursor)
    assert.equal(second.sessions.length, 20)
    assert.deepEqual(second.sessions.slice(0, 3).map(thread => thread.id), ['thread-3', 'thread-2', 'thread-1'])
    assert.equal(second.sessions[19]?.id, 'legacy-16')
    assert.ok(second.nextCursor)
    const secondCursor = parseThreadCursor(second.nextCursor)
    assert.ok(secondCursor)

    const final = readThreadPage(secondCursor)
    assert.deepEqual(final.sessions.map(thread => thread.id), ['legacy-17', 'legacy-18', 'legacy-19'])
    assert.equal(final.hasMore, false)
    assert.equal(final.nextCursor, null)
    assert.equal(parseThreadCursor('invalid'), undefined)
  }
  finally {
    vi.unstubAllEnvs()
    rmSync(directory, { recursive: true, force: true })
  }
})
