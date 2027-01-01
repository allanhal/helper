import { useState, useCallback, useEffect, useRef } from 'react'
import { useI18n } from '../i18n'
import { createAudioChunker, pcm16ToFloat32, TARGET_SAMPLE_RATE, type AudioChunker, type OpenPhrase } from '../utils/audioChunker'

const AUDIO_DEBUG = import.meta.env.VITE_AUDIO_DEBUG === '1'
const AUDIO_DEBUG_FLUSH_INTERVAL = 32

export interface AudioDevice {
  deviceId: string
  label: string
  type: 'system' | 'input'
}

interface AudioDebugStats {
  processedBuffers: number
  emittedChunks: number
  skippedSilentChunks: number
  rmsSum: number
  maxRms: number
}

const EMPTY_AUDIO_DEBUG_STATS: AudioDebugStats = {
  processedBuffers: 0,
  emittedChunks: 0,
  skippedSilentChunks: 0,
  rmsSum: 0,
  maxRms: 0,
}

/** 'mixed' is the browser-capture fallback, where mic and system audio share one track. */
type Track = AudioSource | 'mixed'

/**
 * Captures system audio and the mic. On macOS 14.2+ this uses the native helper, which keeps
 * them as separate tracks; elsewhere it uses browser capture and chunks carry no source.
 */
export type SpokenPhrase = OpenPhrase & { source?: AudioSource }

