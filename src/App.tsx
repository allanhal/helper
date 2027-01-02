import { useState, useMemo, useCallback, useEffect, useRef } from 'react'
import { useAudioCapture, type PhraseTime } from './hooks/useAudioCapture'
import { useTranscription, type Draft } from './hooks/useTranscription'
import { useModels } from './hooks/useModels'
import { useSystemStats } from './hooks/useSystemStats'
import { useUnderstanding } from './hooks/useUnderstanding'
import { useOllama } from './hooks/useOllama'
import { useStorage } from './hooks/useStorage'
import { Toolbar } from './components/Toolbar'
import { TranscriptColumns } from './components/TranscriptColumns'
import { AudioMeter } from './components/AudioMeter'
import { AssistantSettingsDialog } from './components/AssistantSettingsDialog'
import { PROVIDER_NAMES } from './utils/providers'
import { AskPanel } from './components/AskPanel'
import { UnderstandingPanel } from './components/UnderstandingPanel'
import { HistoryPanel } from './components/HistoryPanel'
import { OllamaManager } from './components/OllamaManager'
import { FirstRunDownload } from './components/FirstRunDownload'
import { ReportPanel } from './components/ReportPanel'
import { AudioSetup } from './components/AudioSetup'
import { SummaryDialog } from './components/SummaryDialog'
import { timeLines, toHtml, toMarkdown, toSrt, toText, type ExportFormat, type LineTime } from './utils/export'
import { createSpeakerTimeline } from './utils/speakers'
import { useI18n } from './i18n'
import './index.css'

function App() {
  const [firstRunNeeded, setFirstRunNeeded] = useState<boolean | null>(null)
  const [firstRunModel, setFirstRunModel] = useState<string>('large-v3-turbo')
  const [nativeAudio, setNativeAudio] = useState<boolean | null>(null)
  const [setupDone, setSetupDone] = useStorage<boolean>('helper-audio-setup-done', false)
  // Only macOS asks for permissions
  const showSetup = nativeAudio === true && !setupDone && window.electronAPI.platform === 'darwin'

  useEffect(() => {
    window.electronAPI.nativeAudioAvailable().then(setNativeAudio).catch(() => setNativeAudio(false))
  }, [])

  // Runs again after audio setup: the download may have finished while that was on screen
  useEffect(() => {
    window.electronAPI.ensureDefaultModel().then((res) => {
      setFirstRunModel(res.model)
      setFirstRunNeeded(!res.present)
    }).catch(() => {
      // IPC failed — show first-run download so the user sees the error
      // and can retry instead of silently skipping to a broken main app
      setFirstRunNeeded(true)
    })
  }, [showSetup])

  if (showSetup) {
    return <AudioSetup onDone={() => setSetupDone(true)} />
  }

  if (firstRunNeeded === null || nativeAudio === null) {
    return (
      <div className="h-screen flex items-center justify-center" style={{ backgroundColor: 'var(--bg-primary)', color: 'var(--text-primary)' }}>
        <span>Loading...</span>
      </div>
    )
  }

  if (firstRunNeeded) {
    return <FirstRunDownload model={firstRunModel} onDone={() => setFirstRunNeeded(false)} />
  }

  return (
    <MainApp
      nativeAudio={nativeAudio}
      onAudioTest={() => setSetupDone(false)}
    />
  )
}

interface MainAppProps {
  nativeAudio: boolean
  onAudioTest: () => void
}

