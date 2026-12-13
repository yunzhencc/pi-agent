import antfu from '@antfu/eslint-config'

export default antfu({
  type: 'lib',
  pnpm: true,
  antislop: true,
  ignores: [
    '**/dist/**',
    'example/public/canvas-bench/*.{css,html}',
    'example/src/**/*.css',
    'example/src/routeTree.gen.ts',

    '**/.eslintcache',
  ],
})
