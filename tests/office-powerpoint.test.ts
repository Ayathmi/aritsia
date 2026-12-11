import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { it } from 'vitest'

const root = path.resolve(__dirname, '..')
const python = process.platform === 'win32'
  ? path.join(root, 'python-runtime', 'python.exe')
  : path.join(root, 'python-runtime', 'bin', 'python3')

it('preserves PPTX relationships, data, styles, and layout through structured edits', () => {
  const fixture = path.join(root, 'tests', 'test_office_powerpoint.py')
  const result = spawnSync(python, ['-B', fixture, '-v'], {
    cwd: root,
    env: { ...process.env, PYTHONUTF8: '1' },
    encoding: 'utf8',
    timeout: 20_000
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(result.stderr || `Python exited with status ${result.status}`)
})
