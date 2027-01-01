import { app, type WebContents } from 'electron'
import { spawn, type ChildProcess } from 'child_process'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { recordDraft, recordEvent } from './diagnostics.js'
import { logger } from './logger.js'

// Runs native/live-text, which shows words while they are spoken. See main.swift for the protocol.
// Until it is ready, or if it fails, the renderer falls back to Whisper for live words.

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const TRACKS = ['mixed', 'system', 'mic']
const MAX_FAILURES = 3
const MAX_BACKLOG_BYTES = 4 * 1024 * 1024

let child: ChildProcess | null = null
let ready = false
let failures = 0
let target: WebContents | null = null

function helperPath(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'live-text')
    : path.join(__dirname, '../native/live-text/build/live-text')
}

function send(channel: string, payload: unknown) {
  if (target && !target.isDestroyed()) target.send(channel, payload)
}

function handleLine(line: string, started: number) {
  let message: Record<string, unknown>
  try {
    message = JSON.parse(line)
  } catch {
    return // libraries may print to stdout too
  }
  if (message.event === 'ready') {
    ready = true
    failures = 0
    recordEvent('live-text-ready', `${Date.now() - started} ms`)
    logger.info('Live text ready', { ms: Date.now() - started })
    send('live-text-ready', true)
  } else if (message.event === 'error') {
    logger.error('Live text failed', message.message)
    recordEvent('live-text-failed', message.message, 'error')
  } else if (typeof message.text === 'string' && typeof message.id === 'number' && typeof message.track === 'number') {
    if (typeof message.ms === 'number') recordDraft(message.ms)
    send('live-text', { source: TRACKS[message.track], id: message.id, text: message.text })
  }
}

/** Loads the model ahead of the first words. The first time ever, it is downloaded (about 600 MB). */
export function startLiveText(webContents: WebContents) {
  target = webContents
  if (child) {
    if (ready) send('live-text-ready', true)
    return
  }
  if (process.platform !== 'darwin' || process.arch !== 'arm64' || failures >= MAX_FAILURES) return
  if (parseInt(process.getSystemVersion()) < 14 || !fs.existsSync(helperPath())) return

  const started = Date.now()
  const spawned = spawn(helperPath(), [path.join(app.getPath('userData'), 'live-models')], { stdio: ['pipe', 'pipe', 'ignore'] })
  child = spawned
  let buffer = ''
  spawned.stdout.setEncoding('utf8')
  spawned.stdout.on('data', (data: string) => {
    buffer += data
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) if (line) handleLine(line, started)
  })
  spawned.stdin.on('error', () => { /* already gone */ })
  let ended = false
  const onEnd = (reason: unknown) => {
    if (ended) return
    ended = true
    if (child !== spawned) return
    child = null
    ready = false
    failures++
    recordEvent('live-text-ended', reason, 'error')
    logger.warn('Live text ended', { reason: String(reason) })
    send('live-text-ready', false)
  }
  spawned.on('error', onEnd)
  spawned.on('exit', onEnd)
}

/** Adds the newest sound of a phrase. A new id starts a new phrase. */
export function pushLiveText(source: unknown, id: unknown, samples: unknown) {
  if (!child?.stdin || !ready || typeof id !== 'number' || !(samples instanceof Float32Array)) return
  if (child.stdin.writableLength > MAX_BACKLOG_BYTES) return
  const packet = Buffer.alloc(9 + samples.length * 2)
  packet[0] = Math.max(0, TRACKS.indexOf(String(source)))
  packet.writeUInt32LE(id >>> 0, 1)
  packet.writeUInt32LE(samples.length * 2, 5)
  for (let i = 0; i < samples.length; i++) {
    packet.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 9 + i * 2)
  }
  child.stdin.write(packet)
}

export function stopLiveText() {
  const old = child
  child = null
  ready = false
  old?.stdin?.end()
}
