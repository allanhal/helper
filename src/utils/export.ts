// Turns the conversation into text, Markdown, a page to print as PDF, or subtitles.

export type ExportFormat = 'txt' | 'md' | 'pdf' | 'srt'

/** When a line was said, in ms from the first recording */
export interface LineTime {
  text: string
  startMs: number
  endMs: number
}

export interface Conversation {
  title: string
  date: string
  transcriptTitle: string
  transcript: string
  /** Markdown with "## " sections and "- " items, or empty */
  summary: string
}

const linesOf = (transcript: string) => transcript.split('\n').map((l) => l.trim()).filter(Boolean)

/** Splits "You: hello" into who and what. Edited lines may have no name. */
function speakerOf(line: string): { who: string; said: string } {
  const match = /^([^:\n]{1,30}): (.+)$/.exec(line)
  return match ? { who: match[1], said: match[2] } : { who: '', said: line }
}

const escapeMarkdown = (text: string) => text.replace(/[\\`*_[\]<>#|~]/g, '\\$&').replace(/^(\d+)([.)])/, '$1\\$2').replace(/^([-+])/, '\\$1')
const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export function toText({ summary, transcriptTitle }: Conversation, transcript: string): string {
  return summary ? `${summary.replace(/^#+ /gm, '')}\n\n${transcriptTitle}\n${transcript}` : transcript
}

export function toMarkdown(c: Conversation): string {
  const talk = linesOf(c.transcript).map((line) => {
    const { who, said } = speakerOf(line)
    return who ? `**${escapeMarkdown(who)}:** ${escapeMarkdown(said)}` : escapeMarkdown(said)
  })
  return [`# ${c.title}`, c.date, c.summary, `## ${c.transcriptTitle}`, ...talk].filter(Boolean).join('\n\n') + '\n'
}

/** The few kinds of Markdown a summary has. Everything is escaped first. */
function summaryHtml(summary: string): string {
  const bold = (text: string) => escapeHtml(text).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
  const out: string[] = []
  let items: string[] = []
  const close = () => { if (items.length > 0) out.push(`<ul>${items.join('')}</ul>`); items = [] }
  for (const line of linesOf(summary)) {
    const item = /^[-*•] (.+)$/.exec(line)
    if (item) { items.push(`<li>${bold(item[1])}</li>`); continue }
    close()
    const heading = /^#+ (.+)$/.exec(line)
    out.push(heading ? `<h2>${bold(heading[1])}</h2>` : `<p>${bold(line)}</p>`)
  }
  close()
  return out.join('\n')
}

export function toHtml(c: Conversation): string {
  const talk = linesOf(c.transcript).map((line) => {
    const { who, said } = speakerOf(line)
    return `<p>${who ? `<b>${escapeHtml(who)}:</b> ` : ''}${escapeHtml(said)}</p>`
  })
  return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(c.title)}</title><style>
body { font: 11pt/1.5 -apple-system, "Segoe UI", Ubuntu, sans-serif; color: #1d1d1f; margin: 0 }
h1 { font-size: 18pt; margin: 0 } h2 { font-size: 13pt; margin: 18pt 0 4pt; break-after: avoid }
p { margin: 0 0 5pt; orphans: 2; widows: 2 } ul { margin: 0; padding-left: 16pt } .date { color: #6e6e73 }
</style></head><body><h1>${escapeHtml(c.title)}</h1><p class="date">${escapeHtml(c.date)}</p>
${summaryHtml(c.summary)}
<h2>${escapeHtml(c.transcriptTitle)}</h2>
${talk.join('\n')}
</body></html>`
}

const MAX_CUE_CHARS = 84 // two lines of subtitles
const CHARS_PER_SECOND = 15
const MIN_CUE_MS = 1000

/** Shares a phrase's time between its lines, by length. */
export function timeLines(lines: string[], startMs: number, endMs: number): LineTime[] {
  const total = lines.reduce((sum, l) => sum + l.length, 0) || 1
  let at = startMs
  return lines.map((text) => {
    const from = at
    at += (endMs - startMs) * text.length / total
    return { text, startMs: from, endMs: at }
  })
}

/** Breaks a long line into pieces that fit on screen, after punctuation when possible. */
function pieces(text: string): string[] {
  const out: string[] = []
  let rest = text
  while (rest.length > MAX_CUE_CHARS) {
    const part = rest.slice(0, MAX_CUE_CHARS + 1)
    const stop = Math.max(...['. ', '? ', '! ', ', '].map((mark) => part.lastIndexOf(mark)))
    const space = part.lastIndexOf(' ')
    const cut = stop > MAX_CUE_CHARS / 3 ? stop + 1 : space > 0 ? space : MAX_CUE_CHARS
    out.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trim()
  }
  return rest ? [...out, rest] : out
}

const stamp = (ms: number) => {
  const t = Math.max(0, Math.round(ms))
  const two = (n: number) => String(n).padStart(2, '0')
  return `${two(Math.floor(t / 3_600_000))}:${two(Math.floor(t / 60_000) % 60)}:${two(Math.floor(t / 1000) % 60)},${String(t % 1000).padStart(3, '0')}`
}

/** Subtitles. Lines the user edited or added have no time of their own, so they follow the line before. */
export function toSrt(transcript: string, times: LineTime[]): string {
  const left = new Map<string, LineTime[]>()
  for (const time of times) left.set(time.text, [...(left.get(time.text) ?? []), time])
  const lines = linesOf(transcript).map((text) => ({ text, time: left.get(text)?.shift() }))

  let before = 0
  const timed = lines.map(({ text, time }, i) => {
    if (time) { before = time.endMs; return time }
    const next = lines.slice(i + 1).find((l) => l.time)?.time?.startMs ?? Infinity
    const wanted = Math.max(MIN_CUE_MS, text.length / CHARS_PER_SECOND * 1000)
    const endMs = next > before ? Math.min(before + wanted, next) : before + wanted
    const guess = { text, startMs: before, endMs }
    before = endMs
    return guess
  })
  return timed
    .sort((a, b) => a.startMs - b.startMs)
    .flatMap((line) => timeLines(pieces(line.text), line.startMs, line.endMs))
    .map((cue, i) => `${i + 1}\n${stamp(cue.startMs)} --> ${stamp(cue.endMs)}\n${cue.text}\n`)
    .join('\n')
}
