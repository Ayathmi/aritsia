import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { it } from 'vitest'

const root = path.resolve(__dirname, '..')
const python = process.platform === 'win32'
  ? path.join(root, 'python-runtime', 'python.exe')
  : path.join(root, 'python-runtime', 'bin', 'python3')

it('copies and resolves genuine workspace images without overwriting existing paths', () => {
  const fixture = path.join(root, 'tests', 'test_generated_image_copy.py')
  const result = spawnSync(python, ['-B', fixture, '-v'], {
    cwd: root,
    env: { ...process.env, PYTHONUTF8: '1' },
    encoding: 'utf8',
    timeout: 20_000
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(result.stderr || `Python exited with status ${result.status}`)
})
