import { app, type WebContents } from 'electron'
import { spawn, type ChildProcess } from 'child_process'
import { createHash, randomUUID } from 'crypto'
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import {
  ANSWER_FORMAT, asksForPromises, isEnglish, ownLines, parseAnswer, PROMISE_SYSTEM, promisePrompt,
  questionPrompt, saysYes, systemPrompt, type Answer,
} from './assistant-text.js'
import {
  cloudConfig, currentProvider, forgetKey, readCloudInput, saveCloud, settingsView, chooseLocal,
  type AssistantSettingsView, type Provider, type SettingsProblem,
} from './assistant-settings.js'
import { askCloud, CloudAnswerError, type CloudError } from './cloud-assistant.js'
import { recordEvent } from './diagnostics.js'
import { logger } from './logger.js'
import { freePort, SUPERVISOR } from './whisper-server.js'

// Answers the user's questions about the conversation with a small model (Qwen3.5 2B) that runs on
// this Mac through llama.cpp. Downloaded once when the user asks for it, then kept loaded.
// The user can choose Claude or OpenAI instead; the local model is then unloaded.

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const MODEL = {
  file: 'Qwen3.5-2B-Q4_K_M.gguf',
  url: 'https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/resolve/f6d5376be1edb4d416d56da11e5397a961aca8ae/Qwen3.5-2B-Q4_K_M.gguf',
  bytes: 1_280_835_840,
  sha256: 'aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223',
}
const CONTEXT_TOKENS = 32_768
const START_TIMEOUT_MS = 90_000
const ANSWER_TIMEOUT_MS = 90_000
// Reading new lines now and then keeps answers quick in long conversations
const CATCH_UP_CHARS = 4000

export interface AssistantStatus {
  state: 'unsupported' | 'missing' | 'downloading' | 'loading' | 'ready' | 'failed'
  /** Share downloaded, 0 to 1 */
  done: number
  provider: Provider
}

/** Of the local model */
let status: Omit<AssistantStatus, 'provider'> = { state: 'unsupported', done: 0 }
let target: WebContents | null = null
let child: ChildProcess | null = null
let server: { url: string; key: string } | null = null
let current: AbortController | null = null
let asking = false
let readChars = 0
let readStart = ''

const serverPath = () => app.isPackaged
  ? path.join(process.resourcesPath, 'assistant', 'llama-server')
  : path.join(__dirname, '../native/assistant/build/llama-server')
const modelPath = () => path.join(app.getPath('userData'), 'assistant-models', MODEL.file)

const supported = () => process.platform === 'darwin' && process.arch === 'arm64' && fs.existsSync(serverPath())

function shownStatus(): AssistantStatus {
  const provider = currentProvider()
  return provider === 'local' ? { ...status, provider } : { state: 'ready', done: 0, provider }
}

function sendStatus() {
  if (target && !target.isDestroyed()) target.send('assistant-status', shownStatus())
}

function setStatus(state: AssistantStatus['state'], done = 0) {
  if (status.state === state && status.done === done) return
  status = { state, done }
  sendStatus()
}

/** Loads the model if it has been downloaded. */
export function prepareAssistant(webContents: WebContents): AssistantStatus {
  target = webContents
  if (currentProvider() === 'local') prepareLocal()
  return shownStatus()
}

function prepareLocal() {
  if (status.state === 'downloading' || child || !supported()) return
  if (fs.existsSync(modelPath())) void start()
  else setStatus('missing')
}

export const assistantSettings = (): AssistantSettingsView => settingsView(supported())

function providerChanged() {
  current?.abort()
  if (currentProvider() === 'local') {
    prepareLocal()
  } else {
    // Frees about 2 GB
    stopAssistant()
    if (status.state !== 'downloading' && status.state !== 'unsupported') setStatus('missing')
  }
  sendStatus()
  recordEvent('assistant-provider', currentProvider())
}

// Made up, so that testing a key never sends the user's conversation
const TEST_TALK = 'Person 1: The meeting is on Friday.'

/** Tries the key before saving it. Returns what is wrong, or null. */
export async function saveAssistantSettings(input: unknown): Promise<SettingsProblem | CloudError | null> {
  if ((input as { provider?: unknown } | null)?.provider === 'local') {
    chooseLocal()
    providerChanged()
    return null
  }
  const config = readCloudInput(input)
  if (typeof config === 'string') return config
  try {
    await askCloud(config, TEST_TALK, 'When is the meeting?', new AbortController().signal)
  } catch (err) {
    return err instanceof CloudAnswerError ? err.code : 'failed'
  }
  const problem = saveCloud(config)
  if (!problem) providerChanged()
  return problem
}

