// Turns "who spoke when" into named lines. The live engine follows voices on the Mac's audio
// and numbers them in order of appearance; its answers trail the sound by about a second.

/** [start ms, end ms, voice] */
export type Turn = [number, number, number]
/** [text, start ms, end ms], with times counted from the start of the phrase */
export type Word = [string, number, number]

export interface Line {
  /** 1 for the first person heard, or null when unknown */
  person: number | null
  text: string
}

const MIN_PERSON_MS = 800 // shorter voices are usually mistakes
const WAIT_MS = 700
const MAX_TRAIL_MS = 3000 // further behind than this, the engine has stopped
const MAX_TURNS = 20_000
const MIN_RUN_WORDS = 2

export function createSpeakerTimeline(
  send: (recording: number, samples: Float32Array) => void, sampleRate = 16000,
) {
  let ready = false
  let recording = 1
  let sentMs = 0
  let base: number | null = null
  let until = 0
  let turns: Turn[] = []
  const talked = new Map<number, number>()
  const people = new Map<number, number>()
  const phrases = new Map<number, { start: number; end: number | null }>()
  let waiting: Array<() => void> = []

  const personOf = (voice: number | null) => voice === null ? null : people.get(voice) ?? null

  /** The voice heard most between two moments. */
  const voiceIn = (start: number, end: number): number | null => {
    const heard = new Map<number, number>()
    for (let i = turns.length - 1; i >= 0 && turns[i][1] > start; i--) {
      const shared = Math.min(end, turns[i][1]) - Math.max(start, turns[i][0])
      if (shared > 0) heard.set(turns[i][2], (heard.get(turns[i][2]) ?? 0) + shared)
    }
    return [...heard].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
  }

  const reset = () => {
    recording++
    sentMs = 0
    base = null
    until = 0
    turns = []
    talked.clear()
    people.clear()
    phrases.clear()
  }

  return {
    setReady(value: boolean) {
      if (value !== ready) reset()
      ready = value
    },
    reset,
    /** Adds the Mac's audio. `atMs` counts from the start of this recording. */
    push(samples: Float32Array, atMs: number) {
      if (!ready) return
      // Voices keep their number when recording is stopped and started again
      if (atMs === 0 || base === null) base = sentMs - atMs
      send(recording, samples)
      sentMs += samples.length / sampleRate * 1000
    },
    add(update: { recording: number; until: number; turns: Turn[] }) {
      if (update.recording !== recording) return
      until = update.until
      for (const turn of update.turns) {
        turns.push(turn)
        const total = (talked.get(turn[2]) ?? 0) + turn[1] - turn[0]
        talked.set(turn[2], total)
        if (total >= MIN_PERSON_MS && !people.has(turn[2])) people.set(turn[2], people.size + 1)
      }
      if (turns.length > MAX_TURNS) turns = turns.slice(-MAX_TURNS / 2)
      waiting.forEach((done) => done())
      waiting = []
    },
    /** Notes where a phrase is, while it is spoken and once more when it ends. */
    note(id: number, startMs: number, endMs: number | null) {
      if (base === null) return
      phrases.set(id, { start: startMs + base, end: endMs === null ? null : endMs + base })
      if (phrases.size > 50) phrases.delete(phrases.keys().next().value!)
    },
    /** Who is most likely saying a phrase, for live words. */
    personFor(id: number): number | null {
      const phrase = phrases.get(id)
      return phrase ? personOf(voiceIn(phrase.start, phrase.end ?? until)) : null
    },
    /** Waits briefly until the engine has heard the whole phrase. */
    async settled(id: number): Promise<void> {
      const end = phrases.get(id)?.end
      if (end == null || until === 0 || end - until > MAX_TRAIL_MS) return
      const deadline = performance.now() + WAIT_MS
      // Phrases end with a little silence that doesn't matter here
      while (until < end - 200) {
        const left = deadline - performance.now()
        if (left <= 0) return
        await new Promise<void>((resolve) => { waiting.push(resolve); setTimeout(resolve, left) })
      }
    },
    /** Splits a finished phrase where the person changes. */
    split(id: number, text: string, words: Word[]): Line[] {
      const phrase = phrases.get(id)
      if (!phrase) return [{ person: null, text }]
      const whole = [{ person: personOf(voiceIn(phrase.start, phrase.end ?? until)), text }]
      if (words.length === 0) return whole

      const runs: Array<{ voice: number; words: string[] }> = []
      for (const [word, start, end] of words) {
        const from = phrase.start + start
        const to = phrase.start + Math.max(end, start + 50)
        const voice = voiceIn(from, to) ?? voiceIn(from - 300, to + 300) ?? runs.at(-1)?.voice
        if (voice === undefined) return whole
        if (runs.at(-1)?.voice === voice) runs.at(-1)!.words.push(word)
        else runs.push({ voice, words: [word] })
      }
      // Word times are off by a fraction of a second: a change belongs at the end of a sentence nearby
      for (let i = 1; i < runs.length; i++) {
        const before = runs[i - 1].words
        const after = runs[i].words
        if (/[.?!]$/.test(before.at(-1) ?? '')) continue
        const ahead = after.slice(0, 2).findIndex((w) => /[.?!]$/.test(w))
        const back = before.slice(-3, -1).findLastIndex((w) => /[.?!]$/.test(w))
        if (ahead >= 0) before.push(...after.splice(0, ahead + 1))
        else if (back >= 0) after.unshift(...before.splice(Math.max(0, before.length - 3) + back + 1))
      }
      const lines: Line[] = []
      for (const run of runs) {
        if (run.words.length === 0) continue
        const person = personOf(run.voice)
        const last = lines.at(-1)
        // A lone word in the middle of a sentence is a timing error, but "Yes." is an answer
        const stray = run.words.length < MIN_RUN_WORDS && !/[.?!]$/.test(run.words.at(-1)!)
        if (last && (last.person === person || person === null || stray)) last.text += ' ' + run.words.join(' ')
        else lines.push({ person, text: run.words.join(' ') })
      }
      return lines
    },
  }
}

export type SpeakerTimeline = ReturnType<typeof createSpeakerTimeline>
