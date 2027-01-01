// Without headphones the mic also hears what the Mac plays. Those phrases are already captured,
// cleanly, from the Mac itself. An echo is recognised by its loudness rising and falling with the
// Mac's audio. When unsure the phrase is kept: a repeated line is better than a lost one.

const FRAME_MS = 20
const KEEP_FRAMES = 1000 // 20 s
const MAX_DRIFT_FRAMES = 25
const MIN_LAG_FRAMES = -10 // the two tracks are delivered separately, so either can be first
const MAX_LAG_FRAMES = 30
const SMOOTH = 3 // frames on each side
const MIN_FRAMES = 40

// Measured on recorded speech with simulated rooms: at these levels at least 98% of phrases spoken
// over the Mac's audio are kept. Short phrases look alike more easily.
const requiredSimilarity = (frames: number) => (frames < 100 ? 0.94 : frames < 200 ? 0.9 : 0.88)

/** Loudness of one track over time, in 20 ms slots on a clock shared by all tracks. */
export function createLoudnessHistory() {
  const slots = new Map<number, number>()
  let last: number | null = null
  return {
    add(rms: number[], now: number) {
      const expected = Math.round(now / FRAME_MS)
      const next: number = (last ?? expected - rms.length) + rms.length
      // Audio can arrive in bursts, so the clock only corrects real gaps
      last = Math.abs(expected - next) > MAX_DRIFT_FRAMES ? expected : next
      for (let i = 0; i < rms.length; i++) slots.set(last - (rms.length - 1 - i), rms[i])
      for (const slot of slots.keys()) {
        if (slot > last - KEEP_FRAMES) break
        slots.delete(slot)
      }
    },
    last: () => last ?? 0,
    /** Oldest first; silence where nothing arrived. */
    read: (end: number, frames: number): number[] =>
      Array.from({ length: frames }, (_, i) => slots.get(end - (frames - 1 - i)) ?? 0),
  }
}

export type LoudnessHistory = ReturnType<typeof createLoudnessHistory>

function smooth(values: number[]): number[] {
  return values.map((_, i) => {
    const near = values.slice(Math.max(0, i - SMOOTH), i + SMOOTH + 1)
    return Math.sqrt(near.reduce((a, b) => a + b, 0) / near.length)
  })
}

function correlation(a: number[], b: number[]): number {
  const mean = (v: number[]) => v.reduce((x, y) => x + y, 0) / v.length
  const ma = mean(a)
  const mb = mean(b)
  let ab = 0
  let aa = 0
  let bb = 0
  for (let i = 0; i < a.length; i++) {
    ab += (a[i] - ma) * (b[i] - mb)
    aa += (a[i] - ma) ** 2
    bb += (b[i] - mb) ** 2
  }
  return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : 0
}

/** How closely the mic follows the Mac's audio, from about 0 to 1. */
export function echoSimilarity(mic: LoudnessHistory, system: LoudnessHistory, end: number, frames: number): number {
  if (frames < MIN_FRAMES) return 0
  const heard = smooth(mic.read(end, frames))
  let best = 0
  for (let lag = MIN_LAG_FRAMES; lag <= MAX_LAG_FRAMES; lag++) {
    best = Math.max(best, correlation(heard, smooth(system.read(end - lag, frames))))
  }
  return best
}

export const isEcho = (mic: LoudnessHistory, system: LoudnessHistory, end: number, frames: number) =>
  echoSimilarity(mic, system, end, frames) >= requiredSimilarity(frames)
