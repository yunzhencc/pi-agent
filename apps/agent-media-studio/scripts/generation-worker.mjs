// The standalone worker runs the same server bundle as the web process.
// eslint-disable-next-line antfu/no-import-dist
import { runGenerationWorker } from '../dist/server/server.js'

await runGenerationWorker()
