import { app, type WebContents } from 'electron'
import { spawn, type ChildProcess } from 'child_process'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { recordDraft, recordEvent } from './diagnostics.js'
import { logger } from './logger.js'

// Runs native/live-text: words while they are spoken, whether a phrase is speech at all, and who
// is speaking. See main.swift for the protocol.
// Until it is ready, or if it fails, the renderer falls back to Whisper for live words.

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const TRACKS = ['mixed', 'system', 'mic']
const MAX_FAILURES = 3
const MAX_BACKLOG_BYTES = 4 * 1024 * 1024
const COMPLETE = 16
const MAC_AUDIO = 32
const HEARD_TIMEOUT_MS = 500
// Preparing the models for the Neural Engine is silent and can take a minute the first time
const STALLED_MS = 180_000

/** What the live engine made of a complete phrase */
export interface Heard {
  text: string
  /** Seconds of actual speech */
  speech: number
}

let child: ChildProcess | null = null
let ready = false
let failures = 0
let target: WebContents | null = null
let loaded = 0
let stallTimer: NodeJS.Timeout | null = null
let onStatus: () => void = () => {}
const heard = new Map<number, { promise: Promise<Heard | null>; resolve: (h: Heard | null) => void }>()
const incomplete = new Set<number>()

function helperPath(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'live-text')
    : path.join(__dirname, '../native/live-text/build/live-text')
}

function send(channel: string, payload: unknown) {
  if (target && !target.isDestroyed()) target.send(channel, payload)
}

/** `loading` is false when ready, and also when unavailable, so recording is never blocked for good. */
export function liveTextStatus() {
  return { loading: child !== null && !ready, done: loaded }
}

export function onLiveTextStatus(callback: () => void) {
  onStatus = callback
}

function watchForStall(process: ChildProcess) {
  if (stallTimer) clearTimeout(stallTimer)
  stallTimer = setTimeout(() => {
    if (child !== process || ready) return
    recordEvent('live-text-stalled', undefined, 'error')
    process.kill()
  }, STALLED_MS)
}

function handleLine(line: string, started: number) {
  let message: Record<string, unknown>
  try {
    message = JSON.parse(line)
  } catch {
    return // libraries may print to stdout too
  }
  if (message.event === 'loading') {
    if (child) watchForStall(child)
    const done = typeof message.done === 'number' ? Math.floor(message.done * 100) / 100 : 0
    if (done > loaded) {
      loaded = done
      onStatus()
    }
  } else if (message.event === 'no-speakers') {
    logger.warn('Speaker model unavailable', message.message)
    recordEvent('speakers-failed', message.message, 'error')
  } else if (message.event === 'ready') {
    ready = true
    if (stallTimer) clearTimeout(stallTimer)
    onStatus()
    failures = 0
    recordEvent('live-text-ready', `${Date.now() - started} ms`)
    logger.info('Live text ready', { ms: Date.now() - started })
    send('live-text-ready', true)
  } else if (message.event === 'error') {
    logger.error('Live text failed', message.message)
    recordEvent('live-text-failed', message.message, 'error')
  } else if (typeof message.text === 'string' && typeof message.id === 'number' && typeof message.track === 'number') {
    if (typeof message.ms === 'number') recordDraft(message.ms)
    if (message.done === true) {
      heard.get(message.id)?.resolve({ text: message.text, speech: typeof message.speech === 'number' ? message.speech : 0 })
    }
    send('live-text', { source: TRACKS[message.track], id: message.id, text: message.text })
  } else if (Array.isArray(message.turns) && typeof message.recording === 'number' && typeof message.until === 'number') {
    const turns = message.turns.filter((t) => Array.isArray(t) && t.length === 3 && t.every((n) => typeof n === 'number'))
    send('live-speakers', { recording: message.recording, until: message.until, turns })
  }
}

/** Loads the model ahead of the first words. The first time ever, it is downloaded (about 800 MB). */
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
  loaded = 0
  watchForStall(spawned)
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
    for (const { resolve } of heard.values()) resolve(null)
    onStatus()
    recordEvent('live-text-ended', reason, 'error')
    logger.warn('Live text ended', { reason: String(reason) })
    send('live-text-ready', false)
  }
  spawned.on('error', onEnd)
  spawned.on('exit', onEnd)
}

function write(kind: number, id: number, samples: Float32Array): boolean {
  if (!child?.stdin || !ready || child.stdin.writableLength > MAX_BACKLOG_BYTES) return false
  const packet = Buffer.alloc(9 + samples.length * 2)
  packet[0] = kind
  packet.writeUInt32LE(id >>> 0, 1)
  packet.writeUInt32LE(samples.length * 2, 5)
  for (let i = 0; i < samples.length; i++) {
    packet.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 9 + i * 2)
  }
  child.stdin.write(packet)
  return true
}

/** Adds the newest sound of a phrase. A new id starts a new phrase; `complete` ends it. */
export function pushLiveText(source: unknown, id: unknown, samples: unknown, complete: unknown) {
  if (typeof id !== 'number' || !(samples instanceof Float32Array)) return
  const track = Math.max(0, TRACKS.indexOf(String(source)))
  if (complete !== true) {
    if (!write(track, id, samples)) incomplete.add(id)
    return
  }
  // A phrase with missing sound can't be judged
  if (!write(track + COMPLETE, id, samples) || incomplete.delete(id)) return
  let resolve: (h: Heard | null) => void = () => {}
  const promise = new Promise<Heard | null>((r) => { resolve = r })
  heard.set(id, { promise, resolve })
}

/** What the live engine heard in a complete phrase, or null when it can't tell. */
export async function phraseHeard(id: unknown): Promise<Heard | null> {
  const entry = typeof id === 'number' ? heard.get(id) : undefined
  if (!entry) return null
  const result = await Promise.race([
    entry.promise, new Promise<null>((r) => setTimeout(() => r(null), HEARD_TIMEOUT_MS)),
  ])
  heard.delete(id as number)
  return result
}

/** The Mac's audio without gaps, for telling speakers apart. */
export function pushMacAudio(recording: unknown, samples: unknown) {
  if (typeof recording === 'number' && samples instanceof Float32Array) write(MAC_AUDIO, recording, samples)
}

export function stopLiveText() {
  const old = child
  child = null
  ready = false
  old?.stdin?.end()
}
