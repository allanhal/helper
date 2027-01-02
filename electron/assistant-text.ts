// Prompts for the small question-answering model, and careful reading of what it returns.

// About 25,000 tokens, close to an hour and a half of talk
const MAX_TRANSCRIPT_CHARS = 80_000
const DROP_STEP_CHARS = 16_000
const MAX_QUOTES = 3

export const CONTEXT =
  `You help the user during a live conversation. This is its transcript so far, made by speech recognition, ` +
  `so some words may be wrong. Each line starts with who is speaking.\n\n`

// Next to the question and in its language: a small model otherwise drifts into English.
// Copying the lines first makes it more accurate, and lets the user check the answer.
// Without the part about advice and explanations it only repeats the conversation, or says "not mentioned".
const ASK_PT =
  `Responda à minha pergunta, feita durante a conversa acima. As falas que começam com "Você" ou "You" são minhas.\n` +
  `- Se pergunto o que foi dito, combinado ou decidido: use só a conversa e, se não foi dito, diga que não foi ` +
  `mencionado. Faça contas simples quando for preciso.\n` +
  `- Se peço explicação, opinião, ideias, ajuda ou o que responder: use o seu próprio conhecimento e a conversa como ` +
  `contexto. Dê uma resposta concreta que eu possa usar agora, sem repetir o que já foi dito e sem dizer que não foi ` +
  `mencionado. Não invente fatos sobre as pessoas da conversa.\n` +
  `Primeiro copie em "quotes" até quatro falas importantes para a pergunta, exatamente como estão escritas, ou deixe ` +
  `vazio se nenhuma ajudar. Depois escreva "answer", em português, em uma a quatro frases curtas.\n\nPergunta: `
const ASK_EN =
  `Answer my question, asked during the conversation above. Lines starting with "Você" or "You" are mine.\n` +
  `- If I ask what was said, agreed or decided: use only the conversation and, if it was not said, say it was not ` +
  `mentioned. Work out simple sums when asked.\n` +
  `- If I ask for an explanation, an opinion, ideas, help or what to reply: use your own knowledge, with the ` +
  `conversation as context. Give a concrete answer I can use right now, without repeating what was already said and ` +
  `without saying it was not mentioned. Don't invent facts about the people in the conversation.\n` +
  `First copy into "quotes" up to four lines that matter for the question, exactly as written, or leave it empty if ` +
  `none help. Then write "answer", in English, in one to four short sentences.\n\nQuestion: `

const ENGLISH = /\b(the|what|when|where|who|why|how|did|does|do|is|are|was|were|will|can|which|my|summari[sz]e|tell)\b/gi
const PORTUGUESE = /[ãõçáéíóúâêô]|\b(o|os|as|que|qual|quais|quando|onde|quem|como|quanto|quantos|foi|eu|eles|para|por|de|da|do|resuma|tem|vai)\b/gi

/** Portuguese unless the question is clearly English. */
export function isEnglish(question: string): boolean {
  return (question.match(ENGLISH)?.length ?? 0) > (question.match(PORTUGUESE)?.length ?? 0)
}

export const questionPrompt = (question: string) => (isEnglish(question) ? ASK_EN : ASK_PT) + question

// Larger models can also summarise and list decisions
const CLOUD_PT =
  `Responda à minha pergunta sobre a conversa acima. As falas que começam com "Você" ou "You" são minhas. ` +
  `Use só o que foi dito nela; se não foi dito, diga que não foi mencionado. Separe o que foi aceito do que só ` +
  `foi proposto. Responda em português, de forma curta; em resumos e listas use uma linha começando com "• " por ` +
  `item, sem outra formatação. Devolva só um JSON com "quotes", até três falas que apoiam a resposta, copiadas ` +
  `exatamente como estão escritas, e "answer", a resposta.\n\nPergunta: `
const CLOUD_EN =
  `Answer my question about the conversation above. Lines starting with "Você" or "You" are mine. Use only what ` +
  `was said there; if it was not said, say it was not mentioned. Keep what was agreed apart from what was only ` +
  `proposed. Answer in English and keep it short; for summaries and lists use one line starting with "• " per ` +
  `item, with no other formatting. Return only JSON with "quotes", up to three lines that support the answer, ` +
  `copied exactly as written, and "answer", the answer.\n\nQuestion: `

export const cloudQuestion = (question: string) => (isEnglish(question) ? CLOUD_EN : CLOUD_PT) + question

const SUMMARY_PT =
  `Escreva um resumo da conversa acima, em português. As falas que começam com "Você" ou "You" são minhas. Use só o ` +
  `que foi dito. Separe o que foi aceito do que só foi proposto ou ficou em aberto. Use exatamente este formato, com ` +
  `uma linha começando com "- " por item, e deixe de fora uma seção que não tenha nada:\n\n` +
  `## Resumo\nDuas a quatro frases.\n\n## Decisões\n- o que foi combinado por todos\n\n` +
  `## Tarefas\n- quem: o que vai fazer, até quando\n\n## Em aberto\n- o que ficou sem resposta`
