// Without headphones the mic also hears what the Mac plays. Those phrases are already captured,
// cleanly, from the Mac itself. An echo is a filtered, delayed copy of the Mac's audio, so this
// works out how much of what the mic heard can be explained by what the Mac played.
// When unsure the phrase is kept: a repeated line is better than a lost one.

export const ECHO_FRAME = 320 // 20 ms
const KEEP_FRAMES = 600 // 12 s
const MAX_DRIFT_FRAMES = 25

const SIZE = 512
const HOP = 256 // 16 ms
// 250 Hz to 4 kHz: below is fans and hum, above is weak from small speakers
const FIRST_BIN = 8
const BINS = 120
const TAPS = 8 // the room's reverberation, about 130 ms
const MIN_LAG = -14 // the tracks are delivered separately, so either can be first
const MAX_LAG = 30

const MIN_FRAMES = 35

/** The last seconds of one track, in 20 ms slots on a clock shared by all tracks. */
export function createAudioHistory() {
  const slots = new Map<number, Float32Array>()
  let last: number | null = null
  return {
    add(frames: Float32Array[], now: number) {
      const expected = Math.round(now / 20)
      const next: number = (last ?? expected - frames.length) + frames.length
      // Audio can arrive in bursts, so the clock only corrects real gaps
      last = Math.abs(expected - next) > MAX_DRIFT_FRAMES ? expected : next
      for (let i = 0; i < frames.length; i++) slots.set(last - (frames.length - 1 - i), frames[i])
      for (const slot of slots.keys()) {
        if (slot > last - KEEP_FRAMES) break
        slots.delete(slot)
      }
    },
    last: () => last ?? 0,
    /** Silence where nothing arrived. */
    read(end: number, frames: number): Float32Array {
      const out = new Float32Array(frames * ECHO_FRAME)
      for (let i = 0; i < frames; i++) {
        const frame = slots.get(end - (frames - 1 - i))
        if (frame) out.set(frame, i * ECHO_FRAME)
      }
      return out
    },
  }
}

export type AudioHistory = ReturnType<typeof createAudioHistory>

const WINDOW = Float64Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SIZE))
const COS = Float64Array.from({ length: SIZE / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / SIZE))
const SIN = Float64Array.from({ length: SIZE / 2 }, (_, i) => -Math.sin((2 * Math.PI * i) / SIZE))

function fft(re: Float64Array, im: Float64Array) {
  for (let i = 1, j = 0; i < SIZE; i++) {
    let bit = SIZE >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) [re[i], re[j]] = [re[j], re[i]]
  }
  for (let len = 2; len <= SIZE; len <<= 1) {
    const half = len >> 1
    const step = SIZE / len
    for (let i = 0; i < SIZE; i += len) {
      for (let k = 0; k < half; k++) {
        const a = i + k
        const b = a + half
        const c = COS[k * step]
        const s = SIN[k * step]
        const x = re[b] * c - im[b] * s
        const y = re[b] * s + im[b] * c
        re[b] = re[a] - x
        im[b] = im[a] - y
        re[a] += x
        im[a] += y
      }
    }
  }
}

interface Spectra { re: Float64Array; im: Float64Array; frames: number }

function spectra(samples: Float32Array): Spectra {
  const frames = Math.max(0, Math.floor((samples.length - SIZE) / HOP) + 1)
  const out = { re: new Float64Array(frames * BINS), im: new Float64Array(frames * BINS), frames }
  const re = new Float64Array(SIZE)
  const im = new Float64Array(SIZE)
  for (let t = 0; t < frames; t++) {
    for (let i = 0; i < SIZE; i++) re[i] = samples[t * HOP + i] * WINDOW[i]
    im.fill(0)
    fft(re, im)
    out.re.set(re.subarray(FIRST_BIN, FIRST_BIN + BINS), t * BINS)
    out.im.set(im.subarray(FIRST_BIN, FIRST_BIN + BINS), t * BINS)
  }
  return out
}

