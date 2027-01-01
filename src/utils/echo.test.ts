import { describe, expect, it } from 'vitest'
import { createLoudnessHistory, isEcho } from './echo'

// Loudness that rises and falls like speech, different for each seed
const speech = (frames: number, seed: number) =>
  Array.from({ length: frames }, (_, i) =>
    0.05 * Math.max(0, Math.sin(i / (4 + seed)) + Math.sin(i / (7.3 + seed * 2)) * 0.8))

const track = (rms: number[], now = 10_000, step = 5) => {
  const history = createLoudnessHistory()
  for (let i = 0; i < rms.length; i += step) {
    history.add(rms.slice(i, i + step), now - (rms.length - i - step) * 20)
  }
  return history
}

describe('isEcho', () => {
  const played = speech(300, 1)

  it('recognises a quieter, delayed copy with background noise', () => {
    const heard = [...Array(8).fill(0), ...played.slice(0, -8)].map((v) => v * 0.1 + 0.0005)
    const mic = track(heard)
    expect(isEcho(mic, track(played), mic.last(), 300)).toBe(true)
  })

  it('keeps someone else speaking, alone or over the Mac', () => {
    const voice = speech(300, 2)
    const alone = track(voice)
    expect(isEcho(alone, track(played), alone.last(), 300)).toBe(false)
    const both = track(voice.map((v, i) => v + played[i] * 0.3))
    expect(isEcho(both, track(played), both.last(), 300)).toBe(false)
  })

  it('keeps the mic when the Mac is silent', () => {
    const mic = track(played)
    expect(isEcho(mic, track(Array(300).fill(0)), mic.last(), 300)).toBe(false)
  })

  it('stays aligned when audio arrives in a burst', () => {
    const history = createLoudnessHistory()
    history.add([1, 2], 1000)
    history.add([3, 4], 1200)
    history.add([5, 6], 1200)
    expect(history.read(history.last(), 6)).toEqual([1, 2, 3, 4, 5, 6])
  })
})
