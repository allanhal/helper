import { app, safeStorage } from 'electron'
import fs from 'fs'
import path from 'path'
import { CLOUD_DEFAULTS, cleanEndpoint, isLocalHost, type CloudConfig, type CloudProvider } from './cloud-assistant.js'
import { logger } from './logger.js'

// Which model answers questions. API keys are encrypted with the system keychain and never
// go back to the window, only whether one is saved.

export type Provider = 'local' | CloudProvider

interface Saved { endpoint: string; model: string; key: string }
interface Settings { provider: Provider; claude: Saved; openai: Saved }

export interface AssistantSettingsView {
  provider: Provider
  localSupported: boolean
  claude: { endpoint: string; model: string; hasKey: boolean }
  openai: { endpoint: string; model: string; hasKey: boolean }
}

const file = () => path.join(app.getPath('userData'), 'assistant-settings.json')
const isCloud = (value: unknown): value is CloudProvider => value === 'claude' || value === 'openai'
let settings: Settings | null = null

function load(): Settings {
  if (settings) return settings
  let raw: Record<string, unknown> = {}
  try { raw = JSON.parse(fs.readFileSync(file(), 'utf8')) ?? {} } catch { /* not saved yet */ }
  const read = (provider: CloudProvider): Saved => {
    const saved = (raw[provider] ?? {}) as Record<string, unknown>
    const endpoint = typeof saved.endpoint === 'string' ? cleanEndpoint(provider, saved.endpoint) : null
    // Without its own address, a saved key must not go to the default one
    if (!endpoint) return { ...CLOUD_DEFAULTS[provider], key: '' }
    return {
      endpoint,
      model: typeof saved.model === 'string' && saved.model ? saved.model : CLOUD_DEFAULTS[provider].model,
      key: typeof saved.key === 'string' ? saved.key : '',
    }
  }
  settings = { provider: isCloud(raw.provider) ? raw.provider : 'local', claude: read('claude'), openai: read('openai') }
  return settings
}

function save(next: Settings) {
  fs.writeFileSync(file(), JSON.stringify(next, null, 2), { mode: 0o600 })
  settings = next
}

export const currentProvider = (): Provider => load().provider

export function settingsView(localSupported: boolean): AssistantSettingsView {
  const { provider, claude, openai } = load()
  const view = ({ endpoint, model, key }: Saved) => ({ endpoint, model, hasKey: key !== '' })
  return { provider, localSupported, claude: view(claude), openai: view(openai) }
}

function decrypt(key: string): string {
  if (!key) return ''
  try {
    return safeStorage.decryptString(Buffer.from(key, 'base64'))
  } catch {
    logger.warn('Saved API key could not be read')
    return ''
  }
}

export function cloudConfig(): CloudConfig | null {
  const { provider } = load()
  if (provider === 'local') return null
  const { endpoint, model, key } = load()[provider]
  return { provider, endpoint, model, key: decrypt(key) }
}

export type SettingsProblem = 'endpoint' | 'model' | 'missing-key' | 'storage'

/** Checks what was typed. An empty key means the saved one, as long as the address is the same. */
export function readCloudInput(input: unknown): CloudConfig | SettingsProblem {
  const { provider, endpoint, model, key } = (input ?? {}) as Record<string, unknown>
  if (!isCloud(provider) || typeof endpoint !== 'string') return 'endpoint'
  const address = cleanEndpoint(provider, endpoint)
  if (!address) return 'endpoint'
  if (typeof model !== 'string' || !/^[\w.:/@-]{1,120}$/.test(model.trim())) return 'model'
  const typed = typeof key === 'string' ? key.trim() : ''
  const saved = load()[provider]
  const used = typed || (new URL(saved.endpoint).origin === new URL(address).origin ? decrypt(saved.key) : '')
  if (/[^\x21-\x7e]/.test(used) || (!used && !isLocalHost(new URL(address)))) return 'missing-key'
  return { provider, endpoint: address, model: model.trim(), key: used }
}

export function saveCloud(config: CloudConfig): SettingsProblem | null {
  if (config.key && !safeStorage.isEncryptionAvailable()) return 'storage'
  const key = config.key ? safeStorage.encryptString(config.key).toString('base64') : ''
  save({ ...load(), provider: config.provider, [config.provider]: { endpoint: config.endpoint, model: config.model, key } })
  return null
}

export const chooseLocal = () => save({ ...load(), provider: 'local' })

export function forgetKey(provider: unknown) {
  if (!isCloud(provider)) return
  const now = load()
  save({ ...now, provider: now.provider === provider ? 'local' : now.provider, [provider]: { ...now[provider], key: '' } })
}
