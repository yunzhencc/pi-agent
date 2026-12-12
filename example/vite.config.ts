import process from 'node:process'
import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const credentialNames = [
    'QINIU_API_KEY',
    'MODELINK_API_KEY',
    'ARK_API_KEY',
    'VOLCENGINE_API_KEY',
    'SEARCH_DEEPSEEK_API_KEY',
  ]
  const serverSettings = [...credentialNames, 'WEB_SEARCH_PROVIDER']
  const repoEnv = loadEnv(mode, fileURLToPath(new URL('../', import.meta.url)), serverSettings)
  for (const name of [
    ...serverSettings,
    'CHAT_MODEL',
    'CHAT_DB_PATH',
    'GENERATION_DB_PATH',
    'GENERATION_WORKER',
  ]) {
    const value = env[name] || repoEnv[name]
    if (process.env[name] === undefined && value)
      process.env[name] = value
  }
  return {
    resolve: {
      alias: {
        '@': fileURLToPath(new URL('./src', import.meta.url)),
      },
    },
    optimizeDeps: {
      exclude: ['@firecrawl/anydoc'],
    },
    ssr: {
      external: ['@firecrawl/anydoc'],
      optimizeDeps: {
        exclude: ['@firecrawl/anydoc'],
      },
    },
    plugins: [
      tailwindcss(),
      tanstackStart(),
      react(),
    ],
  }
})
