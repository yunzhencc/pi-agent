export interface VideoQueueTicket {
  requestId: string
}

export type VideoQueueStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'

export interface VideoQueueResult {
  url: string
}

export interface VideoQueueWaitOptions {
  signal?: AbortSignal
  pollIntervalMs?: number
  timeoutMs?: number
}

export interface VideoQueueClient<Input, Ticket extends VideoQueueTicket = VideoQueueTicket> {
  submit: (input: Input, options?: { signal?: AbortSignal }) => Promise<Ticket>
  getStatus: (ticket: Ticket, signal?: AbortSignal) => Promise<VideoQueueStatus>
  getResult: (ticket: Ticket, signal?: AbortSignal) => Promise<VideoQueueResult>
  waitForResult: (ticket: Ticket, options?: VideoQueueWaitOptions) => Promise<VideoQueueResult>
}
