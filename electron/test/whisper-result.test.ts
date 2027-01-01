import { describe, expect, it } from 'vitest'
import { detectedLanguage, isInvented, isSilent, parseResult, pickLanguage } from '../whisper-result'

describe('parseResult', () => {
  it('joins segments and drops unlikely, invented and non-speech ones', () => {
    const { text } = parseResult({
      segments: [
        { text: ' Bom dia,', avg_logprob: -0.2, no_speech_prob: 0.9 },
        { text: ' [Música]', avg_logprob: -0.2 },
        { text: ' ruído', avg_logprob: -0.8, no_speech_prob: 0.8 },
        { text: ' Legendas pela comunidade Amara.org', avg_logprob: -0.1 },
        { text: ' pessoal.', avg_logprob: -0.3 },
      ],
    })
    expect(text).toBe('Bom dia, pessoal.')
  })

  it('survives malformed output', () => {
    for (const raw of [null, 'x', {}, { segments: 'no' }, { segments: [null, { text: 3 }, { text: ' ...' }] }]) {
      expect(parseResult(raw).text).toBe('')
    }
  })
})

describe('pickLanguage', () => {
  it('never leaves Portuguese and English', () => {
    expect(detectedLanguage({ es: 0.6, pt: 0.3, en: 0.1 })).toBe('es')
    expect(pickLanguage({ es: 0.6, pt: 0.3, en: 0.1 }, null)).toBe('pt')
  })

  it('switches only when confident', () => {
    expect(pickLanguage({ en: 0.55, pt: 0.45 }, 'pt')).toBe('pt')
    expect(pickLanguage({ en: 0.95, pt: 0.05 }, 'pt')).toBe('en')
    expect(pickLanguage({}, 'en')).toBe('en')
  })
})

describe('words', () => {
  const word = (w: string, start: number, end: number) => ({ word: w, start, end })

  it('joins pieces into words with their times', () => {
    const words = [word(' reun', 0, 0.3), word('ião', 0.3, 0.6), word('.', 0.6, 0.9), word(' Sim', 1, 1.2)]
    expect(parseResult({ segments: [{ text: ' reunião. Sim', words }] }).words).toEqual([['reunião.', 0, 600], ['Sim', 1000, 1200]])
  })

  it('gives no words when they differ from the text', () => {
    expect(parseResult({ segments: [{ text: ' Bom dia', words: [word(' Bom', 0, 1)] }] }).words).toEqual([])
  })
})

describe('invented text', () => {
  it('is dropped only when nothing else heard it', () => {
    expect(isInvented('Thank you.', { text: '' })).toBe(true)
    expect(isInvented('Thank you.', { text: 'Thank you' })).toBe(false)
    expect(isInvented('Thank you.', null)).toBe(false)
    expect(isInvented('Sim.', { text: '' })).toBe(false)
  })

  it('needs speech, unless the live engine is not there to tell', () => {
    expect(isSilent({ text: '', speech: 0.26 })).toBe(true)
    expect(isSilent({ text: '', speech: 0.51 })).toBe(false)
    expect(isSilent({ text: 'Oi', speech: 0 })).toBe(false)
    expect(isSilent(null)).toBe(false)
  })
})
