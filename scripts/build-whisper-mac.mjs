// Builds whisper-cli and whisper-server for macOS as self-contained binaries. Needs cmake.
// Run once after `pnpm install`, before packaging.
import { execFileSync } from 'child_process'
import path from 'path'
import { fileURLToPath } from 'url'

if (process.platform !== 'darwin') process.exit(0)

const source = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'node_modules/nodejs-whisper/cpp/whisper.cpp')
const build = path.join(source, 'build')
const run = (...args) => execFileSync('cmake', args, { stdio: 'inherit' })

run('-S', source, '-B', build, '-DCMAKE_BUILD_TYPE=Release', '-DBUILD_SHARED_LIBS=OFF',
  '-DGGML_METAL_EMBED_LIBRARY=ON', '-DGGML_OPENMP=OFF', '-DGGML_NATIVE=OFF', '-DWHISPER_BUILD_TESTS=OFF',
  '-DCMAKE_OSX_DEPLOYMENT_TARGET=13.3', '-DCMAKE_OSX_ARCHITECTURES=arm64')
run('--build', build, '--target', 'whisper-cli', 'whisper-server', '-j', '8')
