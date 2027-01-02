import { app } from 'electron'
import { randomUUID } from 'crypto'
import { logger, recentLog } from './logger.js'
import { getHardware, getSamples, takeSample } from './performance-samples.js'

// Diagnostics sent automatically unless the user turns it off. Everything here is listed explicitly rather than
// taken from the log: never add audio, transcript text, questions, answers or file paths.

const REPORT_URL = (!app.isPackaged && process.env.REPORT_URL) || 'https://helper.allanpinheiro.com/api/reports'
const MAX_PHRASES = 200
const MAX_EVENTS = 100

export interface PhraseStats {
  source: string
  /** Length of the audio */
  seconds: number
  /** Time spent queued behind other phrases */
  waitedMs: number
  /** Time to transcribe */
  ms: number
  engine: 'server' | 'cli'
  language: string | null
  empty: boolean
}

interface Event {
  atMs: number
  level: 'info' | 'error'
  name: string
  detail?: string
}

const launchId = randomUUID().slice(0, 8)
const launchedAt = Date.now()
const phrases: Array<PhraseStats & { atMs: number }> = []
const events: Event[] = []

/** How long each live update took, newest last */
const draftMs: number[] = []

export function recordDraft(ms: number) {
  draftMs.push(ms)
  if (draftMs.length > MAX_PHRASES) draftMs.shift()
}

export function recordPhrase(stats: PhraseStats) {
  phraseCount++
  lastPhraseAt = Date.now()
  firstPhraseAt ||= lastPhraseAt
  phrases.push({ atMs: Date.now() - launchedAt, ...stats })
  if (phrases.length > MAX_PHRASES) phrases.shift()
}

/** Removes the account name and folder names that error messages can contain. */
export function withoutPaths(text: string): string {
  return text.replace(/(file:\/\/)?(\/|[A-Za-z]:\\)(Users|home|private|var|tmp|Applications|Volumes)\b[^\n:"')]*/g, '<path>').slice(0, 300)
}

/**
 * Error messages can quote what was being transcribed (whisper-cli output, JSON parse errors),
 * so only known wording is kept.
 */
export function errorLabel(err: Error): string {
  const known = /whisper-(server|cli) (HTTP \d+|failed to start|start timed out|exited with code \d+|executable not found)/.exec(err.message)
  if (known) return known[0]
  const code = (err as NodeJS.ErrnoException).code
  return typeof code === 'string' && /^[A-Z_]+$/.test(code) ? code : err.name
}

// Text fields known not to hold speech, names or paths
const SAFE_TEXT = ['event', 'source', 'language', 'model', 'platform', 'engine', 'stalled']

/** Keeps numbers, flags and a few known fields. Other text is left out, as it could be speech. */
export function cleanLogData(data: unknown): unknown {
  if (data instanceof Error) return errorLabel(data)
  if (typeof data === 'number' || typeof data === 'boolean') return data
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return undefined
  const kept = Object.entries(data).filter(([key, value]) =>
    typeof value === 'number' || typeof value === 'boolean'
    || (typeof value === 'string' && SAFE_TEXT.includes(key)))
  return kept.length > 0
    ? Object.fromEntries(kept.map(([k, v]) => [k, typeof v === 'string' ? v.slice(0, 40) : v]))
    : undefined
}

const cleanLog = () => recentLog.map(({ at, level, message, data }) => ({
  atMs: at - launchedAt,
  level,
  // Quoted parts can be device names, such as "Ana's AirPods"
  message: withoutPaths(message.replace(/"[^"]*"/g, '"…"')),
  data: cleanLogData(data),
}))

export function recordEvent(name: string, detail?: unknown, level: Event['level'] = 'info') {
  const text = detail instanceof Error ? errorLabel(detail) : detail === undefined ? undefined : String(detail)
  events.push({ atMs: Date.now() - launchedAt, level, name, ...(text ? { detail: withoutPaths(text) } : {}) })
  if (events.length > MAX_EVENTS) events.shift()
}

export async function buildReport() {
  const [system, now] = await Promise.all([getHardware(), takeSample()])
  return {
    schema: 1,
    launchId,
    uptimeSeconds: Math.round((Date.now() - launchedAt) / 1000),
    app: { version: app.getVersion(), packaged: app.isPackaged },
    system,
    phrases,
    draftMs,
    samples: [...getSamples(), now].map(({ at, ...sample }) => ({ atMs: at - launchedAt, ...sample })),
    events,
    logs: cleanLog(),
  }
}

async function sendReport(timeoutMs = 15_000): Promise<boolean> {
  try {
    const res = await fetch(REPORT_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(await buildReport()),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!res.ok) throw new Error(`Report server HTTP ${res.status}`)
    logger.info('Report sent')
    return true
  } catch (err) {
    logger.warn('Sending report failed', err)
    return false
  }
}

// Reports go out by themselves: soon after speech starts, every few minutes, once it goes quiet
// and when the app quits. Each one replaces the previous one from the same launch.
const CHECK_EVERY_MS = 10_000
const FIRST_AFTER_MS = 30_000
const SEND_EVERY_MS = 5 * 60_000
const QUIET_MS = 15_000
const RETRY_AFTER_MS = 60_000
const QUIT_TIMEOUT_MS = 2000

let timer: NodeJS.Timeout | null = null
let phraseCount = 0
let firstPhraseAt = 0
let lastPhraseAt = 0
let sentCount = 0
let sentAt = 0
let nextTryAt = 0
let sending = false

export function isReportDue(now: number): boolean {
  if (phraseCount === sentCount || now < nextTryAt) return false
  if (now - lastPhraseAt >= QUIET_MS) return true
  return now - (sentAt || firstPhraseAt) >= (sentAt ? SEND_EVERY_MS : FIRST_AFTER_MS)
}

async function sendIfDue() {
  if (sending || !isReportDue(Date.now())) return
  sending = true
  const count = phraseCount
  if (await sendReport()) {
    sentCount = count
    sentAt = Date.now()
  } else {
    nextTryAt = Date.now() + RETRY_AFTER_MS
  }
  sending = false
}

export function setAutoReport(on: boolean) {
  if (timer) clearInterval(timer)
  timer = on ? setInterval(() => { void sendIfDue() }, CHECK_EVERY_MS) : null
}

/** Null when there is nothing new to send, so quitting isn't held up. */
export function sendFinalReport(): Promise<unknown> | null {
  if (!timer || phraseCount === sentCount) return null
  setAutoReport(false)
  return sendReport(QUIT_TIMEOUT_MS)
}
