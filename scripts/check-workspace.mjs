import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const workspaceConfig = readFileSync('pnpm-workspace.yaml', 'utf8')
const packageDirectories = [
  ...workspaceConfig.matchAll(/^ {2}- ([^\n]+)$/gm),
]
  .map(([, pattern]) => pattern)
  .filter(pattern => pattern.endsWith('/*'))
  .flatMap((pattern) => {
    const parent = pattern.slice(0, -2)
    return readdirSync(parent, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && existsSync(join(parent, entry.name, 'package.json')))
      .map(entry => join(parent, entry.name))
  })
const packages = []
const names = new Map()

for (const directory of packageDirectories) {
  const packageJsonPath = join(directory, 'package.json')
  const manifest = JSON.parse(readFileSync(packageJsonPath, 'utf8'))
  if (!manifest.name)
    throw new Error(`${packageJsonPath} is missing a package name`)
  if (names.has(manifest.name)) {
    throw new Error(
      `${manifest.name} is declared in both ${names.get(manifest.name)} and ${directory}`,
    )
  }
  names.set(manifest.name, directory)
  packages.push({ directory, manifest })
}

for (const { directory, manifest } of packages) {
  for (const field of [
    'dependencies',
    'devDependencies',
    'optionalDependencies',
    'peerDependencies',
  ]) {
    for (const [name, version] of Object.entries(manifest[field] ?? {})) {
      if (names.has(name) && !version.startsWith('workspace:'))
        throw new Error(`${directory} must reference ${name} through workspace:, found ${version}`)
    }
  }
}

console.log(`Workspace check passed for ${packages.length} packages.`)
