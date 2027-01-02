import { app, type WebContents } from 'electron'
import { spawn, type ChildProcess } from 'child_process'
import { createHash, randomUUID } from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'
import {
  ANSWER_FORMAT, asksForPromises, cleanSummary, isEnglish, ownLines, parseAnswer, PROMISE_CONFIDENCE, PROMISE_SYSTEM,
  promisePrompt, questionPrompt, recentTranscript, saysYes, summaryPrompt, systemPrompt, type Answer,
} from './assistant-text.js'
import {
  cloudConfig, currentProvider, forgetKey, readCloudInput, saveCloud, settingsView, chooseLocal,
  type AssistantSettingsView, type Provider, type SettingsProblem,
} from './assistant-settings.js'
import { askCloud, summarizeCloud, CloudAnswerError, type CloudError } from './cloud-assistant.js'
import { recordEvent } from './diagnostics.js'
import { logger } from './logger.js'
import { freePort, SUPERVISOR } from './whisper-server.js'

// Answers the user's questions about the conversation with a small model (Gemma 4 E4B, or Qwen3.5 2B on Macs with little memory) that runs on
// this Mac through llama.cpp. Downloaded once when the user asks for it, then kept loaded.
// The user can choose Claude or OpenAI instead; the local model is then unloaded.

const __dirname = path.dirname(fileURLToPath(import.meta.url))
// Measured on 62 questions and 5 summaries: Gemma and Qwen3.5 4B answer about the same, but only Gemma keeps who
// does what, and when, right in summaries. Qwen3.5 2B invents agreements.
const LARGE = {
  file: 'gemma-4-E4B-it-Q4_K_M.gguf',
  url: 'https://huggingface.co/unsloth/gemma-4-E4B-it-GGUF/resolve/bfc15c382204943c3a8fff0c750b94ae2364d7a3/gemma-4-E4B-it-Q4_K_M.gguf',
  bytes: 4_977_171_584,
  sha256: '85a896a047553e842f25297ee5b031d64ff30147d9c4af17b1e4b394cd1fab87',
}
const SMALL = {
  file: 'Qwen3.5-2B-Q4_K_M.gguf',
  url: 'https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/resolve/f6d5376be1edb4d416d56da11e5397a961aca8ae/Qwen3.5-2B-Q4_K_M.gguf',
  bytes: 1_280_835_840,
  sha256: 'aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223',
}
type Model = typeof LARGE
// Gemma needs several GB of memory, next to the speech models and the call itself
const BEST = os.totalmem() > 15 * 1024 ** 3 ? LARGE : SMALL
const CONTEXT_TOKENS = 32_768
const START_TIMEOUT_MS = 90_000
// 80,000 characters read from scratch take 26 s on an M3 Max, and longer on other Macs
const ANSWER_TIMEOUT_MS = 180_000
const SUMMARY_TIMEOUT_MS = 240_000
// Reading new lines now and then keeps answers quick in long conversations
const CATCH_UP_CHARS = 4000

export interface AssistantStatus {
  state: 'unsupported' | 'missing' | 'downloading' | 'loading' | 'ready' | 'failed'
  /** Share downloaded, 0 to 1 */
  done: number
  provider: Provider
  /** Size of the recommended model */
  downloadGb: number
  /** A better model than the one in use: not downloaded yet, or the share downloaded so far */
  upgrade: 'available' | number | null
}

export type SummaryError = CloudError | 'no-model'

/** Of the local model */
let status: Pick<AssistantStatus, 'state' | 'done'> = { state: 'unsupported', done: 0 }
let upgrade: AssistantStatus['upgrade'] = null
let loaded: Model | null = null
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
const modelPath = (model: Model) => path.join(app.getPath('userData'), 'assistant-models', model.file)
/** Set when the best model didn't run here and the small one took over, until the app restarts */
let bestFailed = false
/** The best model on disk. People who downloaded the small one keep it until they choose the other. */
const installed = (): Model | null =>
  (bestFailed ? [SMALL] : [BEST, SMALL]).find(m => fs.existsSync(modelPath(m))) ?? null

