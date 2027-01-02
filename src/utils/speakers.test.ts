import { describe, expect, it } from 'vitest'
import { createSpeakerTimeline, type Turn, type Word } from './speakers'

const second = new Float32Array(16000)
const setup = (turns: Turn[], seconds = 10) => {
  const sent: number[] = []
  const t = createSpeakerTimeline((recording) => sent.push(recording))
  t.setReady(true)
  for (let i = 0; i < seconds; i++) t.push(second, i * 1000)
  t.add({ recording: sent[0], until: seconds * 1000, turns })
  return { t, sent }
}
const words = (text: string, start: number, each = 300): Word[] =>
  text.split(' ').map((w, i) => [w, start + i * each, start + (i + 1) * each])

describe('createSpeakerTimeline', () => {
  it('numbers people in order of appearance and splits a phrase between them', () => {
    const { t } = setup([[1000, 3100, 4], [3200, 6000, 2]])
    t.note(1, 1000, 6000)
    const spoken = words('Qual foi o resultado do ano? Vendemos doze por cento.', 0, 340)
    expect(t.split(1, '', spoken)).toEqual([
      { person: 1, text: 'Qual foi o resultado do ano?' },
      { person: 2, text: 'Vendemos doze por cento.' },
    ])
    expect(t.personFor(1)).toBe(2)
  })

  it('does not split for a lone word or a voice heard too briefly', () => {
    const { t } = setup([[0, 2000, 0], [2000, 2300, 1], [2300, 4000, 0]])
    t.note(1, 0, 4000)
    expect(t.split(1, '', words('um dois três quatro cinco seis sete oito nove dez', 0))).toHaveLength(1)
  })

  it('keeps a one-word answer', () => {
    const { t } = setup([[0, 2000, 0], [2100, 3000, 1]])
    t.note(1, 0, 3000)
    expect(t.split(1, '', [...words('Você pode enviar hoje?', 0, 450), ['Sim.', 2300, 2700]])).toEqual([
      { person: 1, text: 'Você pode enviar hoje?' }, { person: 2, text: 'Sim.' },
    ])
  })

  it('keeps the numbers when recording starts again, and forgets them on reset', () => {
    const { t, sent } = setup([[0, 2000, 3]])
    t.note(1, 0, 2000)
    expect(t.personFor(1)).toBe(1)
    t.push(second, 0)
    t.push(second, 1000)
    t.add({ recording: sent[0], until: 12000, turns: [[10000, 12000, 5]] })
    t.note(2, 0, 2000)
    expect(t.personFor(2)).toBe(2)
    t.reset()
    t.add({ recording: sent[0], until: 99000, turns: [[0, 2000, 3]] })
    expect(t.personFor(1)).toBeNull()
  })

  it('leaves the text whole when nothing is known, without waiting', async () => {
    const t = createSpeakerTimeline(() => {})
    t.note(1, 0, 1000)
    await t.settled(1)
    expect(t.split(1, 'Oi.', words('Oi.', 0))).toEqual([{ person: null, text: 'Oi.' }])
  })
})
