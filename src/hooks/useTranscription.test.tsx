import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useTranscription } from './useTranscription'

vi.mock('../i18n', () => ({ useI18n: () => ({ s: { err_transcription_failed: 'failed' } }) }))

const pending: Array<(text: string) => void> = []
const draftPending: Array<(text: string) => void> = []
const phrase = (samples: number) => ({ id: 1, samples, read: () => new Float32Array(1), source: 'mic' as const })
const finish = (text: string) => act(async () => { pending.shift()!(text) })

beforeEach(() => {
  pending.length = 0
  draftPending.length = 0
  window.electronAPI = {
    log: vi.fn(),
    transcribeDraft: () => new Promise((resolve) => { draftPending.push(resolve) }),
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

  it('replaces the draft with the final text, and ignores a draft that arrives late', async () => {
    const { result } = renderHook(() => useTranscription())
    act(() => { void result.current.updateDrafts([phrase(16000)]) })
    await act(async () => draftPending.shift()!('hel'))
    expect(result.current.drafts.mic.text).toBe('hel')
    vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 1000)
    act(() => { void result.current.updateDrafts([phrase(32000)]) })
    expect(draftPending).toHaveLength(1)
    act(() => result.current.enqueueChunk(new Float32Array(1), vi.fn(), 'mic'))
    await finish('hello')
    expect(result.current.drafts).toEqual({})
    await act(async () => draftPending.shift()!('hello wor'))
    expect(result.current.drafts).toEqual({})
    vi.restoreAllMocks()
  })

  it('never drafts while finished phrases are waiting', () => {
    const { result } = renderHook(() => useTranscription())
    act(() => result.current.enqueueChunk(new Float32Array(1), vi.fn(), 'mic'))
    act(() => { void result.current.updateDrafts([phrase(16000)]) })
    expect(draftPending).toHaveLength(0)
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