export function forgetAssistantKey(provider: unknown): AssistantSettingsView {
  const before = currentProvider()
  forgetKey(provider)
  if (currentProvider() !== before) providerChanged()
  return assistantSettings()
}

export async function downloadAssistant(): Promise<void> {
  if (status.state !== 'missing' && status.state !== 'failed') return
  if (fs.existsSync(modelPath())) return start()
  const partial = `${modelPath()}.download`
  setStatus('downloading')
  try {
    await fs.promises.mkdir(path.dirname(partial), { recursive: true })
    let have = await fs.promises.stat(partial).then(s => s.size, () => 0)
    if (have > MODEL.bytes) { await fs.promises.rm(partial); have = 0 }
    if (have < MODEL.bytes) {
      const res = await fetch(MODEL.url, have > 0 ? { headers: { range: `bytes=${have}-` } } : {})
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
      if (res.status !== 206) have = 0
      const file = await fs.promises.open(partial, have > 0 ? 'a' : 'w')
      try {
        for await (const chunk of res.body) {
          await file.write(chunk)
          have += chunk.length
          setStatus('downloading', Math.floor(have / MODEL.bytes * 100) / 100)
        }
      } finally {
        await file.close()
      }
    }
    const hash = createHash('sha256')
    for await (const chunk of fs.createReadStream(partial)) hash.update(chunk)
    if (hash.digest('hex') !== MODEL.sha256) {
      await fs.promises.rm(partial)
      throw new Error('Checksum mismatch')
    }
    await fs.promises.rename(partial, modelPath())
    recordEvent('assistant-downloaded')
  } catch (err) {
    logger.warn('Assistant download failed', err)
    recordEvent('assistant-download-failed', err, 'error')
    setStatus('failed')
    return
  }
  await start()
}

async function start(): Promise<void> {
  if (child) return
  if (currentProvider() !== 'local') return setStatus('missing')
  setStatus('loading')
  const started = Date.now()
  const key = randomUUID()
  let spawned: ChildProcess | null = null
  try {
    const port = await freePort()
    if (child) return
    if (currentProvider() !== 'local') return setStatus('missing')
    spawned = spawn('/bin/sh', [
      '-c', SUPERVISOR, 'sh', serverPath(),
      '-m', modelPath(), '--host', '127.0.0.1', '--port', String(port),
      '-c', String(CONTEXT_TOKENS), '-np', '1', '-ngl', '99', '--jinja', '--reasoning-budget', '0', '--no-webui',
      // Small caches: this shares 16 GB with the speech models and the call itself
      '--cache-ram', '0', '--ctx-checkpoints', '4', '-ub', '256',
    ], { stdio: ['pipe', 'ignore', 'ignore'], env: { ...process.env, LLAMA_API_KEY: key } })
    child = spawned
    const mine = spawned
    mine.stdin?.on('error', () => { /* already gone */ })
    const onEnd = (reason: unknown) => {
      if (child !== mine) return
      child = null
      server = null
      recordEvent('assistant-ended', reason, 'error')
      setStatus('failed')
    }
    mine.on('error', onEnd)
    mine.on('exit', onEnd)
    const url = `http://127.0.0.1:${port}`
    while (child === mine) {
      if (Date.now() - started > START_TIMEOUT_MS) throw new Error('Assistant start timed out')
      const ok = await fetch(`${url}/health`, { signal: AbortSignal.timeout(1000) }).then(r => r.ok, () => false)
      if (ok) {
        server = { url, key }
        readChars = 0
        recordEvent('assistant-ready', `${Date.now() - started} ms`)
        logger.info('Assistant ready', { ms: Date.now() - started })
        setStatus('ready')
        return
      }
      await new Promise(r => setTimeout(r, 150))
    }
  } catch (err) {
    logger.warn('Assistant failed to start', err)
    if (child === spawned) child = null
    spawned?.stdin?.end()
    setStatus('failed')
  }
}

async function complete(system: string, user: string, options: Record<string, unknown>, signal: AbortSignal) {
  if (!server) throw new Error('Assistant not ready')
  const res = await fetch(`${server.url}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${server.key}` },
    body: JSON.stringify({
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      temperature: 0, cache_prompt: true, chat_template_kwargs: { enable_thinking: false }, ...options,
    }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(ANSWER_TIMEOUT_MS)]),
  })
  if (!res.ok) throw new Error(`Assistant HTTP ${res.status}`)
  const body = await res.json() as {
    choices?: Array<{ message?: { content?: unknown }; logprobs?: { content?: Array<{ top_logprobs?: unknown }> } }>
  }
  const choice = body.choices?.[0]
  const content = choice?.message?.content
  return { text: typeof content === 'string' ? content : '', first: choice?.logprobs?.content?.[0]?.top_logprobs }
}

