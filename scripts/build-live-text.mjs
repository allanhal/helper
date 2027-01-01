// Compiles the macOS live text helper. No-op on other platforms or when up to date.
// The first build downloads the pinned FluidAudio package, so it takes a few minutes.
import { execFileSync } from 'child_process'
import { copyFileSync, existsSync, mkdirSync, statSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

if (process.platform !== 'darwin') process.exit(0)

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'native', 'live-text')
const sources = ['Package.swift', 'Package.resolved', 'Sources/live-text/main.swift'].map(f => path.join(dir, f))
const output = path.join(dir, 'build', 'live-text')

if (existsSync(output) && sources.every(f => !existsSync(f) || statSync(output).mtimeMs > statSync(f).mtimeMs)) process.exit(0)

const args = ['swift', 'build', '-c', 'release', '--arch', 'arm64', '--package-path', dir]
execFileSync('xcrun', args, { stdio: 'inherit' })
const bin = execFileSync('xcrun', [...args, '--show-bin-path'], { encoding: 'utf8' }).trim()
mkdirSync(path.dirname(output), { recursive: true })
copyFileSync(path.join(bin, 'live-text'), output)
execFileSync('strip', ['-x', output])
execFileSync('codesign', ['--force', '--sign', '-', output])
console.log('Built live text helper')
