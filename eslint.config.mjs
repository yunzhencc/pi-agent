import antfu from '@antfu/eslint-config'

export default antfu({
  type: 'lib',
  pnpm: true,
  antislop: true,
  ignores: [
    '**/dist/**',
    'apps/agent-media-studio/public/canvas-bench/*.{css,html}',
    'apps/agent-media-studio/src/**/*.css',
    'apps/agent-media-studio/src/routeTree.gen.ts',
    '**/.eslintcache',
  ],
})
