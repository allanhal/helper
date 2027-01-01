import { useState, useCallback, useRef } from 'react'
import { useI18n } from '../i18n'

interface Job {
  chunk: Float32Array
  source?: AudioSource
  onResult: (results: TranscribeResult[]) => void
}

export function useTranscription() {
  const { s } = useI18n()
  const [isTranscribing, setIsTranscribing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Replaced on cancel, which also orphans the loop working through the old queue.
  // Each job keeps its own callback: it carries the speaker the chunk belongs to.
  const queueRef = useRef<Job[]>([])
  const busyQueueRef = useRef<Job[] | null>(null)

  const enqueueChunk = useCallback((chunk: Float32Array, onResult: Job['onResult'], source?: AudioSource) => {
    const queue = queueRef.current
    queue.push({ chunk, source, onResult })
    if (busyQueueRef.current === queue) return
    busyQueueRef.current = queue
    setError(null)
    setIsTranscribing(true)

    ;(async () => {
      for (let job = queue.shift(); job; job = queue.shift()) {
        try {
          const results = await window.electronAPI.transcribe(job.chunk, job.source)
          if (queueRef.current !== queue) return
          job.onResult(results)
        } catch (err) {
          if (queueRef.current !== queue) return
          const message = (err instanceof Error && err.message) || s.err_transcription_failed
          window.electronAPI.log('error', 'Transcription error', message)
          setError(message)
        }
      }
      busyQueueRef.current = null
      setIsTranscribing(false)
    })()
  }, [s.err_transcription_failed])

  const cancelTranscription = useCallback(() => {
    queueRef.current = []
    busyQueueRef.current = null
    setIsTranscribing(false)
    setError(null)
  }, [])

  return {
    enqueueChunk,
    cancelTranscription,
    isTranscribing,
    error,
  }
}
