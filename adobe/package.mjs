// Run explicitly from a machine with Adobe ZXPSignCmd. The application never invokes this helper.
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('.', import.meta.url))
const output = resolve(process.argv[3] || join(root, 'Aritsia.zxp'))
const cmd = process.env.ZXPSIGNCMD || 'ZXPSignCmd'
const mode = process.argv[2]

function invoke(...args) {
  const run = spawnSync(cmd, args, { stdio: 'inherit', windowsHide: true })
  if (run.error || run.status !== 0) {
    throw new Error('ZXPSignCmd ' + args[0] + ' failed. Check the Adobe tool path and signing credentials.')
  }
}

function sign(cert, password) {
  invoke('-sign', join(root, 'premiere-cep'), output, cert, password)
  invoke('-verify', output)
}

if (mode === '--local') {
  const dir = mkdtempSync(join(tmpdir(), 'aritsia-cep-'))
  try {
    const certificate = join(dir, 'local.p12')
    const password = randomBytes(16).toString('hex')
    invoke('-selfSignedCert', 'US', 'CA', 'Local', 'Aritsia Local Build', password, certificate)
    sign(certificate, password)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
} else if (mode === '--release' && process.env.ARITSIA_CEP_P12 && process.env.ARITSIA_CEP_PASSWORD) {
  sign(process.env.ARITSIA_CEP_P12, process.env.ARITSIA_CEP_PASSWORD)
} else {
  throw new Error('Use --local or set ARITSIA_CEP_P12 and ARITSIA_CEP_PASSWORD before running --release.')
}
