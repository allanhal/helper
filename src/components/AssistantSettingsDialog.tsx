import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n'
import { PROVIDER_NAMES } from '../utils/providers'

const MODELS: Record<CloudProvider, string[]> = {
  claude: ['claude-haiku-5-5', 'claude-sonnet-5-6', 'claude-opus-5-6'],
  openai: ['gpt-6-luna'],
}
const PROVIDERS: AssistantProvider[] = ['local', 'claude', 'openai']

interface Fields { endpoint: string; model: string; key: string }

/** Chooses between the model on this Mac and an API with the user's own key. */
export function AssistantSettingsDialog({ onClose }: { onClose: () => void }) {
  const { s } = useI18n()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [saved, setSaved] = useState<AssistantSettings | null>(null)
  const [provider, setProvider] = useState<AssistantProvider>('local')
  const [fields, setFields] = useState<Record<CloudProvider, Fields> | null>(null)
  const [testing, setTesting] = useState(false)
  const [problem, setProblem] = useState<SettingsProblem | null>(null)

  useEffect(() => {
    dialogRef.current?.showModal()
    window.electronAPI.getAssistantSettings().then((now) => {
      setSaved(now)
      setProvider(now.provider)
      setFields({
        claude: { endpoint: now.claude.endpoint, model: now.claude.model, key: '' },
        openai: { endpoint: now.openai.endpoint, model: now.openai.model, key: '' },
      })
    }).catch(console.error)
  }, [])

  const choose = (next: AssistantProvider) => { setProvider(next); setProblem(null) }

  const save = async () => {
    if (!fields || testing) return
    setTesting(true)
    setProblem(null)
    const wrong = await window.electronAPI
      .saveAssistantSettings(provider === 'local' ? { provider } : { provider, ...fields[provider] })
      .catch((): SettingsProblem => 'failed')
    setTesting(false)
    if (wrong) setProblem(wrong)
    else onClose()
  }

  const forget = async (cloud: CloudProvider) => {
    const now = await window.electronAPI.forgetAssistantKey(cloud).catch(() => null)
    if (now) setSaved(now)
  }

  const inputStyle = { backgroundColor: 'var(--bg-primary)', color: 'var(--text-primary)', border: '1px solid var(--border-color)' }
  const field = (cloud: CloudProvider, name: keyof Fields, label: string, extra: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className="flex flex-col gap-1">
      <span style={{ color: 'var(--text-secondary)' }}>{label}</span>
      <input
        {...extra}
        name={name}
        value={fields?.[cloud][name] ?? ''}
        onChange={(e) => {
          const value = e.target.value
          setFields((prev) => prev && { ...prev, [cloud]: { ...prev[cloud], [name]: value } })
        }}
        disabled={testing}
        spellCheck={false}
        autoComplete="off"
        className="px-2 py-1.5 rounded-md text-sm"
        style={inputStyle}
      />
    </label>
  )

  return (
    <dialog
      ref={dialogRef}
      onClose={onClose}
      aria-label={s.ai_title}
      className="m-auto p-5 rounded-lg text-xs backdrop:bg-black/60"
      style={{ width: 400, backgroundColor: 'var(--bg-secondary)', color: 'var(--text-primary)', border: '1px solid var(--border-color)' }}
    >
      <form onSubmit={(e) => { e.preventDefault(); void save() }} className="flex flex-col gap-3">
        <h2 className="text-sm font-semibold">{s.ai_title}</h2>
        <fieldset disabled={testing} className="flex gap-2">
          {PROVIDERS.map((p) => (
            <label
              key={p}
              className="flex-1 flex items-center gap-1.5 px-2 py-1.5 rounded-md cursor-pointer"
              style={{ border: `1px solid ${p === provider ? 'var(--color-primary)' : 'var(--border-color)'}` }}
            >
              <input type="radio" name="provider" value={p} checked={p === provider} onChange={() => choose(p)} />
              {p === 'local' ? (window.electronAPI.platform === 'darwin' ? s.ai_local : 'Local') : PROVIDER_NAMES[p]}
            </label>
          ))}
        </fieldset>
        {provider === 'local' ? (
          <p style={{ color: 'var(--text-secondary)' }}>{saved && !saved.localSupported ? s.ai_local_missing : s.ai_local_info}</p>
        ) : (
          <>
            <p style={{ color: 'var(--text-secondary)' }}>{s.ai_cloud_info}{provider === 'openai' && ` ${s.ai_openai_info}`}</p>
            {field(provider, 'endpoint', s.ai_endpoint)}
            {field(provider, 'model', s.ai_model, { list: 'assistant-models' })}
            <datalist id="assistant-models">{MODELS[provider].map((m) => <option key={m} value={m} />)}</datalist>
            {field(provider, 'key', s.ai_key, { type: 'password', placeholder: saved?.[provider].hasKey ? s.ai_key_saved : '' })}
            <div className="flex justify-between" style={{ color: 'var(--text-secondary)' }}>
              <span>{s.ai_key_info}</span>
              {saved?.[provider].hasKey && (
                <button type="button" disabled={testing} onClick={() => { void forget(provider) }} className="underline hover:opacity-70">{s.ai_forget}</button>
              )}
            </div>
          </>
        )}
        {problem && <p role="alert" style={{ color: 'var(--color-error)' }}>{s.ai_errors[problem]}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="px-3 py-1.5 rounded-md hover:opacity-70" style={{ border: '1px solid var(--border-color)' }}>{s.ai_cancel}</button>
          <button
            type="submit"
            disabled={testing || !fields}
            className="px-3 py-1.5 rounded-md font-medium disabled:opacity-40"
            style={{ backgroundColor: 'var(--color-primary)', color: 'white' }}
          >
            {testing ? s.ai_testing : provider === 'local' ? s.ai_save : s.ai_save_test}
          </button>
        </div>
      </form>
    </dialog>
  )
}
