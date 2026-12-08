import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

const suffix = process.platform === 'win32' ? '.cmd' : ''
const compilers = [
  resolve('node_modules', '.bin', `tsc${suffix}`),
  resolve('../dsh-weixin/node_modules', '.bin', `tsc${suffix}`),
]
const compiler = compilers.find(existsSync)

if (!compiler) {
  console.error('TypeScript compiler not found. Install the dev dependencies from README.zh_CN.md, then retry.')
  process.exitCode = 1
} else {
  const result = spawnSync(compiler, ['-p', 'tsconfig.json'], { stdio: 'inherit', shell: process.platform === 'win32' })
  process.exitCode = result.status ?? 1
}
