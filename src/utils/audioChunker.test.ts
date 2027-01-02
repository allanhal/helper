import { describe, expect, it, vi } from 'vitest'
import { createAudioChunker, pcm16ToFloat32, TARGET_SAMPLE_RATE } from './audioChunker'

const tone = (seconds: number, amplitude: number) =>
  Float32Array.from({ length: Math.round(seconds * TARGET_SAMPLE_RATE) }, (_, i) =>
    amplitude * Math.sin((2 * Math.PI * 440 * i) / TARGET_SAMPLE_RATE))

function run(parts: Float32Array[], step = 1700) {
  const chunks: Float32Array[] = []
  const chunker = createAudioChunker((c) => chunks.push(c))
  for (const part of parts) {
    for (let i = 0; i < part.length; i += step) chunker.push(part.subarray(i, i + step))
  }
  return { chunks, chunker, seconds: () => chunks.map((c) => c.length / TARGET_SAMPLE_RATE) }
}

describe('createAudioChunker', () => {
  it('cuts at pauses, not at short gaps inside a phrase', () => {
    const { seconds } = run([
      tone(1, 0), tone(1, 0.1), tone(0.3, 0), tone(1, 0.1), tone(1, 0), tone(2, 0.1), tone(1, 0),
    ])
    expect(seconds()).toHaveLength(2)
    expect(seconds()[0]).toBeCloseTo(2.8, 1)
    expect(seconds()[1]).toBeCloseTo(2.5, 1)
  })

  it('gives the same result for any input size', () => {
    const parts = [tone(0.5, 0.001), tone(2, 0.1), tone(1, 0.001)]
    expect(run(parts, 333).chunks).toEqual(run(parts, 5000).chunks)
  })

  it('splits long speech without losing samples', () => {
    const { chunks, chunker } = run([tone(40, 0.1)])
    chunker.flush()
    expect(chunks.length).toBeGreaterThan(2)
    expect(Math.max(...chunks.map((c) => c.length))).toBeLessThanOrEqual(8 * TARGET_SAMPLE_RATE)
    expect(chunks.reduce((n, c) => n + c.length, 0)).toBe(40 * TARGET_SAMPLE_RATE)
  })

  it('uses short breaths once a phrase is long', () => {
    expect(run([tone(5, 0.1), tone(0.35, 0), tone(2, 0.1)]).chunks).toHaveLength(1)
    expect(run([tone(2, 0.1), tone(0.35, 0), tone(1, 0.1)]).chunks).toHaveLength(0)
  })

  it('keeps quiet speech the old fixed cutoff dropped', () => {
    expect(run([tone(1, 0.0005), tone(1.5, 0.01), tone(1, 0.0005)]).chunks).toHaveLength(1)
  })

  it('ignores silence, steady noise and clicks', () => {
    expect(run([tone(3, 0), tone(0.06, 0.3), tone(3, 0)]).chunks).toHaveLength(0)
    expect(run([tone(10, 0.002)]).chunks).toHaveLength(0)
  })

  it('shows the phrase in progress without consuming it', () => {
    const { chunks, chunker } = run([tone(1, 0), tone(0.1, 0.1)])
    expect(chunker.peek()).toBeNull()
    chunker.push(tone(1, 0.1))
    const phrase = chunker.peek()!
    expect(phrase.read().length).toBe(Math.max(phrase.samples, 1.1 * TARGET_SAMPLE_RATE))
    chunker.push(tone(1, 0))
    expect(chunker.peek()).toBeNull()
    expect(chunks).toHaveLength(1)
    chunker.push(tone(1, 0.1))
    expect(chunker.peek()!.id).not.toBe(phrase.id)
  })

  it('flushes the phrase in progress once', () => {
    const onChunk = vi.fn()
    const chunker = createAudioChunker(onChunk)
    chunker.push(tone(1.5, 0.1))
    expect(onChunk).not.toHaveBeenCalled()
    chunker.flush()
    chunker.flush()
    expect(onChunk).toHaveBeenCalledOnce()
  })
})

describe('pcm16ToFloat32', () => {
  it('decodes little-endian samples at an odd byte offset', () => {
    const bytes = new Uint8Array([0xff, 0x00, 0x80, 0x00, 0x40]).subarray(1)
    expect([...pcm16ToFloat32(bytes)]).toEqual([-1, 0.5])
  })
})
