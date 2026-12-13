import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, vi } from 'vitest'
import * as history from '../src/server/history'

it('locks the first submitted type and restores the last selected generation mode', () => {
  const directory = mkdtempSync(join(tmpdir(), 'example-session-mode-'))
  vi.stubEnv('CHAT_DB_PATH', join(directory, 'chat.sqlite'))
  try {
    assert.equal(history.readSessionMode('new'), null)
    assert.equal(history.switchSessionMode('new', 'image'), false)
    assert.equal(history.claimSessionMode('agent-thread', 'agent'), true)
    assert.equal(history.claimSessionMode('agent-thread', 'image'), false)
    assert.equal(history.switchSessionMode('agent-thread', 'video'), false)
    assert.equal(history.readSessionMode('agent-thread'), 'agent')

    assert.equal(history.claimSessionMode('media-thread', 'image'), true)
    assert.equal(history.claimSessionMode('media-thread', 'agent'), false)
    assert.equal(history.claimSessionMode('media-thread', 'video'), false)
    assert.equal(history.switchSessionMode('media-thread', 'video'), true)
    assert.equal(history.readSessionMode('media-thread'), 'video')
    assert.equal(history.claimSessionMode('media-thread', 'video'), true)
    assert.equal(history.claimSessionMode('media-thread', 'image'), false)
    assert.equal(history.switchSessionMode('media-thread', 'image'), true)
    assert.equal(history.readSessionMode('media-thread'), 'image')

    const imagePrompt = { id: 'legacy-u1', role: 'user', content: 'Draw a forest' } as const
    const image = {
      id: 'legacy-a1',
      role: 'assistant',
      content: '',
      image: 'forest.png',
    } as const
    const videoPrompt = { id: 'legacy-u2', role: 'user', content: 'Animate the trees' } as const
    const video = {
      id: 'legacy-a2',
      role: 'assistant',
      content: '',
      video: 'trees.mp4',
    } as const
    history.saveMediaExchange('legacy-generation', imagePrompt, image)
    history.saveMediaExchange('legacy-generation', videoPrompt, video)
    assert.equal(history.readSessionMode('legacy-generation'), 'video')
    assert.equal(history.switchSessionMode('legacy-generation', 'image'), true)
    assert.deepEqual(history.readHistory('legacy-generation'), [imagePrompt, image, videoPrompt, video])

    const agentPrompt = { id: 'legacy-u3', role: 'user', content: 'Discuss the story' } as const
    history.saveMessage('legacy-mixed', agentPrompt)
    history.saveMediaExchange('legacy-mixed', { ...imagePrompt, id: 'legacy-u4' }, { ...image, id: 'legacy-a4' })
    assert.equal(history.readSessionMode('legacy-mixed'), 'agent')
    assert.equal(history.switchSessionMode('legacy-mixed', 'image'), false)
    assert.equal(history.readHistory('legacy-mixed').length, 3)
  }
  finally {
    vi.unstubAllEnvs()
    rmSync(directory, { recursive: true, force: true })
  }
})
