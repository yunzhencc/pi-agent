import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: ['src/index.ts'],
  format: 'esm',
  target: 'node22.19',
  dts: true,
  exports: true,
  publint: true,
})
