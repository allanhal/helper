import { describe, expect, it } from 'vitest'
import { createAudioHistory, ECHO_FRAME, echoShare } from './echo'

const FRAMES = 200
let seed = 1
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5

// Noise in bursts, like syllables
const voice = (period: number) =>
  Float32Array.from({ length: FRAMES * ECHO_FRAME }, (_, i) => random() * Math.max(0, Math.sin(i / period)) * 0.2)

const track = (samples: Float32Array) => {
  const history = createAudioHistory()
  for (let i = 0; i < FRAMES; i += 5) {
    history.add(Array.from({ length: 5 }, (_, k) => samples.slice((i + k) * ECHO_FRAME, (i + k + 1) * ECHO_FRAME)), 10_000 + (i + 5) * 20)
  }
  return history
}

describe('echoShare', () => {
  const played = voice(900)
  const echo = played.map((_, i) => 0.1 * (played[i - 1600] ?? 0) + 0.05 * (played[i - 2100] ?? 0))
  const share = (mic: Float32Array) => {
    const heard = track(mic)
    return echoShare(heard, track(played), heard.last(), FRAMES)
  }

  it('recognises the Mac heard quietly through the mic, with background noise', () => {
    expect(share(echo.map((v) => v + random() * 0.002))).toBeGreaterThan(0.75)
  })

  it('does not mistake a voice for an echo, alone or over the Mac', () => {
    const own = voice(1300)
    expect(share(own)).toBeLessThan(0.2)
    expect(share(own.map((v, i) => v * 0.1 + echo[i]))).toBeLessThan(0.75)
  })

  it('finds nothing when the Mac is silent', () => {
    const mic = track(played)
    expect(echoShare(mic, track(new Float32Array(FRAMES * ECHO_FRAME)), mic.last(), FRAMES)).toBe(0)
  })

  it('stays aligned when audio arrives in a burst', () => {
    const history = createAudioHistory()
    const frame = (v: number) => new Float32Array(ECHO_FRAME).fill(v)
    history.add([frame(1), frame(2)], 1000)
    history.add([frame(3), frame(4)], 1200)
    history.add([frame(5), frame(6)], 1200)
    expect([0, 1, 2, 3, 4, 5].map((i) => history.read(history.last(), 6)[i * ECHO_FRAME])).toEqual([1, 2, 3, 4, 5, 6])
  })
})
