import { app, type WebContents } from 'electron'
import { spawn, type ChildProcess } from 'child_process'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { recordEvent } from './diagnostics.js'
import { logger } from './logger.js'

// Runs native/audio-helper (macOS) or linux-audio-helper, which capture system audio and the built-in mic
// without any audio driver.
// See main.swift for the stdout protocol.

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const MAX_FRAME_BYTES = 1024 * 1024
const BATCH_BYTES = 3200 // 100 ms of 16 kHz Int16 mono
const STALL_MS = 5000
const MAX_STALL_RESTARTS = 3

type Source = 'system' | 'mic'

export interface NativeAudioStatus {
  system: boolean
  mic: boolean
  errors: Partial<Record<Source, string>>
}

interface Session {
  child: ChildProcess
  target: WebContents
  status: NativeAudioStatus
  lastFrameAt: Record<Source, number>
  pending: Record<Source, Buffer[]>
  stallRestarts: number
  watchdog: ReturnType<typeof setInterval>
  settle: () => void
}

let current: Session | null = null

function helperPath(): string {
  // Lets tests feed recorded files instead of live audio
  if (!app.isPackaged && process.env.AUDIO_HELPER_PATH) return process.env.AUDIO_HELPER_PATH
  return app.isPackaged
    ? path.join(process.resourcesPath, 'audio-helper')
    : path.join(__dirname, '../native/audio-helper/build/audio-helper')
}

const hasCommand = (name: string) =>
  (process.env.PATH ?? '').split(path.delimiter).some((dir) => dir !== '' && fs.existsSync(path.join(dir, name)))

function spawnHelper(): ChildProcess {
  const stdio: ['pipe', 'pipe', 'pipe'] = ['pipe', 'pipe', 'pipe']
  if (process.platform !== 'linux') return spawn(helperPath(), [], { stdio })
  return spawn(process.execPath, [path.join(__dirname, 'linux-audio-helper.js')], {
    stdio, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  })
}

export function isNativeAudioAvailable(): boolean {
  if (process.platform === 'linux') return hasCommand('parec') && hasCommand('pactl')
  if (process.platform !== 'darwin') return false
  const [major, minor = 0] = process.getSystemVersion().split('.').map(Number)
  return (major > 14 || (major === 14 && minor >= 2)) && fs.existsSync(helperPath())
}

function emit(session: Session, channel: string, payload: unknown) {
  if (session === current && !session.target.isDestroyed()) session.target.send(channel, payload)
}

function handleAudio(session: Session, source: Source, pcm: Buffer) {
  session.lastFrameAt[source] = Date.now()
  const pending = session.pending[source]
  pending.push(pcm)
  if (pending.reduce((n, b) => n + b.length, 0) < BATCH_BYTES) return
  session.pending[source] = []
  emit(session, 'native-audio-frame', { source, pcm: new Uint8Array(Buffer.concat(pending)) })
}

function handleEvent(session: Session, raw: string) {
  let e: { event?: string; source?: Source; message?: string; sampleRate?: number; status?: number }
  try { e = JSON.parse(raw) } catch { return }
  logger.info('Audio helper', e)
  recordEvent(
    `audio-${e.event}`,
    [e.source, e.message, e.sampleRate, e.status].filter(v => v !== undefined).join(' ') || undefined,
    e.event === 'error' ? 'error' : 'info',
  )
  const { status } = session
  if (e.event === 'system-started' || e.event === 'mic-started') {
    const source: Source = e.event === 'mic-started' ? 'mic' : 'system'
    status[source] = true
    delete status.errors[source]
    session.lastFrameAt[source] = Date.now()
  } else if (e.event === 'error' && (e.source === 'system' || e.source === 'mic')) {
    status[e.source] = false
    status.errors[e.source] = e.message ?? 'unknown error'
  } else if (e.event === 'ready') {
    session.settle()
  } else {
    return
  }
  emit(session, 'native-audio-status', status)
}

// Resolves once both sources were attempted, which can wait on macOS permission prompts.
export function startNativeAudio(target: WebContents, stallRestarts = 0): Promise<NativeAudioStatus> {
  stopNativeAudio()
  return new Promise(resolve => {
    const child = spawnHelper()
    const now = Date.now()
    const status: NativeAudioStatus = { system: false, mic: false, errors: {} }
    const session: Session = {
      child, target, status, stallRestarts,
      lastFrameAt: { system: now, mic: now },
      pending: { system: [], mic: [] },
      watchdog: setInterval(() => checkStall(session), 1000),
      settle: () => resolve(status),
    }
    current = session

    let buffer = Buffer.alloc(0)
    child.stdout?.on('data', (data: Buffer) => {
      buffer = Buffer.concat([buffer, data])
      while (buffer.length >= 5) {
        const length = buffer.readUInt32LE(1)
        if (length > MAX_FRAME_BYTES) {
          logger.error('Audio helper sent an invalid frame', { length })
          child.kill()
          return
        }
        if (buffer.length < 5 + length) break
        const type = String.fromCharCode(buffer[0])
        const payload = buffer.subarray(5, 5 + length)
        buffer = buffer.subarray(5 + length)
        if (type === 's') handleAudio(session, 'system', payload)
        else if (type === 'm') handleAudio(session, 'mic', payload)
        else if (type === 'j') handleEvent(session, payload.toString())
      }
    })
    child.stderr?.on('data', (d: Buffer) => logger.warn('Audio helper stderr', d.toString().slice(0, 500)))
    child.stdin?.on('error', () => { /* helper already gone */ })

    const ended = (reason: string) => {
      clearInterval(session.watchdog)
      if (session === current) {
        logger.error('Audio helper ended', reason)
        recordEvent('audio-helper-ended', reason, 'error')
        session.status.system = false
        session.status.mic = false
        session.status.errors.system ??= reason
        emit(session, 'native-audio-status', session.status)
        current = null
      }
      session.settle()
    }
    child.on('error', err => ended(err.message))
    child.on('exit', code => ended(`audio helper stopped (${code ?? 'killed'})`))
  })
}

// Both sources deliver frames continuously, silence included, so a gap means capture died
// (sleep, a driver hiccup, a device that vanished).
function checkStall(session: Session) {
  if (session !== current) return
  const now = Date.now()
  const stalled = (['system', 'mic'] as const).find(
    s => session.status[s] && now - session.lastFrameAt[s] > STALL_MS)
  if (!stalled) return
  if (session.stallRestarts >= MAX_STALL_RESTARTS) {
    session.status[stalled] = false
    session.status.errors[stalled] = 'no audio received'
    emit(session, 'native-audio-status', session.status)
    return
  }
  recordEvent('audio-stalled', stalled, 'error')
  logger.warn('Audio stalled, restarting helper', { stalled, attempt: session.stallRestarts + 1 })
  void startNativeAudio(session.target, session.stallRestarts + 1)
}

export function stopNativeAudio() {
  const session = current
  if (!session) return
  current = null
  clearInterval(session.watchdog)
  session.settle()
  session.child.stdin?.end()
  const force = setTimeout(() => session.child.kill('SIGKILL'), 2000)
  session.child.once('exit', () => clearTimeout(force))
}

// Something audible for the setup check to capture.
export function playTestSound() {
  const child = spawn('/usr/bin/afplay', ['-v', '0.05', '/System/Library/Sounds/Glass.aiff'], { stdio: 'ignore' })
  child.on('error', err => logger.warn('Test sound failed', err))
}
