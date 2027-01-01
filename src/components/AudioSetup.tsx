import { useCallback, useEffect, useRef, useState } from 'react'
import { useI18n } from '../i18n'
import { pcm16ToFloat32 } from '../utils/audioChunker'

const LISTEN_MS = 8000
const SOUND_EVERY_MS = 2000
// Without permission macOS delivers pure silence rather than an error
const HEARD_LEVEL = 0.0005

interface AudioSetupProps {
  onDone: () => void
}

type Heard = Record<AudioSource, boolean>

export function AudioSetup({ onDone }: AudioSetupProps) {
  const { s } = useI18n()
  const [phase, setPhase] = useState<'idle' | 'testing' | 'done'>('idle')
  const [heard, setHeard] = useState<Heard>({ mic: false, system: false })
  const cancelRef = useRef<(() => void) | null>(null)

  useEffect(() => () => cancelRef.current?.(), [])

  const test = useCallback(async () => {
    const result: Heard = { mic: false, system: false }
    let cancelled = false
    let wake = () => {}
    setHeard(result)
    setPhase('testing')

    const unsubscribe = window.electronAPI.onNativeAudioFrame(({ source, pcm }) => {
      if (result[source] || !pcm16ToFloat32(pcm).some((v) => Math.abs(v) > HEARD_LEVEL)) return
      result[source] = true
      setHeard({ ...result })
      if (result.mic && result.system) wake()
    })
    cancelRef.current = () => {
      cancelled = true
      unsubscribe()
      wake()
      window.electronAPI.stopNativeAudio().catch(console.error)
    }

    try {
      const status = await window.electronAPI.startNativeAudio()
      if (!cancelled && (status.mic || status.system)) {
        const playSound = () => { window.electronAPI.playTestSound().catch(console.error) }
        playSound()
        const sounds = setInterval(playSound, SOUND_EVERY_MS)
        await new Promise<void>((resolve) => {
          wake = resolve
          setTimeout(resolve, LISTEN_MS)
          if (result.mic && result.system) resolve()
        })
        clearInterval(sounds)
      }
    } catch (err) {
      window.electronAPI.log('error', 'Audio setup test failed', String(err))
    }
    if (cancelled) return
    cancelRef.current()
    cancelRef.current = null
    setPhase('done')
  }, [])

  const working = heard.mic && heard.system
  const rows: Array<{ source: AudioSource; label: string; failed: string }> = [
    { source: 'mic', label: s.setup_mic, failed: s.setup_mic_failed },
    { source: 'system', label: s.setup_system, failed: s.setup_system_failed },
  ]
  const primary = { backgroundColor: 'var(--color-primary)', color: '#ffffff' }
  const secondary = {
    backgroundColor: 'var(--bg-tertiary)', color: 'var(--text-primary)', border: '1px solid var(--border-color)',
  }

  return (
    <div
      className="h-screen flex items-center justify-center p-8"
      style={{ backgroundColor: 'var(--bg-primary)', color: 'var(--text-primary)' }}
    >
      <div
        className="fixed top-0 inset-x-0"
        style={{ height: 40, WebkitAppRegion: 'drag' } as React.CSSProperties}
      />
      <div className="w-full flex flex-col gap-5" style={{ maxWidth: 440 }}>
        <div>
          <h1 className="text-xl font-semibold">{s.setup_title}</h1>
          <p className="text-sm mt-2" style={{ color: 'var(--text-secondary)' }}>{s.setup_intro}</p>
        </div>

        <div className="flex flex-col gap-4" aria-live="polite">
          {rows.map(({ source, label, failed }) => (
            <div key={source}>
              <div className="flex items-center justify-between gap-3 text-sm" style={{ minHeight: 28 }}>
                <span className="font-medium">{label}</span>
                {heard[source]
                  ? <span style={{ color: 'var(--color-success)' }}>✓ {s.setup_ok}</span>
                  : phase === 'testing' && <span style={{ color: 'var(--text-secondary)' }}>{s.setup_testing}</span>}
              </div>
              {phase === 'done' && !heard[source] && (
                <div className="mt-1 text-xs flex items-center justify-between gap-3">
                  <span style={{ color: 'var(--color-error)' }}>{failed}</span>
                  <button
                    onClick={() => window.electronAPI.openAudioSettings(source)}
                    className="px-2 py-1 rounded-md flex-shrink-0"
                    style={secondary}
                  >
                    {s.btn_open_settings}
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>

        <div className="flex gap-2">
          <button
            onClick={working && phase === 'done' ? onDone : test}
            disabled={phase === 'testing'}
            className="px-4 py-2 text-sm font-medium rounded-md disabled:opacity-50"
            style={primary}
          >
            {phase === 'testing' ? s.setup_testing
              : phase === 'idle' ? s.setup_test
              : working ? s.setup_continue : s.setup_test_again}
          </button>
          {!(working && phase === 'done') && (
            <button onClick={onDone} className="px-4 py-2 text-sm rounded-md" style={secondary}>{s.setup_skip}</button>
          )}
        </div>
      </div>
    </div>
  )
}
