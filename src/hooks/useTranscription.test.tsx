import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useTranscription } from './useTranscription'

vi.mock('../i18n', () => ({ useI18n: () => ({ s: { err_transcription_failed: 'failed' } }) }))

const pending: Array<(text: string) => void> = []
const finish = (text: string) => act(async () => { pending.shift()!(text) })

beforeEach(() => {
  pending.length = 0
  window.electronAPI = {
    log: vi.fn(),
    transcribe: () => new Promise((resolve) => {
      pending.push((text) => resolve([{ model: 'm', text }]))
    }),
  } as unknown as ElectronAPI
})

describe('useTranscription', () => {
  it('gives each queued chunk its own callback, so speakers are not mixed up', async () => {
    const { result } = renderHook(() => useTranscription())
    const lines: string[] = []
    const add = (speaker: string) =>
      result.current.enqueueChunk(new Float32Array(1), (r) => lines.push(`${speaker}: ${r[0].text}`))
    act(() => { add('Others'); add('You'); add('Others') })
    await finish('a')
    await finish('b')
    await finish('c')
    expect(lines).toEqual(['Others: a', 'You: b', 'Others: c'])
    expect(result.current.isTranscribing).toBe(false)
  })

  it('drops results that arrive after a cancel', async () => {
    const { result } = renderHook(() => useTranscription())
    const before = vi.fn()
    const after = vi.fn()
    act(() => result.current.enqueueChunk(new Float32Array(1), before))
    act(() => result.current.cancelTranscription())
    act(() => result.current.enqueueChunk(new Float32Array(1), after))
    await finish('old')
    await finish('new')
    expect(before).not.toHaveBeenCalled()
    expect(after).toHaveBeenCalledOnce()
  })
})
