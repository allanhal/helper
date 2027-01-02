import Anthropic from '@anthropic-ai/sdk'
import { cloudQuestion, cloudSummary, parseAnswer, recentTranscript, CONTEXT, type Answer } from './assistant-text.js'

// Answers questions through Claude or OpenAI (or a service compatible with OpenAI), with the
// user's own key. Only used when the user turns it on, and only when they ask something.

export type CloudProvider = 'claude' | 'openai'
export type CloudError = 'key' | 'credit' | 'limit' | 'model' | 'offline' | 'rejected' | 'failed'

export interface CloudConfig {
  provider: CloudProvider
  endpoint: string
  model: string
  key: string
}

export const CLOUD_DEFAULTS: Record<CloudProvider, { endpoint: string; model: string }> = {
  claude: { endpoint: 'https://api.anthropic.com', model: 'claude-haiku-5-5' },
  openai: { endpoint: 'https://api.openai.com/v1', model: 'gpt-6-luna' },
}

const TIMEOUT_MS = 60_000
// Includes the thinking done before the answer
const MAX_TOKENS = 4000
// Under 100,000 tokens, where Claude Haiku gets more expensive
const MAX_TRANSCRIPT_CHARS = 240_000
const CACHE_STEP_CHARS = 16_000

const ANSWER_SCHEMA = {
  type: 'object',
  properties: {
    quotes: { type: 'array', items: { type: 'string' } },
    answer: { type: 'string' },
  },
  required: ['quotes', 'answer'],
  additionalProperties: false,
}

export class CloudAnswerError extends Error {
  readonly code: CloudError
  constructor(code: CloudError) {
    super(`Cloud answer failed: ${code}`)
    this.code = code
  }
}

export const isLocalHost = (url: URL) => ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)

/** The address without the parts added to each request, or null if the key would not be safe there. */
export function cleanEndpoint(provider: CloudProvider, value: string): string | null {
  let url: URL
  try { url = new URL(value.trim()) } catch { return null }
  if (url.username || url.password || url.search || url.hash) return null
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocalHost(url))) return null
  const path = url.pathname.replace(/\/+$/, '')
    .replace(provider === 'claude' ? /\/v1(\/messages)?$/ : /\/chat\/completions$/, '')
  return url.origin + path
}

export function errorCode(status: number | undefined, message: string): CloudError {
  if (status === undefined) return 'offline'
  if (status === 402 || /credit balance|insufficient_quota|billing/i.test(message)) return 'credit'
  if (status === 401 || status === 403) return 'key'
  if (status === 404) return 'model'
  if (status === 429) return 'limit'
  return status < 500 ? 'rejected' : 'failed'
}

async function askClaude(config: CloudConfig, transcript: string, question: string, signal: AbortSignal) {
  const client = new Anthropic({
    // Nothing may come from the environment of whoever started the app
    apiKey: config.key, authToken: null, baseURL: config.endpoint,
    timeout: TIMEOUT_MS, maxRetries: 1, logLevel: 'off', fetchOptions: { redirect: 'error' },
  })
  // The part that no longer changes is cached, so later questions are quicker and cheaper
  const stable = Math.floor(transcript.length / CACHE_STEP_CHARS) * CACHE_STEP_CHARS
  const system: Anthropic.TextBlockParam[] = stable === 0
    ? [{ type: 'text', text: CONTEXT + transcript }]
    : [{ type: 'text', text: CONTEXT + transcript.slice(0, stable), cache_control: { type: 'ephemeral' } }]
  if (stable > 0 && transcript.slice(stable).trim()) system.push({ type: 'text', text: transcript.slice(stable) })
  try {
    const message = await client.messages.create({
      model: config.model, max_tokens: MAX_TOKENS, system,
      messages: [{ role: 'user', content: question }],
      output_config: { effort: 'low', format: { type: 'json_schema', schema: ANSWER_SCHEMA } },
    }, { signal })
    if (message.stop_reason !== 'end_turn') throw new CloudAnswerError('failed')
    return message.content.map((block) => (block.type === 'text' ? block.text : '')).join('')
  } catch (err) {
    if (err instanceof Anthropic.APIError) throw new CloudAnswerError(errorCode(err.status, err.message))
    throw err
  }
}

async function askOpenAI(config: CloudConfig, transcript: string, question: string, signal: AbortSignal) {
  // Compatible services often reject the newer options; the question itself asks for JSON
  const options = new URL(config.endpoint).hostname === 'api.openai.com'
    ? {
        max_completion_tokens: MAX_TOKENS, reasoning_effort: 'low',
        response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema: ANSWER_SCHEMA } },
      }
    : { max_tokens: MAX_TOKENS }
  let res: Response
  try {
    res = await fetch(`${config.endpoint}/chat/completions`, {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json', ...(config.key ? { authorization: `Bearer ${config.key}` } : {}) },
      body: JSON.stringify({
        model: config.model,
        messages: [{ role: 'system', content: CONTEXT + transcript }, { role: 'user', content: question }],
        ...options,
      }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
    })
  } catch {
    throw new CloudAnswerError('offline')
  }
  if (!res.ok) throw new CloudAnswerError(errorCode(res.status, await res.text().catch(() => '')))
  const body = await res.json().catch(() => null) as { choices?: Array<{ message?: { content?: unknown } }> } | null
  const content = body?.choices?.[0]?.message?.content
  return typeof content === 'string' ? content : ''
}

export const askCloud = (config: CloudConfig, transcript: string, question: string, signal: AbortSignal) =>
  request(config, transcript, cloudQuestion(question), signal)

export const summarizeCloud = async (config: CloudConfig, transcript: string, signal: AbortSignal) =>
  (await request(config, transcript, cloudSummary(transcript), signal)).text

async function request(config: CloudConfig, transcript: string, prompt: string, signal: AbortSignal): Promise<Answer> {
  const ask = config.provider === 'claude' ? askClaude : askOpenAI
  const raw = await ask(config, recentTranscript(transcript, MAX_TRANSCRIPT_CHARS), prompt, signal)
  const answer = parseAnswer(raw, transcript)
  if (answer) return answer
  // Plain text is still an answer; broken JSON isn't
  const plain = raw.trim()
  if (!plain || /^(```|\{)/.test(plain)) throw new CloudAnswerError('failed')
  return { kind: 'answer', text: plain, quotes: [] }
}