export function useAudioCapture(onChunk: (chunk: Float32Array, source?: AudioSource) => void) {
  const { s } = useI18n()
  const [isRecording, setIsRecording] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [audioLevel, setAudioLevel] = useState(0)
  const [micMuted, setMicMuted] = useState(false)
  const [speakerMuted, setSpeakerMuted] = useState(false)

  const audioContextRef = useRef<AudioContext | null>(null)
  const processorRef = useRef<ScriptProcessorNode | null>(null)
  const systemStreamRef = useRef<MediaStream | null>(null)
  const micStreamRef = useRef<MediaStream | null>(null)
  const chunkersRef = useRef<Partial<Record<Track, AudioChunker>>>({})
  const onChunkRef = useRef(onChunk)
  const mutedRef = useRef({ mic: false, system: false })
  // Set while the native helper is in use; calling it unsubscribes and stops the helper.
  const stopNativeRef = useRef<(() => void) | null>(null)
  const startIdRef = useRef(0)
  const [nativeStatus, setNativeStatus] = useState<NativeAudioStatus | null>(null)

  const audioDebugStatsRef = useRef<AudioDebugStats>({ ...EMPTY_AUDIO_DEBUG_STATS })
  const smoothedLevelRef = useRef<Partial<Record<Track, number>>>({})

  useEffect(() => { onChunkRef.current = onChunk }, [onChunk])
  useEffect(() => { mutedRef.current = { mic: micMuted, system: speakerMuted } }, [micMuted, speakerMuted])

  const flushAudioDebugStats = useCallback((reason: 'interval' | 'stop') => {
    if (!AUDIO_DEBUG) return

    const stats = audioDebugStatsRef.current
    if (stats.processedBuffers === 0 && stats.emittedChunks === 0 && stats.skippedSilentChunks === 0) return

    window.electronAPI.log('info', 'Audio debug summary', {
      reason,
      processedBuffers: stats.processedBuffers,
      emittedChunks: stats.emittedChunks,
      skippedSilentChunks: stats.skippedSilentChunks,
      avgRms: stats.processedBuffers > 0 ? (stats.rmsSum / stats.processedBuffers).toFixed(6) : '0.000000',
      maxRms: stats.maxRms.toFixed(6),
    })

    audioDebugStatsRef.current = { ...EMPTY_AUDIO_DEBUG_STATS }
  }, [])

  const processAudio = useCallback((input: Float32Array, track: Track) => {
    const chunker = chunkersRef.current[track] ??= createAudioChunker(
      (chunk) => {
        if (AUDIO_DEBUG) audioDebugStatsRef.current.emittedChunks++
        onChunkRef.current(chunk, track === 'mixed' ? undefined : track)
      },
      () => { if (AUDIO_DEBUG) audioDebugStatsRef.current.skippedSilentChunks++ },
    )
    const rms = chunker.push(input)

    // Update audio level meter (smoothed per track, showing the louder one)
    const target = Math.min(1, rms * 6)
    const previous = smoothedLevelRef.current[track] ?? 0
    smoothedLevelRef.current[track] = target > previous
      ? target * 0.8 + previous * 0.2
      : target * 0.1 + previous * 0.9
    setAudioLevel(Math.max(...Object.values(smoothedLevelRef.current)))

    if (AUDIO_DEBUG) {
      const stats = audioDebugStatsRef.current
      stats.processedBuffers++
      stats.rmsSum += rms
      stats.maxRms = Math.max(stats.maxRms, rms)
      if (stats.processedBuffers % AUDIO_DEBUG_FLUSH_INTERVAL === 0) {
        flushAudioDebugStats('interval')
      }
    }
  }, [flushAudioDebugStats])

  const releaseNative = useCallback(() => {
    stopNativeRef.current?.()
    stopNativeRef.current = null
  }, [])

  const startNative = useCallback(async (startId: number) => {
    const unsubFrame = window.electronAPI.onNativeAudioFrame(({ source, pcm }) => {
      const samples = pcm16ToFloat32(pcm)
      // Muted tracks still run as silence, so audio from before and after isn't joined
      if (mutedRef.current[source]) samples.fill(0)
      processAudio(samples, source)
    })
    const unsubStatus = window.electronAPI.onNativeAudioStatus(setNativeStatus)
    stopNativeRef.current = () => {
      unsubFrame()
      unsubStatus()
      window.electronAPI.stopNativeAudio().catch(console.error)
    }
    const status = await window.electronAPI.startNativeAudio()
    if (startId !== startIdRef.current) return
    setNativeStatus(status)
    if (!status.system && !status.mic) {
      const reasons = Object.values(status.errors).filter(Boolean).join('; ')
      throw new Error(reasons ? `${s.err_no_audio_sources} (${reasons})` : s.err_no_audio_sources)
    }
    setIsRecording(true)
  }, [processAudio, s.err_no_audio_sources])

  const start = useCallback(async () => {
    setError(null)
    audioDebugStatsRef.current = { ...EMPTY_AUDIO_DEBUG_STATS }
    const startId = ++startIdRef.current
    releaseNative()
    chunkersRef.current = {}
    smoothedLevelRef.current = {}

    try {
      if (await window.electronAPI.nativeAudioAvailable()) {
        if (startId === startIdRef.current) await startNative(startId)
        return
      }

      const audioContext = new window.AudioContext({
        sampleRate: TARGET_SAMPLE_RATE,
      })
      audioContextRef.current = audioContext

      const processor = audioContext.createScriptProcessor(4096, 1, 1)
      processorRef.current = processor

      // Silent gain — ScriptProcessorNode requires destination connection to fire
      const silentGain = audioContext.createGain()
      silentGain.gain.value = 0
      processor.connect(silentGain)
      silentGain.connect(audioContext.destination)

      processor.onaudioprocess = (event: AudioProcessingEvent) => {
        processAudio(event.inputBuffer.getChannelData(0), 'mixed')
      }

      // --- System audio (speaker output) ---
      try {
        const sourceId = await window.electronAPI.getDesktopSourceId()
        const sysStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            mandatory: {
              chromeMediaSource: 'desktop',
              chromeMediaSourceId: sourceId,
            },
          } as any,
          video: {
            mandatory: {
              chromeMediaSource: 'desktop',
              chromeMediaSourceId: sourceId,
            },
          } as any,
        })
        sysStream.getVideoTracks().forEach(t => t.stop())
        // Apply current mute state
        sysStream.getAudioTracks().forEach(t => { t.enabled = !speakerMuted })
        systemStreamRef.current = sysStream
        const sysSource = audioContext.createMediaStreamSource(sysStream)
        sysSource.connect(processor)
        window.electronAPI.log('info', 'System audio stream started')
      } catch (err: any) {
        window.electronAPI.log('warn', 'System audio unavailable: ' + err.message)
        if (err.message?.includes('SCREEN_PERMISSION_REQUIRED')) {
          window.electronAPI.log('info', 'Opening Screen Recording settings for user')
          window.electronAPI.openScreenRecordingSettings()
        }
      }

      // --- Microphone ---
      try {
        const micStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
          video: false,
        })
        // Apply current mute state
        micStream.getAudioTracks().forEach(t => { t.enabled = !micMuted })
        micStreamRef.current = micStream
        const micSource = audioContext.createMediaStreamSource(micStream)
        micSource.connect(processor)
        const tracks = micStream.getAudioTracks()
        const label = tracks[0]?.label ?? 'unknown'
        const settings = tracks[0]?.getSettings()
        window.electronAPI.log('info', `Mic stream started: "${label}" sampleRate=${settings?.sampleRate} channelCount=${settings?.channelCount}`)
      } catch (err: any) {
        window.electronAPI.log('error', 'Mic unavailable: ' + err.message)
      }

      const hasSys = !!systemStreamRef.current
      const hasMic = !!micStreamRef.current
      window.electronAPI.log('info', `Audio sources: system=${hasSys} mic=${hasMic}`)

      if (!hasSys && !hasMic) {
        throw new Error(s.err_no_audio_sources)
      }

      setIsRecording(true)
      window.electronAPI.log('info', 'Recording started')
    } catch (err: any) {
      releaseNative()
      const message = err.message || s.err_audio_capture_start
      window.electronAPI.log('error', 'Audio capture failed', message)
      setError(message)
      throw err
    }
  }, [processAudio, startNative, releaseNative, micMuted, speakerMuted, s.err_audio_capture_start, s.err_no_audio_sources])

  const stop = useCallback(() => {
    flushAudioDebugStats('stop')
    startIdRef.current++
    releaseNative()
    setNativeStatus(null)
    for (const chunker of Object.values(chunkersRef.current)) chunker.flush()
    if (systemStreamRef.current) {
      systemStreamRef.current.getTracks().forEach(t => t.stop())
      systemStreamRef.current = null
    }
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach(t => t.stop())
      micStreamRef.current = null
    }
    if (processorRef.current) {
      processorRef.current.disconnect()
      processorRef.current = null
    }
    if (audioContextRef.current) {
      audioContextRef.current.close()
      audioContextRef.current = null
    }
    chunkersRef.current = {}
    smoothedLevelRef.current = {}
    setAudioLevel(0)
    setIsRecording(false)
  }, [flushAudioDebugStats, releaseNative])

  /** What is being said right now, per speaker. */
  const peekPhrases = useCallback((): SpokenPhrase[] =>
    (Object.entries(chunkersRef.current) as Array<[Track, AudioChunker]>).flatMap(([track, chunker]) => {
      const phrase = chunker.peek()
      return phrase ? [{ ...phrase, source: track === 'mixed' ? undefined : track }] : []
    }), [])

  const toggleMicMute = useCallback(() => {
    setMicMuted(prev => {
      const next = !prev
      micStreamRef.current?.getAudioTracks().forEach(t => { t.enabled = !next })
      return next
    })
  }, [])

  const toggleSpeakerMute = useCallback(() => {
    setSpeakerMuted(prev => {
      const next = !prev
      systemStreamRef.current?.getAudioTracks().forEach(t => { t.enabled = !next })
      return next
    })
  }, [])

  useEffect(() => {
    return () => { stop() }
  }, [stop])

  return {
    start,
    stop,
    peekPhrases,
    isRecording,
    error,
    nativeStatus,
    audioLevel,
    micMuted,
    speakerMuted,
    toggleMicMute,
    toggleSpeakerMute,
    // kept for compatibility, no longer used by UI
    audioDevices: [] as AudioDevice[],
    selectedDeviceId: '__system__',
    setSelectedDeviceId: () => {},
  }
}
