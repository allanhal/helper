// @vitest-environment node
import { createServer, type Server } from 'http'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { askCloud, cleanEndpoint, errorCode, summarizeCloud, type CloudConfig } from '../cloud-assistant'

describe('cleanEndpoint', () => {
  it('accepts what people paste', () => {
    for (const url of ['https://api.anthropic.com', 'https://api.anthropic.com/v1/', ' https://api.anthropic.com/v1/messages '])
      expect(cleanEndpoint('claude', url)).toBe('https://api.anthropic.com')
    expect(cleanEndpoint('openai', 'https://x.com/api/v1/chat/completions')).toBe('https://x.com/api/v1')
    expect(cleanEndpoint('openai', 'http://localhost:1234/v1')).toBe('http://localhost:1234/v1')
  })

  it('refuses addresses where the key is not safe', () => {
    for (const url of ['http://api.openai.com/v1', 'http://localhost.evil.com', 'ftp://x.com', 'https://a:b@x.com', 'api.openai.com', ''])
      expect(cleanEndpoint('openai', url)).toBeNull()
  })
})

it('names what went wrong', () => {
  expect(errorCode(undefined, '')).toBe('offline')
  expect(errorCode(401, '')).toBe('key')
  expect(errorCode(400, 'Your credit balance is too low')).toBe('credit')
  expect(errorCode(429, '{"code":"insufficient_quota"}')).toBe('credit')
  expect(errorCode(429, 'slow down')).toBe('limit')
  expect(errorCode(404, '')).toBe('model')
  expect(errorCode(400, 'bad')).toBe('rejected')
  expect(errorCode(529, '')).toBe('failed')
})

describe('askCloud', () => {
  let server: Server
  let base = ''
  let reply: { status: number; body: unknown } = { status: 200, body: {} }
  let seen: { url?: string; headers: Record<string, unknown>; body: Record<string, unknown> } = { headers: {}, body: {} }
  beforeAll(async () => {
    server = createServer((req, res) => {
      let text = ''
      req.on('data', (d) => { text += d })
      req.on('end', () => {
        seen = { url: req.url, headers: req.headers, body: JSON.parse(text) }
        res.writeHead(reply.status, { 'content-type': 'application/json' }).end(JSON.stringify(reply.body))
      })
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  })
  afterAll(() => { server.close() })

  const talk = 'Pessoa 1: A reunião é na sexta.\nVocê: Combinado.'
  const json = JSON.stringify({ quotes: ['A reunião é na sexta.', 'Inventada por completo'], answer: 'Na sexta.' })
  const ask = (provider: CloudConfig['provider'], transcript = talk) =>
    askCloud({ provider, endpoint: base, model: 'm', key: 'secret' }, transcript, 'Quando é a reunião?', new AbortController().signal)
  const claude = (text: string, stop_reason = 'end_turn') =>
    ({ status: 200, body: { type: 'message', stop_reason, content: [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'text', text }] } })

  it('writes summaries with both', async () => {
    const summary = '## Resumo\nA reunião é na sexta.'
    const body = JSON.stringify({ quotes: [], answer: summary })
    for (const provider of ['claude', 'openai'] as const) {
      reply = provider === 'claude' ? claude(body) : { status: 200, body: { choices: [{ message: { content: body } }] } }
      expect(await summarizeCloud({ provider, endpoint: base, model: 'm', key: 'secret' }, talk, new AbortController().signal)).toBe(summary)
      expect(JSON.stringify(seen.body)).toContain('## Decisões')
    }
  })

  it('asks Claude, and keeps only real quotes', async () => {
    reply = claude(json)
    expect(await ask('claude')).toEqual({ kind: 'answer', text: 'Na sexta.', quotes: ['Pessoa 1: A reunião é na sexta.'] })
    expect(seen.url).toBe('/v1/messages')
    // How the official SDK sends API keys
    expect(seen.headers.authorization).toBe('Bearer secret')
  })

  it('sends a long conversation to Claude whole, with a part to cache', async () => {
    reply = claude(json)
    const long = `${talk}\n`.repeat(400)
    await ask('claude', long)
    const system = seen.body.system as Array<{ text: string; cache_control?: unknown }>
    expect(system.map((b) => b.text).join('').endsWith(long)).toBe(true)
    expect(system.map((b) => !!b.cache_control)).toEqual([true, false])
  })

  it('asks compatible services, which may answer in plain text', async () => {
    reply = { status: 200, body: { choices: [{ message: { content: 'Na sexta.' } }] } }
    expect(await ask('openai')).toEqual({ kind: 'answer', text: 'Na sexta.', quotes: [] })
    expect(seen.url).toBe('/chat/completions')
    expect(seen.headers.authorization).toBe('Bearer secret')
    expect(seen.body.response_format).toBeUndefined()
  })

  it('reports failures', async () => {
    reply = claude('{"quotes":[', 'max_tokens')
    await expect(ask('claude')).rejects.toMatchObject({ code: 'failed' })
    reply = { status: 401, body: { error: { message: 'no' } } }
    for (const p of ['claude', 'openai'] as const) await expect(ask(p)).rejects.toMatchObject({ code: 'key' })
    for (const body of [null, {}, { choices: [] }]) {
      reply = { status: 200, body }
      await expect(ask('openai')).rejects.toMatchObject({ code: 'failed' })
    }
  })
})