const supported = () => process.platform === 'darwin' && process.arch === 'arm64' && fs.existsSync(serverPath())

function shownStatus(): AssistantStatus {
  const provider = currentProvider()
  const downloadGb = Math.round(BEST.bytes / 1e8) / 10
  return provider === 'local'
    ? { ...status, provider, downloadGb, upgrade }
    : { state: 'ready', done: 0, provider, downloadGb, upgrade: null }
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
  if (installed()) void start()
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
  // A failed start can also mean a model that is there but broken or too big, so it is only tried again
  if (status.state === 'missing' || status.state === 'failed') {
    if (installed()) return start()
    if (await fetchModel(BEST, done => setStatus('downloading', done))) await start()
    else setStatus('failed')
    return
  }
  if (status.state !== 'ready' || upgrade !== 'available') return
  // The model in use keeps answering meanwhile
  const showUpgrade = (now: typeof upgrade) => { if (upgrade !== now) { upgrade = now; sendStatus() } }
  if (!await fetchModel(BEST, showUpgrade)) return showUpgrade('available')
  upgrade = null
  if (currentProvider() === 'local') {
    stopAssistant()
    await start()
    // Kept if the better one doesn't run here
    if (server === null || loaded !== BEST) return
  }
  await fs.promises.rm(modelPath(SMALL), { force: true }).catch(() => { /* only takes space */ })
}

async function fetchModel(model: Model, onProgress: (done: number) => void): Promise<boolean> {
  const partial = `${modelPath(model)}.download`
  onProgress(0)
  try {
    await fs.promises.mkdir(path.dirname(partial), { recursive: true })
    let have = await fs.promises.stat(partial).then(s => s.size, () => 0)
    if (have > model.bytes) { await fs.promises.rm(partial); have = 0 }
    if (have < model.bytes) {
      const res = await fetch(model.url, have > 0 ? { headers: { range: `bytes=${have}-` } } : {})
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
      if (res.status !== 206) have = 0
      const file = await fs.promises.open(partial, have > 0 ? 'a' : 'w')
      try {
        for await (const chunk of res.body) {
          await file.write(chunk)
          have += chunk.length
          onProgress(Math.floor(have / model.bytes * 100) / 100)
        }
      } finally {
        await file.close()
      }
    }
    const hash = createHash('sha256')
    for await (const chunk of fs.createReadStream(partial)) hash.update(chunk)
    if (hash.digest('hex') !== model.sha256) {
      await fs.promises.rm(partial)
      throw new Error('Checksum mismatch')
    }
    await fs.promises.rename(partial, modelPath(model))
    recordEvent('assistant-downloaded', model === LARGE ? 'Gemma 4 E4B' : 'Qwen3.5 2B')
    return true
  } catch (err) {
    logger.warn('Assistant download failed', err)
    recordEvent('assistant-download-failed', err, 'error')
    return false
  }
}

