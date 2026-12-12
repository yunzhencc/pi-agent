import { Files } from 'files-sdk'
import { memory } from 'files-sdk/memory'
import { beforeEach, expect, vi } from 'vitest'

export const adapter = memory()

if (/\/(?:uploads|images|videos|agent-attachments|generation-flow)\.test\.ts$/.test(expect.getState().testPath ?? '')) {
  const files = new Files({ adapter })
  vi.doMock(import('../src/server/storage-config'), async importOriginal => ({
    ...await importOriginal(),
    getMediaFiles: () => ({ provider: 'tos', files }),
  }))
  beforeEach(() => adapter.raw.clear())
}
