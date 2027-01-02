import { spawn, type ChildProcess } from 'child_process'
import { randomUUID } from 'crypto'
import net from 'net'
import { recordEvent } from './diagnostics.js'
import { logger } from './logger.js'
import { detectedLanguage, parseResult, pickLanguage, type Language, type Word } from './whisper-result.js'

// Keeps Whisper loaded between phrases; starting whisper-cli reloads 1.5 GB every time.

// Ends the server when our end of stdin closes, which happens even if the app crashes.
// Otherwise it would stay behind holding 1.5 GB.
export const SUPERVISOR = `exec 3<&0
"$@" </dev/null 3<&- &
server=$!
(cat <&3 >/dev/null; kill $server) 2>/dev/null &
wait $server`

const START_TIMEOUT_MS = 60_000
const REQUEST_TIMEOUT_MS = 60_000

interface Server {
  child: ChildProcess
  url: string
  modelPath: string
}

let server: Promise<Server> | null = null
let running: ChildProcess | null = null
let ready: Server | null = null

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.on('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo
      probe.close(() => resolve(port))
    })
  })
}

async function launch(exe: string, modelPath: string): Promise<Server> {
  const port = await freePort()
  const base = `http://127.0.0.1:${port}`
  // An unguessable path keeps other local programs and web pages away from the endpoint
  const secret = `/${randomUUID()}`
  const child = spawn('/bin/sh', [
    '-c', SUPERVISOR, 'sh', exe,
    '-m', modelPath, '--host', '127.0.0.1', '--port', String(port), '--request-path', secret, '-fa',
  ], { stdio: ['pipe', 'ignore', 'pipe'] })
  running = child
  child.stdin.on('error', () => { /* already gone */ })
  let lastOutput = ''
  let ended = false
  child.stderr.on('data', (d: Buffer) => { lastOutput = (lastOutput + d.toString()).slice(-1000) })
  const onEnd = (reason: unknown) => {
    if (ended) return
    ended = true
    if (running === child) {
      running = null
      server = null
      recordEvent('engine-ended', reason, 'error')
      logger.warn('whisper-server ended', { reason: String(reason), lastOutput })
    }
  }
  child.on('error', onEnd)
  child.on('exit', onEnd)

  const started = Date.now()
  while (Date.now() - started < START_TIMEOUT_MS) {
    if (ended) throw new Error('whisper-server failed to start')
    try {
      // It only starts listening once the model is loaded
      await fetch(base, { signal: AbortSignal.timeout(1000) })
      recordEvent('engine-ready', `${Date.now() - started} ms`)
      logger.info('whisper-server ready', { ms: Date.now() - started })
      return { child, url: `${base}${secret}/inference`, modelPath }
    } catch {
      await new Promise(r => setTimeout(r, 150))
    }
  }
  child.stdin.end()
  throw new Error('whisper-server start timed out')
}

/** Whether phrases can be sent right now */
export const isWhisperReady = (modelPath: string) => running !== null && ready?.child === running && ready.modelPath === modelPath

export async function prepareWhisperServer(exe: string, modelPath: string): Promise<Server> {
  const existing = await server?.catch(() => null)
  if (existing?.modelPath === modelPath && existing.child === running) return existing
  if (existing) stopWhisperServer()
  server ??= launch(exe, modelPath).then(started => (ready = started), err => { server = null; throw err })
  return server
}

export function stopWhisperServer() {
  const child = running
  running = null
  server = null
  child?.stdin?.end()
}

async function request(url: string, wav: Uint8Array<ArrayBuffer>, language: string) {
  const form = new FormData()
  form.append('file', new Blob([wav], { type: 'audio/wav' }), 'audio.wav')
  form.append('response_format', 'verbose_json')
  form.append('language', language)
  // Phrases from both speakers share this server; context would leak between them
  form.append('no_context', 'true')
  form.append('suppress_nst', 'true')
  const res = await fetch(url, { method: 'POST', body: form, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
  if (!res.ok) throw new Error(`whisper-server HTTP ${res.status}`)
  const body = await res.json() as { error?: string }
  if (body.error) throw new Error(`whisper-server: ${body.error}`)
  return parseResult(body)
}

export async function transcribeWithServer(
  exe: string, modelPath: string, wav: Uint8Array<ArrayBuffer>, previous: Language | null,
): Promise<{ text: string; words: Word[]; language: Language | null }> {
  const { url } = await prepareWhisperServer(exe, modelPath)
  const auto = await request(url, wav, 'auto')
  const language = pickLanguage(auto.probabilities, previous)
  if (!language || detectedLanguage(auto.probabilities) === language) return { text: auto.text, words: auto.words, language }
  const { text, words } = await request(url, wav, language)
  return { text, words, language }
}