function MainApp({ nativeAudio, onAudioTest }: MainAppProps) {
  const { s, lang } = useI18n()

  const [fontSize, setFontSize] = useStorage<number>('helper-font-size', 13)
  const [understandingWidth, setUnderstandingWidth] = useStorage<number>('helper-understanding-width', 380)

  const handleDividerMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    const startX = e.clientX
    const startWidth = understandingWidth
    const onMouseMove = (ev: MouseEvent) => {
      setUnderstandingWidth(Math.max(180, startWidth + ev.clientX - startX))
    }
    const onMouseUp = () => {
      document.removeEventListener('mousemove', onMouseMove)
      document.removeEventListener('mouseup', onMouseUp)
    }
    document.addEventListener('mousemove', onMouseMove)
    document.addEventListener('mouseup', onMouseUp)
  }, [understandingWidth, setUnderstandingWidth])

  const { models, error: modelsError } = useModels()
  const { stats: systemStats, error: systemStatsError } = useSystemStats()
  const {
    questionContext, answerContext, threadStatuses, liveCharsOffset,
    isActive: understandingActive, error: understandingError, clear: clearUnderstanding,
    pushChunk: pushTranscriptChunk,
  } = useUnderstanding()
  const {
    model: ollamaModel,
    models: ollamaModels,
    error: ollamaError,
    refresh: ollamaRefresh,
    setCurrent: setOllamaModel,
  } = useOllama()

  // Fast model removed — single model architecture

  const [transcripts, setTranscripts] = useState<Record<string, string>>({})
  const [mergeError, setMergeError] = useState<string | null>(null)
  const [detectedLanguage, setDetectedLanguage] = useState<string | null>(null)
  const [showReport, setShowReport] = useState(false)
  const [autoReport, setAutoReport] = useStorage<boolean>('helper-auto-report', true)
  const reportRef = useRef<HTMLDivElement | null>(null)
  const [showHistory, setShowHistory] = useState(false)
  const [showModelPicker, setShowModelPicker] = useState(false)
  const [showOllamaPicker, setShowOllamaPicker] = useState(false)
  const lastChunkRef = useRef<Float32Array | null>(null)
  const modelPickerRef = useRef<HTMLDivElement | null>(null)
  const ollamaPickerRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const unsubChunk = window.electronAPI.onMergeChunk((text) => {
      setTranscripts((prev) => ({ ...prev, merged: (prev.merged ?? '') + text }))
    })
    const unsubDone = window.electronAPI.onMergeDone((result) => {
      if (!result.ok) {
        setMergeError(result.reason ?? s.err_merge_failed)
        setTranscripts((prev) => {
          const next = { ...prev }
          if (!next.merged || next.merged.trim() === '') delete next.merged
          return next
        })
      } else {
        setMergeError(null)
      }
    })
    return () => { unsubChunk(); unsubDone() }
  }, [s.err_merge_failed])

  useEffect(() => {
    if (!showModelPicker && !showOllamaPicker) return
    const close = (event: MouseEvent) => {
      const target = event.target as Node | null
      if (modelPickerRef.current?.contains(target) || ollamaPickerRef.current?.contains(target)) return
      setShowModelPicker(false)
      setShowOllamaPicker(false)
    }
    document.addEventListener('click', close, { capture: true })
    return () => document.removeEventListener('click', close, { capture: true })
  }, [showModelPicker, showOllamaPicker])

  const handleFontSizeChange = useCallback((dir: 1 | -1 | 0) => {
    setFontSize((prev) => {
      if (dir === 0) return 13
      const presets = [11, 13, 16]
      if (dir === 1) return presets.find((p) => p > prev) ?? prev + 2
      return Math.max(2, [...presets].reverse().find((p) => p < prev) ?? prev - 2)
    })
  }, [setFontSize])

  const { enqueueChunk, cancelTranscription, updateDrafts, dropDraft, drafts, isTranscribing, error: transcriptionError } = useTranscription()

  const isRecordingRef = useRef(false)
  const [speakers] = useState(() => createSpeakerTimeline(
    (recording, samples) => window.electronAPI.pushMacAudio(recording, samples),
  ))
  const [engine, setEngine] = useState<EngineStatus>({ loading: true, done: 1 })
  useEffect(() => {
    const unsubs = [
      window.electronAPI.onLiveTextReady(speakers.setReady),
      window.electronAPI.onLiveSpeakers(speakers.add),
      window.electronAPI.onEngineStatus(setEngine),
    ]
    return () => unsubs.forEach((unsub) => unsub())
  }, [speakers])

  const [assistant, setAssistant] = useState<AssistantStatus>({ state: 'unsupported', done: 0, provider: 'local', downloadGb: 0, upgrade: null })
  const [showAssistantSettings, setShowAssistantSettings] = useState(false)
  useEffect(() => {
    const unsub = window.electronAPI.onAssistantStatus(setAssistant)
    window.electronAPI.prepareAssistant().then(setAssistant).catch(console.error)
    return unsub
  }, [])
  const conversation = transcripts.merged || Object.values(transcripts)[0] || ''
  useEffect(() => {
    if (isRecordingRef.current) window.electronAPI.catchUpAssistant(conversation)
  }, [conversation])
  const [summary, setSummary] = useState('')
  const [showSummary, setShowSummary] = useState(false)
  // When each line was said, for subtitles. Each recording counts from zero, so the next ones are moved after it
  const timesRef = useRef<LineTime[]>([])
  const clockRef = useRef({ offset: 0, end: 0 })
  // Starts the questions over when the conversation is cleared
  const [conversationId, setConversationId] = useState(0)

  const labelFor = useCallback((source: AudioSource | undefined, person: number | null) => {
    if (!source) return ''
    if (source === 'mic') return `${s.label_you}: `
    return `${person ? s.label_person(person) : s.label_others}: `
  }, [s])

  const draftLabel = useCallback((d: Draft) =>
    labelFor(d.source, d.source === 'system' ? speakers.personFor(d.id) : null), [labelFor, speakers])

  const handleNewChunk = useCallback((chunk: Float32Array, source: AudioSource | undefined, id: number, time: PhraseTime) => {
    lastChunkRef.current = chunk
    if (source === 'system') speakers.note(id, time.startMs, time.endMs)
    const startMs = Math.max(0, time.startMs + clockRef.current.offset)
    const endMs = Math.max(0, time.endMs + clockRef.current.offset)
    clockRef.current.end = Math.max(clockRef.current.end, endMs)
    // Run whisper.cpp models via existing transcribe pipeline
    enqueueChunk(chunk, async (results) => {
      if (source === 'system' && results.length > 0) await speakers.settled(id)
      const linesOf = (r: TranscribeResult) => {
        const lines = source === 'system' ? speakers.split(id, r.text, r.words ?? []) : [{ person: null, text: r.text }]
        return lines.map((l) => labelFor(source, l.person) + l.text)
      }
      const added = results.map((r) => ({ model: r.model, text: linesOf(r).join('\n') }))
      if (added[0]) timesRef.current.push(...timeLines(added[0].text.split('\n').map((l) => l.trim()), startMs, endMs))
      setTranscripts((prev) => {
        const next = { ...prev }
        for (const r of added) next[r.model] = (next[r.model] ? next[r.model] + '\n' : '') + r.text
        return next
      })
      const lang = results.find((r) => r.language)?.language
      if (lang) setDetectedLanguage(lang)
      if (understandingActive && results[0]?.text.trim()) pushTranscriptChunk(added[0].text)
    }, source, id)
  }, [enqueueChunk, understandingActive, pushTranscriptChunk, labelFor, speakers])

  const handleMerge = useCallback(async (results: TranscribeResult[]) => {
    setMergeError(null)
    setTranscripts((prev) => ({ ...prev, merged: '' }))
    await window.electronAPI.mergeTranscripts(results).catch(console.error)
  }, [])

  const {
    start, stop, peekPhrases, isRecording, error: captureError,
    nativeStatus, audioLevel, micMuted, speakerMuted, toggleMicMute, toggleSpeakerMute,
  } = useAudioCapture(handleNewChunk, dropDraft, speakers.push)

  useEffect(() => {
    if (!isRecording) return
    const timer = setInterval(() => {
      const phrases = peekPhrases()
      for (const p of phrases) if (p.source === 'system') speakers.note(p.id, p.startMs, null)
      updateDrafts(phrases)
    }, 50)
    return () => clearInterval(timer)
  }, [isRecording, updateDrafts, peekPhrases, speakers])

  useEffect(() => { isRecordingRef.current = isRecording }, [isRecording])

  useEffect(() => { window.electronAPI.setAutoReport(autoReport).catch(console.error) }, [autoReport])

  useEffect(() => {
    if (!showReport) return
    const close = (event: MouseEvent) => {
      if (!reportRef.current?.contains(event.target as Node | null)) setShowReport(false)
    }
    document.addEventListener('click', close, { capture: true })
    return () => document.removeEventListener('click', close, { capture: true })
  }, [showReport])

  // Pause/resume LLM threads based on recording state
  useEffect(() => {
    if (!understandingActive) return
    if (isRecording) {
      window.electronAPI.resumeUnderstandingSession().catch(console.error)
    } else {
      window.electronAPI.pauseUnderstandingSession().catch(console.error)
    }
  }, [isRecording, understandingActive])

  // Load the speech models as soon as the app opens; recording waits for them
  useEffect(() => {
    window.electronAPI.prepareTranscriber().then(setEngine).catch(() => setEngine({ loading: false, done: 1 }))
  }, [])

  const handleStart = useCallback(async () => {
    window.electronAPI.prepareTranscriber().catch(console.error)
    clockRef.current.offset = clockRef.current.end
    try { await start() } catch { /* surfaced via captureError */ }
  }, [start])

  const handleClear = useCallback(() => {
    setTranscripts({})
    setSummary('')
    timesRef.current = []
    // While recording, the subtitles start again from here
    clockRef.current = { offset: isRecordingRef.current ? clockRef.current.offset - clockRef.current.end : 0, end: 0 }
    speakers.reset()
    setConversationId((id) => id + 1)
    setDetectedLanguage(null)
    cancelTranscription()
    clearUnderstanding()
  }, [clearUnderstanding, cancelTranscription, speakers])

  const handleSave = useCallback(async (format: ExportFormat) => {
    const values = Object.values(transcripts).filter(Boolean)
    if (values.length === 0) return
    const talk = {
      title: s.export_title, date: new Date().toLocaleString(lang === 'pt' ? 'pt-BR' : 'en-US', { dateStyle: 'long', timeStyle: 'short' }),
      transcriptTitle: s.export_transcript, transcript: conversation, summary,
    }
    const content = {
      txt: () => toText(talk, values.join('\n\n---\n\n')),
      md: () => toMarkdown(talk),
      pdf: () => toHtml(talk),
      // A merged text has lines of its own, without times
      srt: () => toSrt(Object.entries(transcripts).find(([name, text]) => name !== 'merged' && text)?.[1] ?? conversation, timesRef.current),
    }[format]()
    const result = await window.electronAPI.saveFile(content, format).catch(() => 'failed')
    if (result === 'failed') alert(s.err_save_transcript_failed)
  }, [transcripts, conversation, summary, lang, s])

  const selectedModels = useMemo(() => models.filter((m) => m.selected), [models])
  const hasWhisperModels = selectedModels.length > 0 && selectedModels.every((m) => m.exists && m.downloadPct === undefined)
  const isModelReady = hasWhisperModels
  const initializationError = modelsError || systemStatsError || understandingError || ollamaError
  const activeError = initializationError || captureError || transcriptionError
  const status = useMemo<'idle' | 'recording' | 'transcribing' | 'error'>(() => {
    if (activeError) return 'error'
    if (isRecording) return 'recording'
    if (isTranscribing) return 'transcribing'
    return 'idle'
  }, [activeError, isRecording, isTranscribing])

  return (
    <div
      className="h-screen flex flex-col"
      style={{ backgroundColor: 'var(--bg-primary)', color: 'var(--text-primary)', ['--fs' as string]: `${fontSize}px` }}
    >
      <Toolbar
        status={status}
        errorMessage={activeError}
        onStart={handleStart}
        onStop={stop}
        onClear={handleClear}
        onSave={handleSave}
        onSummary={() => { if (conversation.trim()) setShowSummary(true) }}
        onToggleHistory={() => setShowHistory((v) => !v)}
        historyOpen={showHistory}
        disabled={!isModelReady || (engine.loading && !isRecording)}
        fontSize={fontSize}
        onFontSizeDecrease={() => handleFontSizeChange(-1)}
        onFontSizeReset={() => handleFontSizeChange(0)}
        onFontSizeIncrease={() => handleFontSizeChange(1)}
      />

      {showHistory && <HistoryPanel onClose={() => setShowHistory(false)} />}

      <div
        className="flex items-center gap-4 px-4 border-b"
        style={{ borderColor: 'var(--border-color)', backgroundColor: 'var(--bg-secondary)', height: 36 }}
      >
        <div className="flex items-center gap-1.5 flex-shrink-0">
          <button
            onClick={toggleMicMute}
            title={micMuted ? s.tip_unmute_mic : s.tip_mute_mic}
            className="p-1.5 rounded-md transition-opacity hover:opacity-70"
            style={{
              backgroundColor: micMuted ? 'rgba(255,69,58,0.15)' : 'var(--bg-tertiary)',
              color: micMuted ? 'var(--color-error)' : 'var(--text-secondary)',
              border: `1px solid ${micMuted ? 'var(--color-error)' : 'var(--border-color)'}`,
            }}
          >
            {micMuted ? (
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="1" y1="1" x2="23" y2="23"/>
                <path d="M9 9v3a3 3 0 0 0 5.12 2.12M15 9.34V4a3 3 0 0 0-5.94-.6"/>
                <path d="M17 16.95A7 7 0 0 1 5 12v-2m14 0v2a7 7 0 0 1-.11 1.23"/>
                <line x1="12" y1="19" x2="12" y2="23"/>
                <line x1="8" y1="23" x2="16" y2="23"/>
              </svg>
            ) : (
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/>
                <path d="M19 10v2a7 7 0 0 1-14 0v-2"/>
                <line x1="12" y1="19" x2="12" y2="23"/>
                <line x1="8" y1="23" x2="16" y2="23"/>
              </svg>
            )}
          </button>
          <button
            onClick={toggleSpeakerMute}
            title={speakerMuted ? s.tip_unmute_speaker : s.tip_mute_speaker}
            className="p-1.5 rounded-md transition-opacity hover:opacity-70"
            style={{
              backgroundColor: speakerMuted ? 'rgba(255,69,58,0.15)' : 'var(--bg-tertiary)',
              color: speakerMuted ? 'var(--color-error)' : 'var(--text-secondary)',
              border: `1px solid ${speakerMuted ? 'var(--color-error)' : 'var(--border-color)'}`,
            }}
          >
            {speakerMuted ? (
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>
                <line x1="23" y1="9" x2="17" y2="15"/>
                <line x1="17" y1="9" x2="23" y2="15"/>
              </svg>
            ) : (
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>
                <path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>
                <path d="M15.54 8.46a5 5 0 0 1 0 7.07"/>
              </svg>
            )}
          </button>
        </div>

        <AudioMeter level={audioLevel} isActive={isRecording} wide />
        {nativeAudio && !isRecording && window.electronAPI.platform === 'darwin' && (
          <button
            onClick={onAudioTest}
            className="text-xs flex-shrink-0 transition-opacity hover:opacity-70"
            style={{ color: 'var(--text-secondary)' }}
          >
            {s.btn_audio_test}
          </button>
        )}
        <div className="flex-1" />

        <div className="flex items-center gap-2 flex-shrink-0 pl-2">
          <span
            className="text-xs px-2 py-0.5 rounded-full"
            style={{ backgroundColor: 'rgba(48,209,88,0.08)', color: 'rgb(48,209,88)', border: '1px solid rgba(48,209,88,0.2)' }}
          >
            whisper turbo
          </span>

          {detectedLanguage && (
            <span
              className="text-xs px-1.5 py-0.5 rounded font-mono uppercase"
              style={{
                backgroundColor: 'rgba(10,132,255,0.12)',
                color: 'var(--color-primary)',
                border: '1px solid rgba(10,132,255,0.25)',
                letterSpacing: '0.05em',
              }}
              title={s.label_detected_language(detectedLanguage)}
            >
              {detectedLanguage.slice(0, 2)}
            </span>
          )}

          <button
            onClick={() => setShowAssistantSettings(true)}
            title={s.ai_title}
            className="text-xs px-2 py-0.5 rounded-full transition-opacity hover:opacity-70"
            style={{
              color: assistant.provider === 'local' ? 'var(--text-secondary)' : 'var(--color-warning)',
              backgroundColor: 'var(--bg-tertiary)', border: '1px solid var(--border-color)',
            }}
          >
            {assistant.provider === 'local' ? (window.electronAPI.platform === 'darwin' ? s.ai_local : 'Local') : PROVIDER_NAMES[assistant.provider]}
          </button>

          <div className="relative" ref={ollamaPickerRef}>
            <button
              onClick={(e) => { e.stopPropagation(); setShowModelPicker(false); setShowOllamaPicker((v) => !v) }}
              className="flex items-center gap-1 text-xs px-2 py-0.5 rounded-full transition-opacity hover:opacity-70"
              style={{ color: 'var(--text-secondary)', backgroundColor: 'var(--bg-tertiary)', border: '1px solid var(--border-color)' }}
              title="AI understanding model"
            >
              <span>{ollamaModel || 'Ollama'}</span>
            </button>
            {showOllamaPicker && (
              <OllamaManager
                models={ollamaModels}
                currentModel={ollamaModel}
                onSetModel={(m) => { setOllamaModel(m) }}
                onRefresh={ollamaRefresh}
                onClose={() => setShowOllamaPicker(false)}
              />
            )}
          </div>

          <div className="relative" ref={reportRef}>
            <button
              onClick={() => setShowReport((v) => !v)}
              aria-expanded={showReport}
              className="text-xs transition-opacity hover:opacity-70"
              style={{ color: 'var(--text-secondary)' }}
            >
              {s.btn_report}
            </button>
            {showReport && <ReportPanel auto={autoReport} onAutoChange={setAutoReport} />}
          </div>

          {systemStats && (
            <span className="text-xs" style={{ color: 'var(--text-tertiary)' }}>
              {s.label_gb_free(String(Math.round(systemStats.freeMb / 1024 * 10) / 10))}
            </span>
          )}

        </div>
      </div>

      {showSummary && (
        <SummaryDialog
          provider={assistant.provider}
          transcript={conversation}
          summary={summary}
          onSummary={setSummary}
          onConfigure={() => { setShowSummary(false); setShowAssistantSettings(true) }}
          onClose={() => setShowSummary(false)}
        />
      )}

      {showAssistantSettings && <AssistantSettingsDialog onClose={() => setShowAssistantSettings(false)} />}

      {engine.loading && !isRecording && (
        <div
          role="status"
          className="px-4 py-1.5 text-xs border-b"
          style={{ borderColor: 'var(--border-color)', color: 'var(--text-secondary)' }}
        >
          {s.msg_preparing(Math.round(engine.done * 100))}
        </div>
      )}

      {isRecording && nativeStatus && (!nativeStatus.mic || !nativeStatus.system) && (
        <div
          role="alert"
          className="px-4 py-1.5 text-xs border-b"
          style={{ borderColor: 'var(--border-color)', color: 'var(--color-warning)' }}
        >
          {[!nativeStatus.mic && s.warn_mic_off, !nativeStatus.system && s.warn_system_off].filter(Boolean).join(' ')}
        </div>
      )}

      <div className="flex-1 overflow-hidden flex">
        <div style={{ width: understandingWidth, flexShrink: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          {assistant.state !== 'unsupported' && (
            <AskPanel key={conversationId} status={assistant} transcript={conversation} onConfigure={() => setShowAssistantSettings(true)} />
          )}
          {/* Automatic answers need Ollama */}
          {(assistant.state === 'unsupported' || ollamaModels.length > 0) && (
            <div className="flex-1 min-h-0">
              <UnderstandingPanel
                questionContext={questionContext}
                answerContext={answerContext}
                threadStatuses={threadStatuses}
                liveCharsOffset={liveCharsOffset}
                isActive={understandingActive}
              />
            </div>
          )}
        </div>
        {/* Draggable resize divider */}
        <div
          onMouseDown={handleDividerMouseDown}
          className="flex-shrink-0 transition-colors hover:bg-blue-500"
          style={{ width: 4, cursor: 'col-resize', backgroundColor: 'var(--border-color)' }}
        />
        <TranscriptColumns
          transcripts={transcripts}
          drafts={Object.values(drafts)}
          draftLabel={draftLabel}
          selectedModels={selectedModels}
          onMerge={handleMerge}
          onChangeTranscripts={setTranscripts}
          mergeError={mergeError}
        />
      </div>
    </div>
  )
}

export default App
