import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: {
    'index': 'src/index.ts',
    'image-queue': 'src/api/fal-queue-images.ts',
    'qiniu': 'src/providers/qiniu.ts',
    'fal': 'src/providers/fal.ts',
    'image-volcengine': 'src/api/volcengine-images.ts',
    'video-queue': 'src/api/video-queue.ts',
    'volcengine': 'src/providers/volcengine.ts',
  },
  format: 'esm',
  target: 'node24',
  dts: true,
  exports: true,
  publint: true,
})
