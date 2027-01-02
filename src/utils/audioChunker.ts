export const TARGET_SAMPLE_RATE = 16000
export const FRAME = 320 // 20 ms
const PRE_ROLL_FRAMES = 15 // keeps the soft start of the first word
// A 600 ms pause ends a phrase. Once it's long, a breath is enough, so text keeps flowing.
const END_SILENCE_FRAMES = 30
const LONG_PHRASE_FRAMES = 200 // 4 s
const LONG_END_SILENCE_FRAMES = 13
const TAIL_FRAMES = 10
const MIN_VOICED_FRAMES = 8 // shorter sounds are clicks, not words
const MAX_FRAMES = 400 // 8 s
const CUT_WINDOW_FRAMES = 125 // without a pause, cut at the quietest moment of the last 2.5 s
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

// Centre of the quietest 140 ms. A single quiet frame can be the "p" inside a word.
function quietestFrame(frames: Frame[], from: number): number {
  const reach = 3
  let best = from
  let bestSum = Infinity
  for (let i = from; i < frames.length - reach; i++) {
    let sum = 0
    for (let j = i - reach; j <= i + reach; j++) sum += frames[j].rms
    if (sum < bestSum) { bestSum = sum; best = i }
  }
  return best
}

interface Frame {
  samples: Float32Array
  rms: number
  voiced: boolean
}

// Unique across tracks and recordings, so late text can never land in another phrase
let nextPhraseId = 1

/** The phrase being spoken right now. */
export interface OpenPhrase {
  /** Changes with every new phrase on the track */
  id: number
  samples: number
  voicedFrames: number
  read: () => Float32Array
  /** Only the sound after the first `offset` samples */
  readFrom: (offset: number) => Float32Array
}

const toSamples = (phrase: Frame[]) => {
  const chunk = new Float32Array(Math.max(phrase.length * FRAME, MIN_SAMPLES))
  phrase.forEach((f, i) => chunk.set(f.samples, i * FRAME))
  return chunk
}

/** Filters one audio track and cuts it into phrases at natural pauses, dropping silence. */
export function createAudioChunker(
  /** `framesAgo` is how long before the newest frame the phrase ended. */
  onChunk: (chunk: Float32Array, framesAgo: number, id: number, frameCount: number) => void,
  onDiscard?: (id: number) => void,
  onFrame?: (frame: Float32Array) => void,
) {
  let partial = new Float32Array(FRAME)
  let filled = 0
  let prevInput = 0
  let prevOutput = 0
  let noise = MIN_THRESHOLD
  let speaking = false
  let frames: Frame[] = [] // the pre-roll until speech starts, then the phrase
  let silentRun = 0
  let phraseId = nextPhraseId++

  const emit = (phrase: Frame[], framesAgo: number) => {
    const id = phraseId
    phraseId = nextPhraseId++
    if (phrase.filter((f) => f.voiced).length < MIN_VOICED_FRAMES) {
      onDiscard?.(id)
      return
    }
    onChunk(toSamples(phrase), framesAgo, id, phrase.length)
  }

  const handleFrame = (samples: Float32Array) => {
    const rms = rmsOf(samples)
    onFrame?.(samples)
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
    const pause = frames.length >= LONG_PHRASE_FRAMES ? LONG_END_SILENCE_FRAMES : END_SILENCE_FRAMES
    if (silentRun >= pause) {
      const end = frames.length - silentRun + TAIL_FRAMES
      emit(frames.slice(0, end), frames.length - end)
      frames = frames.slice(end).slice(-PRE_ROLL_FRAMES)
      speaking = false
      silentRun = 0
    } else if (frames.length >= MAX_FRAMES) {
      const cut = quietestFrame(frames, frames.length - CUT_WINDOW_FRAMES)
      emit(frames.slice(0, cut), frames.length - cut)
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
    /** Null unless someone is speaking. Nothing is consumed: the phrase is still emitted later. */
    peek(): OpenPhrase | null {
      const voicedFrames = speaking ? frames.filter((f) => f.voiced).length : 0
      if (voicedFrames < MIN_VOICED_FRAMES) return null
      const phrase = frames.slice()
      return {
        id: phraseId,
        samples: phrase.length * FRAME,
        voicedFrames,
        read: () => toSamples(phrase),
        readFrom: (offset) => {
          const rest = phrase.slice(Math.floor(offset / FRAME))
          const out = new Float32Array(rest.length * FRAME)
          rest.forEach((f, i) => out.set(f.samples, i * FRAME))
          return out
        },
      }
    },
    /** Emits the phrase in progress, so stopping mid-sentence keeps the last words. */
    flush() {
      if (speaking) emit(frames, 0)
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
