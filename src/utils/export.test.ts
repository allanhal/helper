import { describe, expect, it } from 'vitest'
import { timeLines, toHtml, toMarkdown, toSrt, toText } from './export'

const talk = {
  title: 'Conversation', date: '2 Jan 2027', transcriptTitle: 'Transcript',
  transcript: 'Person 1: The price is *10* <b>now</b>.\nYou: Ok.\nAn edited line', summary: '',
}
const summary = '## Summary\nShort & **clear**.\n\n## Tasks\n- You: call <Ana>\n- Person 1: wait'

describe('exporting', () => {
  it('leaves plain text as it is without a summary', () => {
    expect(toText(talk, talk.transcript)).toBe(talk.transcript)
    expect(toText({ ...talk, summary }, 'x')).toMatch(/^Summary\n[^]*Transcript\nx$/)
  })

  it('writes Markdown without letting speech become formatting', () => {
    const md = toMarkdown({ ...talk, summary })
    expect(md).toContain('**Person 1:** The price is \\*10\\* \\<b\\>now\\</b\\>.')
    expect(md).toContain('\n\nAn edited line\n')
    expect(md.indexOf('## Summary')).toBeLessThan(md.indexOf('## Transcript'))
  })

  it('escapes speech and the summary in the page for the PDF', () => {
    const html = toHtml({ ...talk, summary })
    expect(html).toContain('<b>Person 1:</b> The price is *10* &lt;b&gt;now&lt;/b&gt;.')
    expect(html).toContain('<ul><li>You: call &lt;Ana&gt;</li><li>Person 1: wait</li></ul>')
    expect(html).toContain('<p>Short &amp; <b>clear</b>.</p>')
  })
})

describe('subtitles', () => {
  it('uses the real times, in order, and repeats lines correctly', () => {
    const times = [
      { text: 'You: Ok.', startMs: 5000, endMs: 6000 },
      { text: 'Person 1: Hi.', startMs: 1000, endMs: 2500 },
      { text: 'You: Ok.', startMs: 3_661_001, endMs: 3_662_000 },
    ]
    expect(toSrt('You: Ok.\nPerson 1: Hi.\nYou: Ok.', times)).toBe(
      '1\n00:00:01,000 --> 00:00:02,500\nPerson 1: Hi.\n\n'
      + '2\n00:00:05,000 --> 00:00:06,000\nYou: Ok.\n\n'
      + '3\n01:01:01,001 --> 01:01:02,000\nYou: Ok.\n')
  })

  it('places edited lines between their neighbours', () => {
    const srt = toSrt('A\nchanged by hand\nB', [{ text: 'A', startMs: 0, endMs: 1000 }, { text: 'B', startMs: 1500, endMs: 2000 }])
    expect(srt).toContain('00:00:01,000 --> 00:00:01,500\nchanged by hand')
  })

  it('splits long lines and keeps every word', () => {
    const text = `You: ${'one two three, four five six. '.repeat(10).trim()}`
    const srt = toSrt(text, [{ text, startMs: 0, endMs: 20_000 }])
    const said = srt.split('\n\n').map((cue) => cue.trim().split('\n')[2])
    expect(said.join(' ')).toBe(text)
    expect(Math.max(...said.map((l) => l.length))).toBeLessThanOrEqual(84)
    expect(srt).toContain('--> 00:00:20,000')
  })

  it('shares a phrase between people', () => {
    expect(timeLines(['aaa', 'a'], 0, 4000)).toEqual([{ text: 'aaa', startMs: 0, endMs: 3000 }, { text: 'a', startMs: 3000, endMs: 4000 }])
  })
})
