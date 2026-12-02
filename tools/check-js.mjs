// Parse the shipped browser modules without executing browser or provider code.
import { readdirSync, statSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, relative } from 'node:path'
import { spawnSync } from 'node:child_process'

const root = fileURLToPath(new URL('../', import.meta.url))
function walk(directory) {
  return readdirSync(directory).flatMap(name => {
    const path = join(directory, name)
    return statSync(path).isDirectory() ? walk(path) : path.endsWith('.js') ? [path] : []
  })
}
const files = walk(join(root, 'static'))
for (const file of files) {
  const result = spawnSync(process.execPath, ['--input-type=module', '--check'], { input: readFileSync(file), encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`${relative(root, file)}: ${result.stderr || result.error}`)
}
console.log(`Parsed ${files.length} browser JavaScript modules.`)
