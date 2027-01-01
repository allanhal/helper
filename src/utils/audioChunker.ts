export const TARGET_SAMPLE_RATE = 16000
const FRAME = 320 // 20 ms
const PRE_ROLL_FRAMES = 15 // keeps the soft start of the first word
const END_SILENCE_FRAMES = 35 // a 700 ms pause ends a phrase
const TAIL_FRAMES = 15
const MIN_VOICED_FRAMES = 8 // shorter sounds are clicks, not words
const MAX_FRAMES = 700 // 14 s
const CUT_WINDOW_FRAMES = 200 // without a pause, cut at the quietest moment of the last 4 s
const MIN_SAMPLES = TARGET_SAMPLE_RATE * 1.1 // Whisper ignores clips under 1 s
// Speech must stand out from the track's own background noise, within these bounds
const MIN_THRESHOLD = 0.002
const MAX_THRESHOLD = 0.015
const NOISE_RATIO = 2.5
const NOISE_RISE = 1.004
// High-pass filter — removes DC offset and low-frequency rumble
const HP_ALPHA = 0.995

function rmsOf(samples: Float32Array): number {
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
  return samples.length > 0 ? Math.sqrt(sum / samples.length) : 0
}

interface Frame {
  samples: Float32Array
  rms: number
  voiced: boolean
}

/** Filters one audio track and cuts it into phrases at natural pauses, dropping silence. */
export function createAudioChunker(
  onChunk: (chunk: Float32Array) => void,
  onDiscard?: () => void,
) {
  let partial = new Float32Array(FRAME)
  let filled = 0
  let prevInput = 0
  let prevOutput = 0
  let noise = MIN_THRESHOLD
  let speaking = false
  let frames: Frame[] = [] // the pre-roll until speech starts, then the phrase
  let silentRun = 0

  const emit = (phrase: Frame[]) => {
    if (phrase.filter((f) => f.voiced).length < MIN_VOICED_FRAMES) {
      onDiscard?.()
      return
    }
    const chunk = new Float32Array(Math.max(phrase.length * FRAME, MIN_SAMPLES))
    phrase.forEach((f, i) => chunk.set(f.samples, i * FRAME))
    onChunk(chunk)
  }

  const handleFrame = (samples: Float32Array) => {
    const rms = rmsOf(samples)
    noise = Math.max(1e-5, Math.min(rms, noise * NOISE_RISE))
    const threshold = Math.min(MAX_THRESHOLD, Math.max(MIN_THRESHOLD, noise * NOISE_RATIO))
    // Once speaking, a lower bar keeps soft word endings
    const voiced = rms >= (speaking ? threshold * 0.6 : threshold)
    frames.push({ samples, rms, voiced })

    if (!speaking) {
      if (!voiced) {
        if (frames.length > PRE_ROLL_FRAMES) frames.shift()
        return
      }
      speaking = true
    }

    silentRun = voiced ? 0 : silentRun + 1
    if (silentRun >= END_SILENCE_FRAMES) {
      emit(frames.slice(0, frames.length - silentRun + TAIL_FRAMES))
      frames = frames.slice(-PRE_ROLL_FRAMES)
      speaking = false
      silentRun = 0
    } else if (frames.length >= MAX_FRAMES) {
      let cut = frames.length - CUT_WINDOW_FRAMES
      for (let i = cut; i < frames.length; i++) if (frames[i].rms < frames[cut].rms) cut = i
      emit(frames.slice(0, cut))
      frames = frames.slice(cut)
    }
  }

  return {
    /** Returns the RMS of the filtered input, for metering. */
    push(input: Float32Array): number {
      let sum = 0
      for (let i = 0; i < input.length; i++) {
        // y[n] = α * (y[n-1] + x[n] - x[n-1])
        prevOutput = HP_ALPHA * (prevOutput + input[i] - prevInput)
        prevInput = input[i]
        sum += prevOutput * prevOutput
        partial[filled++] = prevOutput
        if (filled === FRAME) {
          const full = partial
          partial = new Float32Array(FRAME)
          filled = 0
          handleFrame(full)
        }
      }
      return input.length > 0 ? Math.sqrt(sum / input.length) : 0
    },
    /** Emits the phrase in progress, so stopping mid-sentence keeps the last words. */
    flush() {
      if (speaking) emit(frames)
      frames = []
      speaking = false
      silentRun = 0
    },
  }
}

export type AudioChunker = ReturnType<typeof createAudioChunker>

export function pcm16ToFloat32(pcm: Uint8Array): Float32Array {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  const samples = new Float32Array(pcm.byteLength >> 1)
  for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 0x8000
  return samples
}