async function chat(transcript: string, question: string, options: Record<string, unknown>, signal: AbortSignal) {
  const { text } = await complete(systemPrompt(transcript), question, options, signal)
  readChars = transcript.length
  readStart = transcript.slice(0, 200)
  return text
}

// Lines already judged, so asking again is instant
const promised = new Map<string, boolean>()
const MAX_OWN_LINES = 200

async function findPromises(transcript: string, signal: AbortSignal): Promise<Answer> {
  const lines = [...new Set(ownLines(transcript))].slice(-MAX_OWN_LINES)
  for (const line of promised.keys()) if (!lines.includes(line)) promised.delete(line)
  for (const line of lines) {
    if (promised.has(line)) continue
    const { first } = await complete(PROMISE_SYSTEM, promisePrompt(line), { max_tokens: 1, logprobs: true, top_logprobs: 10 }, signal)
    promised.set(line, saysYes(first))
    readChars = 0 // the transcript has to be read again
  }
  return { kind: 'promises', text: '', quotes: lines.filter((line) => promised.get(line)) }
}

/** Answers a question about the conversation. A new question replaces one still being answered. */
export async function askAssistant(question: unknown, transcript: unknown): Promise<Answer | { error: CloudError } | null> {
  if (typeof question !== 'string' || !question.trim() || typeof transcript !== 'string') return null
  current?.abort()
  const control = current = new AbortController()
  asking = true
  const started = Date.now()
  const text = question.trim().slice(0, 1000)
  try {
    const cloud = cloudConfig()
    if (cloud) {
      const answer = await askCloud(cloud, transcript, text, control.signal)
      logger.info('Question answered', { ms: Date.now() - started, chars: transcript.length, quotes: answer.quotes.length })
      recordEvent(`assistant-answer-${cloud.provider}`, `${Date.now() - started} ms`)
      return control.signal.aborted ? null : answer
    }
    if (asksForPromises(text)) {
      const promises = await findPromises(transcript, control.signal)
      logger.info('Promises listed', { ms: Date.now() - started, found: promises.quotes.length })
      recordEvent('assistant-promises', `${Date.now() - started} ms`)
      return promises
    }
    const raw = await chat(transcript, questionPrompt(text), { max_tokens: 700, response_format: ANSWER_FORMAT }, control.signal)
    let answer = parseAnswer(raw, transcript)
    if (!answer) {
      const plain = await chat(transcript, `${text}\n${isEnglish(text) ? 'Answer briefly, in English.' : 'Responda em poucas palavras, em português.'}`, { max_tokens: 300 }, control.signal)
      answer = plain.trim() ? { kind: 'answer', text: plain.trim(), quotes: [] } : null
    }
    logger.info('Question answered', { ms: Date.now() - started, chars: transcript.length, quotes: answer?.quotes.length ?? 0 })
    recordEvent('assistant-answer', `${Date.now() - started} ms`)
    return answer
  } catch (err) {
    if (!control.signal.aborted && err instanceof CloudAnswerError) {
      logger.warn('Cloud answer failed')
      recordEvent('assistant-cloud-failed', err.code, 'error')
      return { error: err.code }
    }
    if (!control.signal.aborted) {
      logger.warn('Question failed', err)
      recordEvent('assistant-answer-failed', err, 'error')
    }
    return null
  } finally {
    if (current === control) { current = null; asking = false }
  }
}

/** Reads what was said since the last time, when nothing else is going on. */
export function catchUpAssistant(transcript: unknown) {
  if (!server || asking || current || typeof transcript !== 'string') return
  const sameStart = transcript.startsWith(readStart)
  if (sameStart && transcript.length - readChars < CATCH_UP_CHARS) return
  if (!sameStart && transcript.length < CATCH_UP_CHARS) return
  const control = current = new AbortController()
  chat(transcript, '.', { max_tokens: 1 }, control.signal)
    .catch(() => { /* only a head start */ })
    .finally(() => { if (current === control) current = null })
}

export function stopAssistant() {
  const old = child
  child = null
  server = null
  current?.abort()
  old?.stdin?.end()
}
