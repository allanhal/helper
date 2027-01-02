import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n'
import { PROVIDER_NAMES } from '../utils/providers'

interface Props {
  provider: AssistantProvider
  transcript: string
  /** The one written before, or empty */
  summary: string
  onSummary: (text: string) => void
  onConfigure: () => void
  onClose: () => void
}

/** Writes a summary when asked, and shows it. Saving the conversation includes it. */
export function SummaryDialog({ provider, transcript, summary, onSummary, onConfigure, onClose }: Props) {
  const { s } = useI18n()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<SummaryError | null>(null)
  const [copied, setCopied] = useState(false)
  const open = useRef(false)

  const write = async () => {
    setBusy(true)
    setProblem(null)
    const result = await window.electronAPI.summarize(transcript).catch(() => ({ error: 'failed' as const }))
    if (!open.current) return
    setBusy(false)
    if (result && 'text' in result) onSummary(result.text)
    else setProblem(result?.error ?? 'failed')
  }

  useEffect(() => {
    open.current = true
    dialogRef.current?.showModal()
    return () => { open.current = false }
  }, [])

  const copy = async () => {
    await navigator.clipboard.writeText(summary)
    setCopied(true)
  }

  const button = 'px-3 py-1.5 rounded-md hover:opacity-70 disabled:opacity-40'
  return (
    <dialog
      ref={dialogRef}
      onClose={onClose}
      aria-label={s.summary_title}
      className="m-auto p-5 rounded-lg text-xs backdrop:bg-black/60"
      style={{ width: 520, maxHeight: '85vh', backgroundColor: 'var(--bg-secondary)', color: 'var(--text-primary)', border: '1px solid var(--border-color)' }}
    >
      <div className="flex flex-col gap-3">
        <h2 className="text-sm font-semibold">{s.summary_title}</h2>
        {summary && !busy && (
          <div className="whitespace-pre-wrap select-text leading-relaxed overflow-y-auto" data-testid="summary" style={{ fontSize: 'var(--fs)', maxHeight: '55vh' }}>
            {summary.split('\n').map((line, i) => {
              const heading = /^#+ (.+)$/.exec(line)
              return heading ? <h3 key={i} className="font-semibold">{heading[1]}</h3> : <div key={i}>{line.replace(/\*\*/g, '').replace(/^- /, '• ') || '\u00a0'}</div>
            })}
          </div>
        )}
        {busy && <p role="status">{s.summary_writing}</p>}
        {problem && (
          <p role="alert" style={{ color: 'var(--color-error)' }}>
            {problem === 'no-model' ? s.summary_no_model : s.ai_errors[problem]}
            {problem === 'no-model' && <> <button onClick={onConfigure} className="underline">{s.ask_change}</button></>}
          </p>
        )}
        <p style={{ color: 'var(--text-secondary)' }}>
          {s.summary_check}{provider !== 'local' && ` ${s.summary_cloud_note(PROVIDER_NAMES[provider])}`}
        </p>
        <div className="flex justify-end gap-2">
          <button onClick={onClose} className={button} style={{ border: '1px solid var(--border-color)' }}>{s.summary_close}</button>
          {summary && !busy && (
            <button onClick={() => { copy().catch(console.error) }} className={button} style={{ border: '1px solid var(--border-color)' }}>
              {copied ? s.summary_copied : s.summary_copy}
            </button>
          )}
          <button
            onClick={() => { setCopied(false); void write() }}
            disabled={busy}
            className={`${button} font-medium`}
            style={{ backgroundColor: 'var(--color-primary)', color: 'white' }}
          >
            {summary ? s.summary_again : s.summary_write}
          </button>
        </div>
      </div>
    </dialog>
  )
}
