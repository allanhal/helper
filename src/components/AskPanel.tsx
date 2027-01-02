import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n'
import { PROVIDER_NAMES } from '../utils/providers'

interface Entry {
  id: number
  question: string
  /** Null while it is being answered */
  answer: AssistantAnswer | null
  failed?: boolean
  error?: CloudError
}

interface AskPanelProps {
  status: AssistantStatus
  transcript: string
  onConfigure: () => void
}

/** Questions about the conversation, answered by a small model on this Mac or by an API. */
export function AskPanel({ status, transcript, onConfigure }: AskPanelProps) {
  const { s } = useI18n()
  const [entries, setEntries] = useState<Entry[]>([])
  const [question, setQuestion] = useState('')
  const listRef = useRef<HTMLDivElement>(null)
  const nextId = useRef(1)

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight
  }, [entries])

  const ready = status.state === 'ready'
  const empty = !transcript.trim()
  const cloud = status.provider !== 'local'

  const answerText = (a: AssistantAnswer) =>
    a.kind === 'answer' ? a.text : a.quotes.length > 0 ? s.ask_promises : s.ask_no_promises

  const ask = async (text: string) => {
    const asked = text.trim()
    if (!asked || !ready || empty) return
    const id = nextId.current++
    // A new question replaces one still being answered
    setEntries((prev) => [...prev.filter((e) => e.answer || e.failed), { id, question: asked, answer: null }])
    setQuestion('')
    const result = await window.electronAPI.askAssistant(asked, transcript).catch(() => null)
    const answer = result && 'text' in result ? result : null
    const error = result && 'error' in result ? result.error : undefined
    setEntries((prev) => prev.map((e) => (e.id === id ? { ...e, answer, error, failed: !answer } : e)))
  }

  if (status.state !== 'ready') {
    const busy = status.state === 'downloading' || status.state === 'loading'
    return (
      <div className="p-4 flex flex-col gap-3 text-sm" style={{ color: 'var(--text-secondary)' }}>
        <h2 className="font-semibold" style={{ color: 'var(--text-primary)' }}>{s.ask_title}</h2>
        {busy ? (
          <p role="status">{status.state === 'loading' ? s.ask_loading : s.ask_downloading(Math.round(status.done * 100))}</p>
        ) : (
          <>
            <p>{status.state === 'failed' ? s.ask_failed : s.ask_intro(status.downloadGb)}</p>
            <button
              onClick={() => { window.electronAPI.downloadAssistant().catch(console.error) }}
              className="self-start px-3 py-1.5 rounded-md text-xs font-medium transition-opacity hover:opacity-80"
              style={{ backgroundColor: 'var(--color-primary)', color: 'white' }}
            >
              {status.state === 'failed' ? s.ask_retry : s.ask_download(status.downloadGb)}
            </button>
          </>
        )}
        <button onClick={onConfigure} className="self-start text-xs underline transition-opacity hover:opacity-70">{s.ask_change}</button>
      </div>
    )
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div ref={listRef} className="flex-1 overflow-y-auto p-3 flex flex-col gap-3" aria-live="polite">
        {entries.length === 0 && (
          <p className="text-sm p-1" style={{ color: 'var(--text-secondary)' }}>{empty ? s.ask_empty : cloud ? s.ask_cloud_hint : s.ask_hint}</p>
        )}
        {entries.map((e) => (
          <div key={e.id} className="flex flex-col gap-1.5">
            <p className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>{e.question}</p>
            <p className="leading-relaxed whitespace-pre-wrap select-text" data-testid="answer" style={{ color: 'var(--text-primary)', fontSize: 'var(--fs)' }}>
              {e.answer ? answerText(e.answer) : e.failed ? (e.error ? s.ai_errors[e.error] : s.ask_error) : s.ask_thinking}
            </p>
            {e.answer && e.answer.quotes.length > 0 && (
              <ul className="text-xs pl-2 flex flex-col gap-0.5 select-text" style={{ color: 'var(--text-secondary)', borderLeft: '2px solid var(--border-color)' }}>
                {e.answer.quotes.map((q, i) => <li key={i}>{q}</li>)}
              </ul>
            )}
          </div>
        ))}
      </div>
      <div className="p-3 border-t flex flex-col gap-2 flex-shrink-0" style={{ borderColor: 'var(--border-color)' }}>
        <div className="flex flex-wrap gap-1.5">
          {(cloud ? s.ask_cloud_quick : s.ask_quick).map((q) => (
            <button
              key={q}
              onClick={() => { void ask(q) }}
              disabled={empty}
              className="text-xs px-2 py-1 rounded-full transition-opacity hover:opacity-70 disabled:opacity-40"
              style={{ color: 'var(--text-secondary)', backgroundColor: 'var(--bg-tertiary)', border: '1px solid var(--border-color)' }}
            >
              {q}
            </button>
          ))}
        </div>
        <form onSubmit={(e) => { e.preventDefault(); void ask(question) }} className="flex gap-2">
          <input
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder={s.ask_placeholder}
            aria-label={s.ask_placeholder}
            maxLength={1000}
            className="flex-1 min-w-0 px-3 py-1.5 rounded-md text-sm outline-none"
            style={{ backgroundColor: 'var(--bg-tertiary)', color: 'var(--text-primary)', border: '1px solid var(--border-color)' }}
          />
          <button
            type="submit"
            disabled={empty || !question.trim()}
            className="px-3 py-1.5 rounded-md text-xs font-medium disabled:opacity-40"
            style={{ backgroundColor: 'var(--color-primary)', color: 'white' }}
          >
            {s.ask_send}
          </button>
        </form>
        {status.upgrade !== null && (typeof status.upgrade === 'number' ? (
          <p role="status" className="text-xs" style={{ color: 'var(--text-secondary)' }}>{s.ask_upgrading(Math.round(status.upgrade * 100))}</p>
        ) : (
          <button
            onClick={() => { window.electronAPI.downloadAssistant().catch(console.error) }}
            className="self-start text-xs underline transition-opacity hover:opacity-70"
            style={{ color: 'var(--text-secondary)' }}
          >
            {s.ask_upgrade(status.downloadGb)}
          </button>
        ))}
        {status.provider !== 'local' && (
          <p className="text-xs" style={{ color: 'var(--text-secondary)' }}>{s.ask_cloud_note(PROVIDER_NAMES[status.provider])}</p>
        )}
      </div>
    </div>
  )
}
