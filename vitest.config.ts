import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'adapters',
          include: ['test/**/*.test.ts'],
        },
      },
      './apps/agent-media-studio/vitest.config.ts',
      './packages/pi-durable-postgres/vitest.config.ts',
    ],
  },
})
