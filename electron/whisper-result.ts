// Interprets whisper-server's verbose_json. Model output is never trusted to have the right shape.

/** Detection is limited to these: short clips are easily mistaken for other languages. */
export const LANGUAGES = ['pt', 'en'] as const
export type Language = typeof LANGUAGES[number]

const SWITCH_CONFIDENCE = 0.7

// Phrases Whisper invents from noise or music, learned from subtitle credits
const INVENTED = /amara\.org|legendas? (pela|por) |legendad[oa] por|subtitles? by|thanks for watching|obrigad[oa] por assistir/i

export interface ParsedResult {
  text: string
  /** Language codes with their probability */
  probabilities: Record<string, number>
}

export function parseResult(raw: unknown): ParsedResult {
  const r = (raw ?? {}) as { segments?: unknown; language_probabilities?: unknown }
  const probabilities: Record<string, number> = {}
  if (r.language_probabilities && typeof r.language_probabilities === 'object') {
    for (const [code, p] of Object.entries(r.language_probabilities)) {
      if (typeof p === 'number') probabilities[code] = p
    }
  }

  const kept: string[] = []
  for (const segment of Array.isArray(r.segments) ? r.segments : []) {
    if (typeof segment?.text !== 'string') continue
    const noSpeech = typeof segment.no_speech_prob === 'number' ? segment.no_speech_prob : 0
    const confidence = typeof segment.avg_logprob === 'number' ? segment.avg_logprob : 0
    if (noSpeech > 0.6 && confidence < -0.5) continue
    if (confidence < -1.5 || INVENTED.test(segment.text)) continue
    kept.push(segment.text)
  }
  const text = kept.join('')
    .replace(/\([^)]{0,60}\)|\[[^\]]{0,60}\]|[♪♫]/g, '') // sound descriptions, e.g. [Music]
    .replace(/\s+/g, ' ')
    .trim()
  return { text: /[\p{L}\p{N}]/u.test(text) ? text : '', probabilities }
}

/** The likelier of the allowed languages, staying with the previous one unless it's clear. */
export function pickLanguage(probabilities: Record<string, number>, previous: Language | null): Language | null {
  const ranked = [...LANGUAGES].sort((a, b) => (probabilities[b] ?? 0) - (probabilities[a] ?? 0))
  const best = probabilities[ranked[0]] ?? 0
  if (best === 0) return previous
  const total = LANGUAGES.reduce((sum, l) => sum + (probabilities[l] ?? 0), 0)
  if (previous && best / total < SWITCH_CONFIDENCE) return previous
  return ranked[0]
}

/** What Whisper used when it was free to choose. */
export function detectedLanguage(probabilities: Record<string, number>): string | null {
  return Object.entries(probabilities).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
}