async function start(): Promise<void> {
  if (child) return
  if (currentProvider() !== 'local') return setStatus('missing')
  const model = installed()
  if (!model) return setStatus('missing')
  setStatus('loading')
  const started = Date.now()
  const key = randomUUID()
  let spawned: ChildProcess | null = null
  const fail = () => {
    if (model !== SMALL && !server && fs.existsSync(modelPath(SMALL))) {
      bestFailed = true
      void start()
    } else setStatus('failed')
  }
  try {
    const port = await freePort()
    if (child) return
    if (currentProvider() !== 'local') return setStatus('missing')
    spawned = spawn('/bin/sh', [
      '-c', SUPERVISOR, 'sh', serverPath(),
      '-m', modelPath(model), '--host', '127.0.0.1', '--port', String(port),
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
      recordEvent('assistant-ended', reason, 'error')
      fail()
      server = null
    }
    mine.on('error', onEnd)
    mine.on('exit', onEnd)
    const url = `http://127.0.0.1:${port}`
    while (child === mine) {
      if (Date.now() - started > START_TIMEOUT_MS) throw new Error('Assistant start timed out')
      const ok = await fetch(`${url}/health`, { signal: AbortSignal.timeout(1000) }).then(r => r.ok, () => false)
      if (ok) {
        server = { url, key }
        loaded = model
        promised.clear()
        if (typeof upgrade !== 'number') upgrade = model === BEST || bestFailed ? null : 'available'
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
    fail()
  }
}

async function complete(system: string, user: string, options: Record<string, unknown>, signal: AbortSignal, timeout = ANSWER_TIMEOUT_MS) {
  if (!server) throw new Error('Assistant not ready')
  const res = await fetch(`${server.url}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${server.key}` },
    body: JSON.stringify({
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      temperature: 0, cache_prompt: true, chat_template_kwargs: { enable_thinking: false }, ...options,
    }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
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
    promised.set(line, saysYes(first, loaded === LARGE ? PROMISE_CONFIDENCE.large : PROMISE_CONFIDENCE.small))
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

const OLLAMA = 'http://127.0.0.1:11434'
// About 13,000 tokens: Ollama's models vary, and so does the memory they get
const OLLAMA_CHARS = 40_000

async function summarizeOllama(model: string, transcript: string, signal: AbortSignal): Promise<string | null> {
  const tags = await fetch(`${OLLAMA}/api/tags`, { signal: AbortSignal.timeout(3000) })
    .then(r => r.json() as Promise<{ models?: Array<{ name?: string }> }>).catch(() => null)
  if (!tags?.models?.some(m => m.name === model || m.name === `${model}:latest`)) return null
  const res = await fetch(`${OLLAMA}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      model, stream: false, think: false, options: { temperature: 0, num_ctx: 16_384, num_predict: 1200 },
      messages: [
        { role: 'system', content: systemPrompt(recentTranscript(transcript, OLLAMA_CHARS)) },
        { role: 'user', content: summaryPrompt(transcript) },
      ],
    }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(SUMMARY_TIMEOUT_MS)]),
  })
  if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`)
  const body = await res.json() as { message?: { content?: unknown } }
  return typeof body.message?.content === 'string' ? body.message.content : ''
}

/** Writes a summary with the API the user chose, Gemma on this Mac, or else Ollama. Null when replaced by another request. */
export async function summarize(transcript: unknown, ollamaModel: string): Promise<{ text: string } | { error: SummaryError } | null> {
  if (typeof transcript !== 'string' || !transcript.trim()) return null
  current?.abort()
  const control = current = new AbortController()
  asking = true
  const started = Date.now()
  try {
    const cloud = cloudConfig()
    let raw: string | null
    if (cloud) raw = await summarizeCloud(cloud, transcript, control.signal)
    // The 2B model invents agreements, so it never writes summaries
    else if (server && loaded === LARGE) {
      raw = (await complete(systemPrompt(transcript), summaryPrompt(transcript), { max_tokens: 1200 }, control.signal, SUMMARY_TIMEOUT_MS)).text
      readChars = transcript.length
      readStart = transcript.slice(0, 200)
    } else raw = await summarizeOllama(ollamaModel, transcript, control.signal)
    if (control.signal.aborted) return null
    if (raw === null) return { error: 'no-model' }
    const text = cleanSummary(raw)
    if (!text) return { error: 'failed' }
    logger.info('Summary written', { ms: Date.now() - started, chars: transcript.length })
    recordEvent('assistant-summary', `${Date.now() - started} ms`)
    return { text }
  } catch (err) {
    if (control.signal.aborted) return null
    const code = err instanceof CloudAnswerError ? err.code : 'failed'
    logger.warn('Summary failed')
    recordEvent('assistant-summary-failed', code, 'error')
    return { error: code }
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
