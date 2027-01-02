import { useState, useCallback, useEffect, useRef } from 'react'
import { useI18n } from '../i18n'
import { createAudioHistory, echoShare, type AudioHistory } from '../utils/echo'
import { createAudioChunker, FRAME, pcm16ToFloat32, TARGET_SAMPLE_RATE, type AudioChunker, type OpenPhrase } from '../utils/audioChunker'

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
export type SpokenPhrase = OpenPhrase & { source?: AudioSource; startMs: number }

/** Where a phrase is, counted from the start of the recording on its own track */
export interface PhraseTime {
  startMs: number
  endMs: number
}

// Measured with quiet speech on real MacBook speakers: echo alone scores 0.78 to 1,
// and at most 0.47 once someone speaks over it. An M5 MacBook Air scored echoes down to 0.64
const ECHO_SHARE = 0.6
const ECHO_CHECK_FRAMES = 35
const ECHO_RECHECK_FRAMES = 25
const AUDIBLE = 0.0005
const FRAME_MS = FRAME / TARGET_SAMPLE_RATE * 1000

interface FinishedPhrase {
  id: number
  chunk: Float32Array
  /** Real length; short chunks are padded */
  frameCount: number
  framesAgo: number
  /** Frames the track had received when the phrase was cut */
  seen: number
}

export function useAudioCapture(
  onChunk: (chunk: Float32Array, source: AudioSource | undefined, id: number, time: PhraseTime) => void,
  /** A phrase that will not be transcribed: a click, or the mic hearing the Mac */
  onDrop?: (id: number) => void,
  /** The Mac's audio without gaps. `atMs` counts from the start of the recording */
  onMacAudio?: (samples: Float32Array, atMs: number) => void,
) {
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
  const historyRef = useRef<Partial<Record<Track, AudioHistory>>>({})
  const finishedRef = useRef<FinishedPhrase[]>([])
  const framesRef = useRef<Float32Array[]>([])
  // Latest verdict on the mic's phrase in progress
  const micCheckRef = useRef({ id: 0, frames: 0, echo: false })
  const onChunkRef = useRef(onChunk)
  const onDropRef = useRef(onDrop)
  const onMacAudioRef = useRef(onMacAudio)
  const frameTotalsRef = useRef<Partial<Record<Track, number>>>({})
  const mutedRef = useRef({ mic: false, system: false })
  // Set while the native helper is in use; calling it unsubscribes and stops the helper.
  const stopNativeRef = useRef<(() => void) | null>(null)
  const startIdRef = useRef(0)
  const [nativeStatus, setNativeStatus] = useState<NativeAudioStatus | null>(null)

  const audioDebugStatsRef = useRef<AudioDebugStats>({ ...EMPTY_AUDIO_DEBUG_STATS })
  const smoothedLevelRef = useRef<Partial<Record<Track, number>>>({})

  useEffect(() => { onChunkRef.current = onChunk; onDropRef.current = onDrop; onMacAudioRef.current = onMacAudio }, [onChunk, onDrop, onMacAudio])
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

  /** How much of the mic's sound is the Mac's own audio, or null without system capture. */
  const micEchoShare = useCallback((end: number, frames: number): number | null => {
    const { mic, system } = historyRef.current
    return mic && system ? echoShare(mic, system, end, frames) : null
  }, [])

  const emitFinished = useCallback((track: Track) => {
    const history = historyRef.current[track] ??= createAudioHistory()
    const frames = framesRef.current.splice(0)
    const before = frameTotalsRef.current[track] ?? 0
    const total = before + frames.length
    frameTotalsRef.current[track] = total
    if (frames.length > 0) {
      history.add(frames, performance.now())
      if (track === 'system' && onMacAudioRef.current) {
        const joined = new Float32Array(frames.length * FRAME)
        frames.forEach((f, i) => joined.set(f, i * FRAME))
        onMacAudioRef.current(joined, before * FRAME_MS)
      }
    }
    for (const { id, chunk, frameCount, framesAgo, seen } of finishedRef.current.splice(0)) {
      const end = history.last() - framesAgo - (frames.length - seen)
      const share = track === 'mic' ? micEchoShare(end, Math.round(chunk.length / FRAME)) : null
      if (share !== null) {
        window.electronAPI.log('info', 'Mic phrase checked for echo', {
          seconds: +(chunk.length / TARGET_SAMPLE_RATE).toFixed(1), share: +share.toFixed(2), skipped: share >= ECHO_SHARE,
        })
      }
      if (share !== null && share >= ECHO_SHARE) onDropRef.current?.(id)
      else {
        const endFrame = total - framesAgo - (frames.length - seen)
        onChunkRef.current(chunk, track === 'mixed' ? undefined : track, id, {
          startMs: (endFrame - frameCount) * FRAME_MS, endMs: endFrame * FRAME_MS,
        })
      }
    }
  }, [micEchoShare])

  const processAudio = useCallback((input: Float32Array, track: Track) => {
    const chunker = chunkersRef.current[track] ??= createAudioChunker(
      (chunk, framesAgo, id, frameCount) => {
        if (AUDIO_DEBUG) audioDebugStatsRef.current.emittedChunks++
        finishedRef.current.push({ id, chunk, frameCount, framesAgo, seen: framesRef.current.length })
      },
      (id) => {
        if (AUDIO_DEBUG) audioDebugStatsRef.current.skippedSilentChunks++
        onDropRef.current?.(id)
      },
      (frame) => { framesRef.current.push(frame) },
    )
    const rms = chunker.push(input)
    emitFinished(track)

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
  }, [flushAudioDebugStats, emitFinished])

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
    historyRef.current = {}
    frameTotalsRef.current = {}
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
    for (const [track, chunker] of Object.entries(chunkersRef.current) as Array<[Track, AudioChunker]>) {
      chunker.flush()
      emitFinished(track)
    }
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
    historyRef.current = {}
    frameTotalsRef.current = {}
    smoothedLevelRef.current = {}
    setAudioLevel(0)
    setIsRecording(false)
  }, [flushAudioDebugStats, releaseNative, emitFinished])

  const micIsEcho = useCallback((phrase: OpenPhrase): boolean => {
    const { mic, system } = historyRef.current
    if (!mic || !system) return false
    const frames = phrase.samples / FRAME
    const check = micCheckRef.current
    if (frames < ECHO_CHECK_FRAMES) {
      // Too short to tell: wait only while the Mac is playing something
      return system.read(system.last(), ECHO_CHECK_FRAMES).some((v) => Math.abs(v) > AUDIBLE)
    }
    if (check.id !== phrase.id || frames - check.frames >= ECHO_RECHECK_FRAMES) {
      const echo = echoShare(mic, system, mic.last(), frames) >= ECHO_SHARE
      micCheckRef.current = { id: phrase.id, frames, echo }
      if (echo) onDropRef.current?.(phrase.id)
    }
    return micCheckRef.current.echo
  }, [])

  /** What is being said right now, per speaker. */
  const peekPhrases = useCallback((): SpokenPhrase[] =>
    (Object.entries(chunkersRef.current) as Array<[Track, AudioChunker]>).flatMap(([track, chunker]) => {
      const phrase = chunker.peek()
      if (!phrase) return []
      if (track === 'mic' && micIsEcho(phrase)) return []
      return [{ ...phrase, source: track === 'mixed' ? undefined : track,
        startMs: (frameTotalsRef.current[track] ?? 0) * FRAME_MS - phrase.samples / TARGET_SAMPLE_RATE * 1000 }]
    }), [micIsEcho])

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
