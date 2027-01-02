// Downloads the pinned llama.cpp build that runs the question-answering model on macOS.
// No-op on other platforms or when already there. The model itself is downloaded by the app.
import { execFileSync } from 'child_process'
import { createHash } from 'crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'

if (process.platform !== 'darwin') process.exit(0)

const TAG = 'b13880'
const SHA256 = '9f245b4069528caf10d583ab8a99d784d5419fbae10915ec8f6af888b120d782'
const LIBRARIES = [
  'libllama-server-impl', 'libllama-common.1', 'libmtmd.1', 'libllama.1',
  'libggml.1', 'libggml-base.1', 'libggml-cpu.1', 'libggml-blas.1', 'libggml-metal.1', 'libggml-rpc.1',
]

const output = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'native', 'assistant', 'build')
const marker = path.join(output, 'VERSION')
if (existsSync(marker) && readFileSync(marker, 'utf8') === TAG) process.exit(0)

const url = `https://github.com/ggml-org/llama.cpp/releases/download/${TAG}/llama-${TAG}-bin-macos-arm64.tar.gz`
const res = await fetch(url)
if (!res.ok) throw new Error(`Downloading llama.cpp failed: HTTP ${res.status}`)
const archive = Buffer.from(await res.arrayBuffer())
if (createHash('sha256').update(archive).digest('hex') !== SHA256) throw new Error('llama.cpp download does not match its checksum')

const temp = mkdtempSync(path.join(os.tmpdir(), 'llama-'))
try {
  writeFileSync(path.join(temp, 'llama.tar.gz'), archive)
  execFileSync('tar', ['xzf', path.join(temp, 'llama.tar.gz'), '-C', temp])
  const source = path.join(temp, `llama-${TAG}`)
  rmSync(output, { recursive: true, force: true })
  mkdirSync(output, { recursive: true })
  for (const name of ['llama-server', 'LICENSE', ...LIBRARIES.map(l => `${l}.dylib`)]) {
    copyFileSync(realpathSync(path.join(source, name)), path.join(output, name)) // links become files
  }
  writeFileSync(marker, TAG)
} finally {
  rmSync(temp, { recursive: true, force: true })
}
console.log(`Fetched llama.cpp ${TAG}`)
