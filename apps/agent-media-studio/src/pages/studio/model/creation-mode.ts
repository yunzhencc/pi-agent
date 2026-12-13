import type { SessionMode } from '@/shared/api'

export const modeKeys = ['agent', 'video', 'image'] as const
export const generationModes = ['video', 'image'] as const

export const creationModes = {
  agent: 'Agent',
  video: '视频生成',
  image: '图片生成',
} as const satisfies Record<SessionMode, string>

export type CreationMode = SessionMode
