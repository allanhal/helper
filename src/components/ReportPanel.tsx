import { useEffect, useState } from 'react'
import { useI18n } from '../i18n'

interface ReportPanelProps {
  auto: boolean
  onAutoChange: (auto: boolean) => void
}

export function ReportPanel({ auto, onAutoChange }: ReportPanelProps) {
  const { s } = useI18n()
  const [preview, setPreview] = useState('')

  useEffect(() => {
    window.electronAPI.previewReport()
      .then((report) => setPreview(JSON.stringify(report, null, 2)))
      .catch(console.error)
  }, [])

  return (
    <div
      role="dialog"
      aria-label={s.report_title}
      className="absolute right-0 top-full mt-2 z-50 p-4 rounded-lg flex flex-col gap-3 text-xs"
      style={{
        width: 320, backgroundColor: 'var(--bg-secondary)', color: 'var(--text-primary)',
        border: '1px solid var(--border-color)', boxShadow: '0 8px 24px rgba(0,0,0,0.4)',
      }}
    >
      <div>
        <div className="text-sm font-semibold">{s.report_title}</div>
        <p className="mt-1" style={{ color: 'var(--text-secondary)' }}>{s.report_intro}</p>
      </div>
      <details>
        <summary className="cursor-pointer">{s.report_preview}</summary>
        <pre
          className="mt-2 p-2 rounded overflow-auto"
          style={{ maxHeight: 180, backgroundColor: 'var(--bg-primary)', fontSize: 11 }}
        >
          {preview}
        </pre>
      </details>
      <label className="flex items-center gap-2 cursor-pointer">
        <input type="checkbox" checked={auto} onChange={(e) => onAutoChange(e.target.checked)} />
        {s.report_auto}
      </label>
    </div>
  )
}