/** Solves A·x = b for a Hermitian positive matrix; returns the power it explains, b*·x. */
function explainedPower(aRe: Float64Array, aIm: Float64Array, bRe: Float64Array, bIm: Float64Array): number {
  const n = TAPS
  let power = 0
  // Gaussian elimination; each pivot adds |b|²/pivot of explained power
  for (let p = 0; p < n; p++) {
    const pivot = aRe[p * n + p]
    if (pivot <= 1e-12) continue
    power += (bRe[p] ** 2 + bIm[p] ** 2) / pivot
    for (let r = p + 1; r < n; r++) {
      const fr = aRe[r * n + p] / pivot
      const fi = aIm[r * n + p] / pivot
      for (let c = p; c < n; c++) {
        const xr = aRe[p * n + c]
        const xi = aIm[p * n + c]
        aRe[r * n + c] -= fr * xr - fi * xi
        aIm[r * n + c] -= fr * xi + fi * xr
      }
      bRe[r] -= fr * bRe[p] - fi * bIm[p]
      bIm[r] -= fr * bIm[p] + fi * bRe[p]
    }
  }
  return power
}

/** Share of the mic's speech, above its background noise, that is the Mac's own audio: 0 to 1. */
export function echoShare(mic: AudioHistory, system: AudioHistory, end: number, frames: number): number {
  if (frames < MIN_FRAMES) return 0
  const margin = Math.ceil((MAX_LAG + TAPS) * HOP / ECHO_FRAME)
  const ahead = Math.ceil(-MIN_LAG * HOP / ECHO_FRAME)
  const heard = spectra(mic.read(end, frames))
  const played = spectra(system.read(end + ahead, frames + margin + ahead))
  const offset = Math.round(margin * ECHO_FRAME / HOP) // frame of `played` at the start of `heard`
  const at = (t: number) => Math.min(Math.max(t, 0), played.frames - 1) * BINS
  const count = heard.frames

  // The delay: where single frames agree best, in phase as well as loudness
  let lag = 0
  let best = -1
  for (let candidate = MIN_LAG; candidate <= MAX_LAG; candidate++) {
    let score = 0
    for (let b = 0; b < BINS; b += 2) {
      let xr = 0
      let xi = 0
      let pp = 1e-12
      let hh = 1e-12
      for (let t = 0; t < count; t++) {
        const h = t * BINS + b
        const p = at(t + offset - candidate) + b
        xr += heard.re[h] * played.re[p] + heard.im[h] * played.im[p]
        xi += heard.im[h] * played.re[p] - heard.re[h] * played.im[p]
        pp += played.re[p] ** 2 + played.im[p] ** 2
        hh += heard.re[h] ** 2 + heard.im[h] ** 2
      }
      score += (xr * xr + xi * xi) / (pp * hh)
    }
    if (score > best) { best = score; lag = candidate }
  }

  let speech = 0
  let explained = 0
  const levels = new Float64Array(count)
  for (let b = 0; b < BINS; b++) {
    const aRe = new Float64Array(TAPS * TAPS)
    const aIm = new Float64Array(TAPS * TAPS)
    const bRe = new Float64Array(TAPS)
    const bIm = new Float64Array(TAPS)
    let total = 0
    for (let t = 0; t < count; t++) {
      const hr = heard.re[t * BINS + b]
      const hi = heard.im[t * BINS + b]
      levels[t] = hr * hr + hi * hi
      total += levels[t]
      for (let r = 0; r < TAPS; r++) {
        const i = at(t + offset - lag + 2 - r) + b
        const pr = played.re[i]
        const pi = played.im[i]
        bRe[r] += pr * hr + pi * hi
        bIm[r] += pr * hi - pi * hr
        for (let c = 0; c <= r; c++) {
          const j = at(t + offset - lag + 2 - c) + b
          aRe[r * TAPS + c] += pr * played.re[j] + pi * played.im[j]
          aIm[r * TAPS + c] += pr * played.im[j] - pi * played.re[j]
        }
      }
    }
    for (let r = 0; r < TAPS; r++) {
      aRe[r * TAPS + r] = aRe[r * TAPS + r] * 1.001 + 1e-9
      for (let c = 0; c < r; c++) {
        aRe[c * TAPS + r] = aRe[r * TAPS + c]
        aIm[c * TAPS + r] = -aIm[r * TAPS + c]
      }
    }
    // Noise power from the quietest fifth; for noise alone that is about a tenth of the mean
    levels.sort()
    const noise = Math.min(total, 9 * levels[Math.floor(count * 0.1)] * count)
    const byChance = TAPS / count
    const found = explainedPower(aRe, aIm, bRe, bIm)
    explained += Math.max(0, found - byChance * total)
    speech += Math.max(total - noise, 0)
  }
  return speech > 0 ? Math.min(1, explained / speech) : 0
}
