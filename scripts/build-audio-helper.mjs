// Compiles the macOS audio helper. No-op on other platforms or when up to date.
import { execFileSync } from 'child_process'
import { existsSync, mkdirSync, statSync } from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

if (process.platform !== 'darwin') process.exit(0)

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'native', 'audio-helper')
const source = path.join(dir, 'main.swift')
const output = path.join(dir, 'build', 'audio-helper')

if (existsSync(output) && statSync(output).mtimeMs > statSync(source).mtimeMs) process.exit(0)

mkdirSync(path.dirname(output), { recursive: true })
execFileSync('xcrun', ['swiftc', '-O', '-target', 'arm64-apple-macosx14.2', source, '-o', output], { stdio: 'inherit' })
console.log('Built audio helper')
