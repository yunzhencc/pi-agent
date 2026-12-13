import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'pi-ai',
          include: ['packages/pi-ai/test/**/*.test.ts'],
        },
      },
      './apps/agent-media-studio/vitest.config.ts',
      './packages/pi-ai/vitest.config.ts',
      './packages/pi-durable-postgres/vitest.config.ts',
    ],
  },
})
