import type { GenerationDetails } from './generation'

export interface GenerationJob {
  id: string
  status: 'queued' | 'running' | 'completed' | 'failed' | 'unknown'
  generation: GenerationDetails
  error?: string
}
