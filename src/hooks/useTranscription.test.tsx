import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useTranscription } from './useTranscription'

vi.mock('../i18n', () => ({ useI18n: () => ({ s: { err_transcription_failed: 'failed' } }) }))

const pending: Array<(text: string) => void> = []
const draftPending: Array<(text: string) => void> = []
const phrase = (samples: number) => ({
  id: 1, samples, startMs: 0, voicedFrames: 50, source: 'mic' as const,
  read: () => new Float32Array(1), readFrom: (offset: number) => new Float32Array(samples - offset),
})
let setReady: (ready: boolean) => void
let sendLive: (update: { source: 'mic'; id: number; text: string }) => void
const pushLiveText = vi.fn()
const finish = (text: string) => act(async () => { pending.shift()!(text) })

beforeEach(() => {
  pending.length = 0
  draftPending.length = 0
  window.electronAPI = {
    log: vi.fn(),
    pushLiveText,
    onLiveTextReady: (cb: typeof setReady) => { setReady = cb; return () => {} },
    onLiveText: (cb: typeof sendLive) => { sendLive = cb; return () => {} },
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
    let id = 1
    const add = (speaker: string) =>
      result.current.enqueueChunk(new Float32Array(1), (r) => { lines.push(`${speaker}: ${r[0].text}`) }, undefined, id++)
    act(() => { add('Others'); add('You'); add('Others') })
    await finish('a')
    await finish('b')
    await finish('c')
    expect(lines).toEqual(['Others: a', 'You: b', 'Others: c'])
    expect(result.current.isTranscribing).toBe(false)
  })

  it('replaces the draft with the final text, and ignores a draft that arrives late', async () => {
    const { result } = renderHook(() => useTranscription())
    act(() => { result.current.updateDrafts([phrase(16000)]) })
    await act(async () => draftPending.shift()!('hel'))
    expect(result.current.drafts[1].text).toBe('hel')
    vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 1000)
    act(() => { result.current.updateDrafts([phrase(32000)]) })
    expect(draftPending).toHaveLength(1)
    act(() => result.current.enqueueChunk(new Float32Array(1), vi.fn(), 'mic', 1))
    await finish('hello')
    expect(result.current.drafts).toEqual({})
    await act(async () => draftPending.shift()!('hello wor'))
    expect(result.current.drafts).toEqual({})
    vi.restoreAllMocks()
  })

  it('streams only new sound to the live engine, and keeps a waiting phrase next to the new one', async () => {
    const { result } = renderHook(() => useTranscription())
    act(() => setReady(true))
    act(() => result.current.updateDrafts([phrase(8000)]))
    act(() => result.current.updateDrafts([phrase(8000)]))
    act(() => result.current.updateDrafts([phrase(9600)]))
    expect(pushLiveText.mock.calls.map((c) => c[2].length)).toEqual([8000, 1600])
    act(() => sendLive({ source: 'mic', id: 1, text: 'first' }))
    act(() => result.current.enqueueChunk(new Float32Array(1), vi.fn(), 'mic', 1))
    act(() => sendLive({ source: 'mic', id: 2, text: 'second' }))
    expect(Object.values(result.current.drafts).map((d) => d.text)).toEqual(['first', 'second'])
    await finish('First.')
    act(() => sendLive({ source: 'mic', id: 1, text: 'late' }))
    expect(Object.values(result.current.drafts).map((d) => d.text)).toEqual(['second'])
  })

  it('never drafts while finished phrases are waiting', () => {
    const { result } = renderHook(() => useTranscription())
    act(() => result.current.enqueueChunk(new Float32Array(1), vi.fn(), 'mic', 1))
    act(() => { result.current.updateDrafts([phrase(16000)]) })
    expect(draftPending).toHaveLength(0)
  })

  it('drops results that arrive after a cancel', async () => {
    const { result } = renderHook(() => useTranscription())
    const before = vi.fn()
    const after = vi.fn()
    act(() => result.current.enqueueChunk(new Float32Array(1), before, undefined, 1))
    act(() => result.current.cancelTranscription())
    act(() => result.current.enqueueChunk(new Float32Array(1), after, undefined, 2))
    await finish('old')
    await finish('new')
    expect(before).not.toHaveBeenCalled()
    expect(after).toHaveBeenCalledOnce()
  })
})
