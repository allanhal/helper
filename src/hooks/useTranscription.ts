import { useState, useCallback, useRef } from 'react'
import { useI18n } from '../i18n'
import type { SpokenPhrase } from './useAudioCapture'

interface Job {
  chunk: Float32Array
  source?: AudioSource
  queuedAt: number
  onResult: (results: TranscribeResult[]) => void
}

export interface Draft {
  source?: AudioSource
  text: string
}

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

  // Drafts: the unfinished phrase, transcribed again and again so words appear while people talk.
  // They only use time the engine would spend idle; finished phrases always go first.
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const draftRef = useRef({ busy: false, nextAt: 0, seen: {} as Record<string, { id: number; samples: number; at: number }> })
  const finishedRef = useRef<Record<string, number>>({})

  const dropDraft = useCallback((source?: AudioSource) => {
    const key = keyOf(source)
    finishedRef.current[key] = (finishedRef.current[key] ?? 0) + 1
    setDrafts((prev) => {
      if (!(key in prev)) return prev
      const next = { ...prev }
      delete next[key]
      return next
    })
  }, [])

  const updateDrafts = useCallback(async (phrases: SpokenPhrase[]) => {
    const state = draftRef.current
    if (state.busy || performance.now() < state.nextAt) return
    if (busyQueueRef.current === queueRef.current) return
    const [phrase] = phrases
      .filter((p) => {
        const seen = state.seen[keyOf(p.source)]
        return seen?.id !== p.id || p.samples - seen.samples >= DRAFT_MIN_NEW_SAMPLES
      })
      .sort((a, b) => (state.seen[keyOf(a.source)]?.at ?? 0) - (state.seen[keyOf(b.source)]?.at ?? 0))
    if (!phrase) return

    const key = keyOf(phrase.source)
    const queue = queueRef.current
    const finished = finishedRef.current[key]
    const started = performance.now()
    state.busy = true
    state.seen[key] = { id: phrase.id, samples: phrase.samples, at: started }
    try {
      const text = await window.electronAPI.transcribeDraft(phrase.read(), phrase.source)
      // The final text may have arrived first
      if (text && queueRef.current === queue && finishedRef.current[key] === finished) {
        setDrafts((prev) => ({ ...prev, [key]: { source: phrase.source, text } }))
      }
    } catch { /* the finished phrase reports any real problem */ } finally {
      const took = performance.now() - started
      // On a slow computer, leave room for finished phrases
      state.nextAt = performance.now() + (took > SLOW_DRAFT_MS ? took : Math.max(DRAFT_MIN_GAP_MS, took / 5))
      state.busy = false
    }
  }, [])

  const enqueueChunk = useCallback((chunk: Float32Array, onResult: Job['onResult'], source?: AudioSource) => {
    const queue = queueRef.current
    queue.push({ chunk, source, queuedAt: performance.now(), onResult })
    if (busyQueueRef.current === queue) return
    busyQueueRef.current = queue
    setError(null)
    setIsTranscribing(true)

    ;(async () => {
      for (let job = queue.shift(); job; job = queue.shift()) {
        try {
          const results = await window.electronAPI.transcribe(job.chunk, job.source, performance.now() - job.queuedAt)
          if (queueRef.current !== queue) return
          job.onResult(results)
          dropDraft(job.source)
        } catch (err) {
          if (queueRef.current !== queue) return
          const message = (err instanceof Error && err.message) || s.err_transcription_failed
          window.electronAPI.log('error', 'Transcription error', message)
          setError(message)
          dropDraft(job.source)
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