const SUMMARY_EN =
  `Write a summary of the conversation above, in English. Lines starting with "Você" or "You" are mine. Use only ` +
  `what was said. Keep what was agreed apart from what was only proposed or left open. Use exactly this format, with ` +
  `one line starting with "- " per item, and leave out a section that has nothing in it:\n\n` +
  `## Summary\nTwo to four sentences.\n\n## Decisions\n- what everyone agreed on\n\n` +
  `## Tasks\n- who: what they will do, by when\n\n## Open\n- what was left unanswered`
const AS_JSON = '\n\nReturn only JSON with "quotes", an empty list, and "answer", the summary in that format.'

/** In the language most of the conversation is in. */
export const summaryPrompt = (transcript: string) => isEnglish(transcript) ? SUMMARY_EN : SUMMARY_PT
export const cloudSummary = (transcript: string) => summaryPrompt(transcript) + AS_JSON

/** What the model wrote, without thinking or a code fence around it. */
export const cleanSummary = (raw: string) =>
  raw.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^\s*```(?:markdown|md)?\s*\n|\n```\s*$/g, '').replace(/^\s*---+\s*$/gm, '')
    .replace(/\n{3,}/g, '\n\n').trim()

export const ANSWER_FORMAT = {
  type: 'json_schema',
  json_schema: {
    name: 'answer',
    schema: {
      type: 'object',
      properties: {
        quotes: { type: 'array', items: { type: 'string', maxLength: 400 }, maxItems: 4 },
        answer: { type: 'string', maxLength: 900 },
      },
      required: ['quotes', 'answer'],
    },
  },
}

/** Keeps the newest part. Drops in large steps, as any change at the start means reading it all again. */
export function recentTranscript(transcript: string, max = MAX_TRANSCRIPT_CHARS): string {
  const excess = transcript.length - max
  if (excess <= 0) return transcript
  const from = Math.ceil(excess / DROP_STEP_CHARS) * DROP_STEP_CHARS
  return transcript.slice(transcript.indexOf('\n', from) + 1)
}

export function systemPrompt(transcript: string): string {
  return `${CONTEXT}${recentTranscript(transcript)}`
}

/** The user's own lines, oldest first, without the label. */
export function ownLines(transcript: string): string[] {
  return transcript.split('\n').flatMap((line) => /^(?:Você|You): (.+)$/.exec(line)?.[1].trim() || [])
    // Questions and requests to others; "I'll tell them, ok?" is still a promise
    .filter((line) => !/\?$/.test(line) || /\b(tá|tá bom|ok|okay|né|beleza|certo|right)\?$/i.test(line))
}

/** Answered with the user's own lines, so the model can't mix up who promised what. */
export const asksForPromises = (question: string) =>
  /\b(eu|minhas?)\b.*\b(promet\w*|promessas?|compromet\w*|fiquei de|combinei)|\bdid i (promise|commit|agree to do)|\bmy (promises|commitments|action items)/i.test(question)

// Asked about one line at a time. Given a list, the small model skips lines or just picks the first.
export const PROMISE_SYSTEM = 'Você classifica frases.'
export const promisePrompt = (line: string) =>
  `Frase dita por uma pessoa em uma reunião: "${line}"\n\n` +
  `Nesta frase, quem fala se compromete a fazer uma tarefa no futuro? Responda sim ou não.`

// Measured on 46 lines. Gemma 4 E4B: all of them right. Qwen3.5 2B: every promise passes, along with about a third of the others
export const PROMISE_CONFIDENCE = { large: 0.6, small: 0.55 }

/** Reads the chances of the first word being yes or no. */
export function saysYes(topLogprobs: unknown, confidence: number): boolean {
  let yes = 0
  let no = 0
  for (const t of Array.isArray(topLogprobs) ? topLogprobs : []) {
    if (typeof t?.token !== 'string' || typeof t.logprob !== 'number') continue
    const word = t.token.trim().toLowerCase()
    if (word === 'sim' || word === 's') yes += Math.exp(t.logprob)
    if (['não', 'nao', 'nã', 'n'].includes(word)) no += Math.exp(t.logprob)
  }
  return yes > 0 && yes / (yes + no) >= confidence
}

export interface Answer {
  /** For promises the quotes are the answer, and text is empty */
  kind: 'answer' | 'promises'
  text: string
  /** Lines of the transcript the answer is based on; only ones that are really there */
  quotes: string[]
}

const simple = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

export function parseAnswer(raw: string, transcript: string): Answer | null {
  let parsed: { answer?: unknown; quotes?: unknown }
  try {
    parsed = JSON.parse(raw.replace(/<think>[\s\S]*?<\/think>/gi, '').replace(/^\s*```(?:json)?|```\s*$/g, '').trim())
  } catch {
    return null
  }
  if (typeof parsed?.answer !== 'string' || !parsed.answer.trim()) return null
  const lines = transcript.split('\n').filter(Boolean).map((line) => ({ line, key: simple(line) }))
  const quotes = new Set<string>()
  for (const quote of Array.isArray(parsed.quotes) ? parsed.quotes : []) {
    const key = typeof quote === 'string' ? simple(quote) : ''
    const found = key.length >= 8 ? lines.find((l) => l.key.includes(key)) : undefined
    if (found) quotes.add(found.line)
  }
  return { kind: 'answer', text: parsed.answer.trim(), quotes: [...quotes].slice(0, MAX_QUOTES) }
}
