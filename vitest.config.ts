import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      './apps/agent-media-studio/vitest.config.ts',
      './packages/pi-ai/vitest.config.ts',
      './packages/pi-durable-postgres/vitest.config.ts',
    ],
  },
})
