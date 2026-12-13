import type { QueuedMediaPayload } from './media'
import type { GenerationJob } from '@/shared/api/generation-job'
import { randomUUID } from 'node:crypto'
import { enqueueGeneration, readGeneration, readSessionGeneration } from './generation-queue'
import { claimSessionMode, isDeletedThread, saveInitialGenerationTitle } from './history'
import { prepareQueuedMedia } from './media'

const sessionIdPattern = /^[a-z0-9-]{1,64}$/i

class InvalidGenerationSession extends Error {}

export async function queueMedia(request: Request, kind: 'image' | 'video'): Promise<Response> {
  const prepared = await prepareQueuedMedia(request, kind)
  if (prepared instanceof Response)
    return prepared

  const { threadId, stage, payload } = prepared
  try {
    const task = await enqueueGeneration({
      id: randomUUID(),
      threadId,
      stage,
      payload,
    }, () => {
      if (!claimSessionMode(threadId, kind))
        throw new InvalidGenerationSession('此对话当前无法使用该生成模式。')
      saveInitialGenerationTitle(threadId, payload.generation.input.prompt)
    })
    return task
      ? Response.json({ jobId: task.id }, { status: 202 })
      : Response.json({ error: '此对话已有生成任务在处理中。' }, { status: 409 })
  }
  catch (error) {
    if (error instanceof InvalidGenerationSession)
      return Response.json({ error: error.message }, { status: 409 })
    throw error
  }
}

export async function generationJobResponse(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams
  const threadId = params.get('threadId')
  const jobId = params.get('jobId')
  if (!threadId || !sessionIdPattern.test(threadId) || (jobId !== null && !sessionIdPattern.test(jobId)))
    return Response.json({ error: '无效的生成任务查询。' }, { status: 400 })
  if (isDeletedThread(threadId))
    return Response.json({ error: '此对话已删除。' }, { status: 410 })
  const task = jobId
    ? await readGeneration(jobId)
    : await readSessionGeneration(threadId)
  let job: GenerationJob | null = null
  if (task?.threadId === threadId) {
    job = {
      id: task.id,
      status: task.status === 'succeeded'
        ? 'completed'
        : task.status,
      generation: (task.payload as QueuedMediaPayload).generation,
      error: task.error,
    }
  }
  return Response.json({ job }, {
    headers: { 'Cache-Control': 'no-store' },
  })
}
