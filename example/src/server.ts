import process from 'node:process'
import handler, { createServerEntry } from '@tanstack/react-start/server-entry'
import { handleAgent } from './server/agent'
import { startGenerationWorker } from './server/generation-queue'
import { executeQueuedMedia, hasPublishedQueuedMedia } from './server/media'

const workerState = globalThis as typeof globalThis & { piStudioGenerationWorker?: Promise<void> }

export function runGenerationWorker(): Promise<void> {
  workerState.piStudioGenerationWorker ??= startGenerationWorker(executeQueuedMedia, { hasPublished: hasPublishedQueuedMedia }).finally(() => {
    workerState.piStudioGenerationWorker = undefined
  })
  return workerState.piStudioGenerationWorker
}

export default createServerEntry({
  fetch(request, options) {
    if (process.env.GENERATION_WORKER !== 'external' && !workerState.piStudioGenerationWorker) {
      void runGenerationWorker().catch((error: unknown) => {
        console.error('Generation worker stopped:', error)
      })
    }
    const { pathname } = new URL(request.url)
    if (pathname === '/api/copilotkit' || pathname.startsWith('/api/copilotkit/'))
      return handleAgent(request)
    return handler.fetch(request, options)
  },
})
