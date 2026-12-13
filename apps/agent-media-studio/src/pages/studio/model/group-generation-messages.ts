import type { GenerationArtifact } from './generation-presentation'
import type { ChatMessage } from '@/shared/api'

export function groupGenerationMessages(messages: readonly ChatMessage[]): {
  groups: Map<string, GenerationArtifact[]>
  children: Set<string>
} {
  const groups = new Map<string, GenerationArtifact[]>()
  const children = new Set<string>()
  let promptId: string | undefined
  for (const message of messages) {
    if (message.role === 'user') {
      promptId = message.id
      continue
    }
    if (!promptId || (!message.image && !message.video)) {
      promptId = undefined
      continue
    }
    const artifact: GenerationArtifact = message.video
      ? { mode: 'video', file: message.video }
      : { mode: 'image', file: message.image! }
    const group = groups.get(promptId) ?? []
    group.push(artifact)
    groups.set(promptId, group)
    children.add(message.id)
  }
  return { groups, children }
}
