import { mkdirSync, writeFileSync } from 'node:fs'
import { providers } from './providers/index.ts'

const source = new URL('../src/', import.meta.url)
const output = new URL('providers/data/', source)
mkdirSync(output, { recursive: true })
for (const [id, data] of Object.entries(providers))
  writeFileSync(new URL(`${id}.json`, output), `${JSON.stringify(data, null, 2)}\n`)
