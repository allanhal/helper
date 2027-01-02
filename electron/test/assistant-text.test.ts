import { describe, expect, it } from 'vitest'
import { asksForPromises, cleanSummary, isEnglish, ownLines, parseAnswer, recentTranscript, saysYes, summaryPrompt } from '../assistant-text'

const transcript = 'Pessoa 1: A reunião fica para quinta às dez.\nVocê: Eu aviso o suporte hoje.'

describe('parseAnswer', () => {
  it('keeps only quotes that are really in the transcript', () => {
    const raw = JSON.stringify({ quotes: ['Você: eu aviso o suporte hoje', 'Pessoa 2: Inventado agora.', 3], answer: ' Avisar o suporte. ' })
    expect(parseAnswer(raw, transcript)).toEqual({ kind: 'answer', text: 'Avisar o suporte.', quotes: ['Você: Eu aviso o suporte hoje.'] })
  })

  it('reads fenced output and rejects broken or empty answers', () => {
    expect(parseAnswer('```json\n{"quotes":[],"answer":"Oi"}\n```', transcript)?.text).toBe('Oi')
    for (const raw of ['', 'null', '{"quotes":["a', '{"answer":""}', '{"answer":4}']) expect(parseAnswer(raw, transcript)).toBeNull()
  })
})

describe('promises', () => {
  it('uses only the lines of the user, without questions', () => {
    const talk = 'Pessoa 1: Eu cuido do contrato.\nVocê: Eu ligo amanhã.\nVocê: Me manda o contrato?\nYou: I will call, ok?'
    expect(ownLines(talk)).toEqual(['Eu ligo amanhã.', 'I will call, ok?'])
  })

  it('needs a clear yes', () => {
    const chances = (yes: number, no: number) => [{ token: 'Sim', logprob: Math.log(yes) }, { token: 'Não', logprob: Math.log(no) }]
    expect(saysYes(chances(0.8, 0.2), 0.6)).toBe(true)
    expect(saysYes(chances(0.5, 0.5), 0.6)).toBe(false)
    for (const bad of [undefined, 'x', [], [null, { token: 3 }]]) expect(saysYes(bad, 0.6)).toBe(false)
  })

  it('recognises the question', () => {
    for (const q of ['O que eu prometi fazer?', 'Eu fiquei de mandar o quê?', 'What did I promise to do?']) expect(asksForPromises(q)).toBe(true)
    for (const q of ['O que ele prometeu?', 'Quando é a reunião?', 'O que foi decidido?']) expect(asksForPromises(q)).toBe(false)
  })
})

describe('isEnglish', () => {
  it('tells the two languages apart, and prefers Portuguese when unsure', () => {
    for (const q of ['What did I promise to do?', 'When is the meeting?', 'Summarise the conversation', 'What was decided?']) expect(isEnglish(q)).toBe(true)
    for (const q of ['O que eu prometi fazer?', 'Resuma a conversa', 'Quem falou do Pix?', 'Preço?', 'Deadline?']) expect(isEnglish(q)).toBe(false)
  })
})

describe('recentTranscript', () => {
  it('drops old lines in large steps, so the start rarely changes', () => {
    const line = 'Pessoa 1: uma linha de conversa qualquer.\n'
    const long = line.repeat(2200)
    const kept = recentTranscript(long)
    expect(kept.length).toBeLessThanOrEqual(80_000)
    expect(kept.startsWith('Pessoa 1:')).toBe(true)
    expect(recentTranscript(long + line).startsWith(kept)).toBe(true)
    expect(recentTranscript(transcript)).toBe(transcript)
  })
})

describe('summaries', () => {
  it('follow the language of the conversation', () => {
    expect(summaryPrompt(transcript)).toContain('## Decisões')
    expect(summaryPrompt('Person 1: When is the meeting?\nYou: It is on Friday.')).toContain('## Decisions')
  })

  it('lose thinking, fences and rulers', () => {
    expect(cleanSummary('<think>x</think>\n```markdown\n## Resumo\nOi.\n\n---\n\n## Tarefas\n- a\n```')).toBe('## Resumo\nOi.\n\n## Tarefas\n- a')
  })
})
