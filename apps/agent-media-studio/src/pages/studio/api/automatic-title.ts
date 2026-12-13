export async function requestAutomaticTitle(id: string, messageId: string): Promise<string | undefined> {
  const response = await fetch(`/api/history?sessionId=${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messageId }),
    signal: AbortSignal.timeout(10_000),
  })
  if (response.status !== 200)
    return
  const { title } = await response.json()
  return typeof title === 'string'
    ? title
    : undefined
}
