import { useState, useCallback, useEffect, useRef } from 'react'
import { useI18n } from '../i18n'
import type { SpokenPhrase } from './useAudioCapture'

interface Job {
  /** The phrase, to replace its draft */
  id: number
  chunk: Float32Array
  source?: AudioSource
  queuedAt: number
  onResult: (results: TranscribeResult[]) => void | Promise<void>
}

export interface Draft {
  /** The phrase it belongs to */
  id: number
  source?: AudioSource
  text: string
}

// Shorter starts of a phrase make Whisper guess
const DRAFT_MIN_SAMPLES = 12800 // 800 ms
const DRAFT_MIN_VOICED_FRAMES = 20
const DRAFT_MIN_NEW_SAMPLES = 4800 // 300 ms
const DRAFT_MIN_GAP_MS = 100
const SLOW_DRAFT_MS = 2500

const keyOf = (source?: AudioSource) => source ?? 'mixed'

export function useTranscription() {
  const { s } = useI18n()
  const [isTranscribing, setIsTranscribing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Replaced on cancel, which also orphans the loop working through the old queue.
  // Each job keeps its own callback: it carries the speaker the chunk belongs to.
  const queueRef = useRef<Job[]>([])
  const busyQueueRef = useRef<Job[] | null>(null)

  // Drafts show words while people talk; the finished phrase then replaces its draft.
  const [drafts, setDrafts] = useState<Record<number, Draft>>({})
  const doneRef = useRef(new Set<number>())
  const liveRef = useRef({ ready: false, sent: {} as Record<string, { id: number; samples: number }> })
  const whisperRef = useRef({ busy: false, nextAt: 0, seen: {} as Record<string, { id: number; samples: number; at: number }> })

  const showDraft = useCallback((id: number, draft: Omit<Draft, 'id'>) => {
    // The final text may have arrived first
    if (draft.text && !doneRef.current.has(id)) setDrafts((prev) => ({ ...prev, [id]: { ...draft, id } }))
  }, [])

  const dropDraft = useCallback((id: number) => {
    doneRef.current.add(id)
    setDrafts((prev) => {
      if (!(id in prev)) return prev
      const next = { ...prev }
      delete next[id]
      return next
    })
  }, [])

  useEffect(() => {
    const unsubReady = window.electronAPI.onLiveTextReady((ready) => { liveRef.current = { ready, sent: {} } })
    const unsubText = window.electronAPI.onLiveText(({ source, id, text }) => {
      showDraft(id, { source: source === 'mixed' ? undefined : source, text })
    })
    return () => { unsubReady(); unsubText() }
  }, [showDraft])

  // Fallback without the live engine: Whisper transcribes the unfinished phrase again and again,
  // using only time it would spend idle. Finished phrases always go first.
  const draftWithWhisper = useCallback(async (phrases: SpokenPhrase[]) => {
    const state = whisperRef.current
    if (state.busy || performance.now() < state.nextAt) return
    if (busyQueueRef.current === queueRef.current) return
    const [phrase] = phrases
      .filter((p) => {
        if (p.samples < DRAFT_MIN_SAMPLES || p.voicedFrames < DRAFT_MIN_VOICED_FRAMES) return false
        const seen = state.seen[keyOf(p.source)]
        return seen?.id !== p.id || p.samples - seen.samples >= DRAFT_MIN_NEW_SAMPLES
      })
      .sort((a, b) => (state.seen[keyOf(a.source)]?.at ?? 0) - (state.seen[keyOf(b.source)]?.at ?? 0))
    if (!phrase) return

    const queue = queueRef.current
    const started = performance.now()
    state.busy = true
    state.seen[keyOf(phrase.source)] = { id: phrase.id, samples: phrase.samples, at: started }
    try {
      const text = await window.electronAPI.transcribeDraft(phrase.read(), phrase.source)
      if (queueRef.current === queue) showDraft(phrase.id, { source: phrase.source, text })
    } catch { /* the finished phrase reports any real problem */ } finally {
      const took = performance.now() - started
      // On a slow computer, leave room for finished phrases
      state.nextAt = performance.now() + (took > SLOW_DRAFT_MS ? took : Math.max(DRAFT_MIN_GAP_MS, took / 5))
      state.busy = false
    }
  }, [showDraft])

  const updateDrafts = useCallback((phrases: SpokenPhrase[]) => {
    const live = liveRef.current
    if (!live.ready) {
      void draftWithWhisper(phrases)
      return
    }
    for (const phrase of phrases) {
      const key = keyOf(phrase.source)
      const offset = live.sent[key]?.id === phrase.id ? live.sent[key].samples : 0
      if (phrase.samples <= offset) continue
      window.electronAPI.pushLiveText(phrase.source, phrase.id, phrase.readFrom(offset))
      live.sent[key] = { id: phrase.id, samples: phrase.samples }
    }
  }, [draftWithWhisper])

  const enqueueChunk = useCallback((chunk: Float32Array, onResult: Job['onResult'], source: AudioSource | undefined, id: number) => {
    const live = liveRef.current
    if (live.ready) {
      // The end of the phrase: the live engine then decides whether it was speech at all
      const sent = live.sent[keyOf(source)]
      const offset = sent?.id === id ? sent.samples : 0
      window.electronAPI.pushLiveText(source, id, chunk.slice(offset), true)
    }
    const queue = queueRef.current
    queue.push({ id, chunk, source, queuedAt: performance.now(), onResult })
    if (busyQueueRef.current === queue) return
    busyQueueRef.current = queue
    setError(null)
    setIsTranscribing(true)

    ;(async () => {
      for (let job = queue.shift(); job; job = queue.shift()) {
        try {
          const results = await window.electronAPI.transcribe(job.chunk, job.source, performance.now() - job.queuedAt, job.id)
          if (queueRef.current !== queue) return
          await job.onResult(results)
          if (queueRef.current !== queue) return
          dropDraft(job.id)
        } catch (err) {
          if (queueRef.current !== queue) return
          const message = (err instanceof Error && err.message) || s.err_transcription_failed
          window.electronAPI.log('error', 'Transcription error', message)
          setError(message)
          dropDraft(job.id)
        }
      }
      busyQueueRef.current = null
      setIsTranscribing(false)
    })()
  }, [s.err_transcription_failed, dropDraft])

  const cancelTranscription = useCallback(() => {
    queueRef.current = []
    busyQueueRef.current = null
    setDrafts({})
    setIsTranscribing(false)
    setError(null)
  }, [])

  return {
    enqueueChunk,
    cancelTranscription,
    updateDrafts,
    dropDraft,
    drafts,
    isTranscribing,
    error,
  }
}
