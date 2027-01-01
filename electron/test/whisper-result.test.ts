import { describe, expect, it } from 'vitest'
import { detectedLanguage, parseResult, pickLanguage } from '../whisper-result'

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
