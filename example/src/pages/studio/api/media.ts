import type { GenerationInput } from '@/shared/api'
import type { GenerationJob } from '@/shared/api/generation-job'
import { creationModes } from '../model/creation-mode'

export async function requestMedia(threadId: string, { mode, ...input }: GenerationInput): Promise<string> {
  const response = await fetch(`/api/${mode}s?sessionId=${encodeURIComponent(threadId)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  if (!response.ok) {
    const failure = await response.json().catch(() => null)
    throw new Error(failure?.error || `${creationModes[mode]}失败，请重试。`)
  }
  const { jobId }: { jobId?: unknown } = await response.json()
  if (typeof jobId !== 'string' || !jobId)
    throw new Error('生成任务缺少任务编号。')
  return jobId
}

export async function requestMediaJob(threadId: string, signal: AbortSignal, jobId?: string): Promise<GenerationJob | null> {
  const search = new URLSearchParams({ threadId })
  if (jobId)
    search.set('jobId', jobId)
  const response = await fetch(`/api/generation-jobs?${search}`, {
    cache: 'no-store',
    signal: AbortSignal.any([
      signal,
      AbortSignal.timeout(10_000),
    ]),
  })
  if (response.status === 410)
    return null
  if (!response.ok)
    throw new Error('无法读取生成任务状态。')
  const { job }: { job: GenerationJob | null } = await response.json()
  return job
}

export function mediaJobPending(status: GenerationJob['status']): boolean {
  return status === 'queued' || status === 'running'
}

function waitForPoll(signal: AbortSignal, delay: number): Promise<void> {
  if (signal.aborted)
    return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(done, delay)
    signal.addEventListener('abort', done, { once: true })
    function done(): void {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
  })
}

export async function waitForMediaJob(threadId: string, jobId: string, signal: AbortSignal, onPending: (job: GenerationJob) => void): Promise<GenerationJob | null> {
  let delay = 1_000
  while (!signal.aborted) {
    try {
      const job = await requestMediaJob(threadId, signal, jobId)
      if (!job || !mediaJobPending(job.status))
        return job
      onPending(job)
      delay = 1_000
    }
    catch {
      delay = Math.min(delay * 2, 10_000)
    }
    await waitForPoll(signal, delay)
  }
  signal.throwIfAborted()
  return null
}
