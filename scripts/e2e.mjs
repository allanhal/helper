// Runs the packaged app like a user would: starts it, records what the computer plays and the
// mic, and checks the text, the database, Ollama and that nothing stays behind.
//   node scripts/e2e.mjs <path to the app's executable> [folder for screenshots]
// Needs speakers and a mic, which CI sets up as virtual devices. Plays sound: never run it on a
// computer somebody is using. E2E_OLLAMA=<model> also tests Ollama.
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

if (!process.env.CI) throw new Error('Plays sound out loud, so it only runs in CI (set CI=1 in a container)')
const [exe, shots = 'e2e-results'] = process.argv.slice(2)
if (!exe) throw new Error('Usage: node scripts/e2e.mjs <executable>')
const isWindows = process.platform === 'win32'
const PORT = 9333
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const fixtures = path.resolve('test-fixtures')
fs.mkdirSync(shots, { recursive: true })
fs.mkdirSync(fixtures, { recursive: true })

async function fixture(name, url) {
  const file = path.join(fixtures, name)
  for (let attempt = 1; !fs.existsSync(file); attempt++) {
    console.log(`downloading ${name}`)
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(60_000) })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()))
    } catch (err) {
      if (attempt === 3) throw new Error(`${url}: ${err.message}`, { cause: err })
    }
  }
  return file
}
const model = await fixture('ggml-tiny.bin', 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.bin')
const speech = await fixture('jfk.wav', 'https://github.com/ggerganov/whisper.cpp/raw/master/samples/jfk.wav')
// "And so, my fellow Americans, ask not what your country can do for you...". The tiny model mishears some of it, so
// two of these are enough. None of them is in the app's own text.
const spoken = (words) => [/fellow/i, /american/i, /country/i, /can do/i].filter((w) => w.test(words)).length >= 2
const linesOf = (who, words) => words.split('\n').filter((l) => who.test(l)).join('\n')

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'helper-e2e-'))
fs.mkdirSync(path.join(profile, 'whisper-models'))
// The smallest model stands in for the real one, which is too slow for CI
fs.copyFileSync(model, path.join(profile, 'whisper-models', 'ggml-large-v3-turbo.bin'))

const play = (file, device) => isWindows
  ? execFileSync('powershell', ['-NoProfile', '-Command', `(New-Object Media.SoundPlayer '${file}').PlaySync()`], { timeout: 60_000 })
  : execFileSync('paplay', [...(device ? [`--device=${device}`] : []), file], { timeout: 60_000 })

const problems = []
const passed = []
async function check(name, run) {
  const started = Date.now()
  try {
    const detail = await run()
    passed.push(name)
    console.log(`ok   ${name} (${((Date.now() - started) / 1000).toFixed(1)} s)${detail ? `: ${detail}` : ''}`)
  } catch (err) {
    problems.push(name)
    console.log(`FAIL ${name}: ${err.message}`)
  }
}
const must = (ok, message) => { if (!ok) throw new Error(message) }
async function until(what, test, timeoutMs = 30_000) {
  const end = Date.now() + timeoutMs
  for (;;) {
    const value = await test()
    if (value) return value
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await sleep(250)
  }
}

let output = ''
const app = spawn(exe, [`--user-data-dir=${profile}`, `--remote-debugging-port=${PORT}`, ...(process.env.E2E_ARGS?.split(' ') ?? [])], { stdio: ['ignore', 'pipe', 'pipe'] })
const exited = new Promise((resolve) => app.on('exit', resolve))
app.on('error', (err) => { output += err.message })
for (const stream of [app.stdout, app.stderr]) stream.on('data', (d) => { output += d })

const consoleErrors = []
async function connect() {
  const page = await until('the window', async () => {
    const list = await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json(), () => [])
    return list.find((t) => t.type === 'page' && t.url.startsWith('file:'))
  }, 60_000)
  const socket = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
  const waiting = new Map()
  let id = 0
  socket.onmessage = ({ data }) => {
    const m = JSON.parse(data)
    if (m.id) { waiting.get(m.id)?.(m); waiting.delete(m.id) }
    else if (m.method === 'Runtime.exceptionThrown') consoleErrors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text)
    else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') consoleErrors.push(m.params.args.map((a) => a.value ?? a.description).join(' '))
    else if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') consoleErrors.push(m.params.entry.text)
  }
  // An answer never comes if the page is replaced meanwhile
  const send = (method, params = {}, timeoutMs = 180_000) => new Promise((resolve, reject) => {
    const mine = ++id
    const timer = setTimeout(() => { waiting.delete(mine); reject(new Error(`no answer to ${method}`)) }, timeoutMs)
    waiting.set(mine, (m) => { clearTimeout(timer); resolve(m) })
    socket.send(JSON.stringify({ id: mine, method, params }))
  })
  await send('Runtime.enable', {}, 5000)
  await send('Log.enable', {}, 5000)
  return {
    close: () => socket.close(),
    async run(expression, timeoutMs) {
      const { result, error } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, timeoutMs)
      if (error) throw new Error(error.message)
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'error in the page')
      return result.result.value
    },
    async shot(name) {
      const { result } = await send('Page.captureScreenshot')
      fs.writeFileSync(path.join(shots, `${process.platform}-${name}.png`), Buffer.from(result.data, 'base64'))
    },
  }
}

let page
const button = (test) => `[...document.querySelectorAll('button')].find(b => !b.disabled && ${test})`
const click = (names) => page.run(`(() => { const b = ${button(`/^(${names})$/.test(b.textContent.trim())`)}; b?.click(); return !!b })()`)
const clickTip = (pattern) => page.run(`(() => { const b = ${button(`/${pattern}/i.test(b.title)`)}; b?.click(); return !!b })()`)
const text = () => page.run("[document.body.innerText, ...[...document.querySelectorAll('textarea')].map(t => t.value)].join('\\n')")
/** What was written instead. The recording is public, so it can be shown. */
const notHeard = async (err) => { throw new Error(`${err.message}. Written: ${JSON.stringify((await text()).slice(-300))}`) }
const record = () => until('the Record button', () => click('Record|Gravar'), 60_000)
const stop = () => until('the Stop button', () => click('Stop|Parar'))

await check('the app opens and shows its window', async () => {
  // The window can be there before its page is
  await until('the page', async () => {
    const found = await connect().catch(() => null)
    if (!await found?.run("location.protocol === 'file:' && document.readyState === 'complete'", 5000).catch(() => false)) {
      found?.close()
      return false
    }
    page = found
    return true
  }, 60_000)
  // English, and no report about this test
  await page.run("localStorage.setItem('helper-lang', 'en'); localStorage.setItem('helper-auto-report', 'false'); setTimeout(() => location.reload(), 50)")
  await sleep(1000)
  await until('the main screen', async () => /Record|Gravar/.test(await text()), 60_000)
  await page.shot('1-start')
})

if (page) {
  if (isWindows) {
    // Both tracks are mixed on Windows, so each is tested with the other one muted
    for (const [heard, muted] of [['what the computer plays', 'mic'], ['the microphone', 'speaker']]) {
      await check(`hears and transcribes ${heard}`, async () => {
        must(await clickTip(`^mute.*${muted}`), `no button to mute the ${muted}`)
        try {
          await record()
          await until('recording', async () => /Stop|Parar/.test(await text()))
          await sleep(1500)
          play(speech)
          await sleep(2500)
          await page.shot(`2-${muted}-muted`)
          await stop()
          await until('the spoken words', async () => spoken(await text()), 120_000).catch(notHeard)
          await click('Clear|Limpar')
          await until('a clear screen', async () => !spoken(await text()))
        } finally {
          // Otherwise a failure here would silence the next check too
          await click('Clear|Limpar')
          must(await clickTip(`unmute.*${muted}`), `no button to unmute the ${muted}`)
        }
      })
    }
  } else {
    await check('hears the computer and the microphone as different people', async () => {
      await record()
      await until('recording', async () => /Stop|Parar/.test(await text()))
      await sleep(1500)
      play(speech)
      await sleep(1000)
      play(process.env.E2E_MIC_SPEECH, process.env.E2E_MIC_SINK)
      await sleep(2500)
      await page.shot('2-recording')
      await stop()
      await until('the spoken words', async () => spoken(linesOf(/^(Others|Outros): /i, await text())), 120_000).catch(notHeard)
      await until('the words from the mic', async () => /^(You|Você): .*meeting/im.test(await text()), 60_000)
    })
  }
  await page.shot('3-text')

  await check('the database writes, reads and deletes', async () => {
    await page.run(`electronAPI.startUnderstandingSession(${JSON.stringify(process.env.E2E_OLLAMA || 'none')})`)
    await page.run('electronAPI.stopUnderstandingSession()')
    const [session] = await page.run('electronAPI.dbGetSessions()')
    must(session?.id, 'the session was not saved')
    must(await page.run(`electronAPI.dbGetSession(${JSON.stringify(session.id)})`), 'the session could not be read')
    await page.run(`electronAPI.dbDeleteSession(${JSON.stringify(session.id)})`)
    must(!(await page.run('electronAPI.dbGetSessions()')).some((s) => s.id === session.id), 'the session was not deleted')
  })

  if (process.env.E2E_OLLAMA) {
    const name = JSON.stringify(process.env.E2E_OLLAMA)
    await check('downloads an Ollama model', async () => {
      const result = await page.run(`electronAPI.pullOllamaModel(${name})`)
      must(result.ok, result.reason)
      must((await page.run('electronAPI.getOllamaModels()')).some((m) => m.name === process.env.E2E_OLLAMA), 'the model is not listed')
    })
    await check('finds a question and answers it with Ollama', async () => {
      await page.run(`electronAPI.onQuestionDetected(q => { if (q) window.e2eQuestion = JSON.stringify(q) });
        electronAPI.onAnswerGenerated(a => { if (a) window.e2eAnswer = JSON.stringify(a) });
        electronAPI.startUnderstandingSession(${name})`)
      await page.run('electronAPI.resumeUnderstandingSession()') // as when recording starts
      const talk = 'Others: We are planning the trip to France and I am writing the guide for the whole team, so please help me with the facts. '
        + 'I have one question for you now and I need a clear answer. What is the capital city of France? Please tell me the name of the capital.'
      await page.run(`electronAPI.pushTranscriptChunk(${JSON.stringify(talk)})`)
      const answer = await until('an answer', () => page.run('window.e2eAnswer'), 120_000)
      must(await page.run('window.e2eQuestion'), 'no question was found')
      await page.run('electronAPI.stopUnderstandingSession()')
      return answer.slice(0, 200)
    })
    await check('writes a summary with Ollama', async () => {
      must((await page.run(`electronAPI.setOllamaModel(${name})`)).ok, 'the model could not be chosen')
      const result = await page.run(`electronAPI.summarize('Person 1: We will launch the app on Friday.\\nYou: I agree. I will tell the team today.')`)
      must(result?.text, `no summary: ${JSON.stringify(result)}`)
      return result.text.replace(/\s+/g, ' ').slice(0, 200)
    })
  }

  await check('no errors in the console', async () => {
    must(consoleErrors.length === 0, consoleErrors.join('\n').slice(0, 2000))
  })

  await check('closes and leaves nothing running', async () => {
    await page.run('setTimeout(() => window.close(), 50)')
    must(await Promise.race([exited.then(() => true), sleep(20_000)]), 'the app did not close')
    await sleep(1500)
    const processes = isWindows ? execFileSync('tasklist', { encoding: 'utf8' }) : execFileSync('ps', ['-eo', 'args'], { encoding: 'utf8' })
    const left = processes.split('\n').filter((l) => !l.includes('<defunct>') && /whisper-(cli|server)|parec|linux-audio-helper/.test(l))
    must(left.length === 0, left.join('; '))
  })
}

if (app.exitCode === null) app.kill()
fs.writeFileSync(path.join(shots, `${process.platform}-app.log`), output)
if (problems.length > 0) console.log(`--- end of the app's output\n${output.slice(-5000)}`)
console.log(`\n${passed.length} passed, ${problems.length} failed`)
process.exit(problems.length > 0 ? 1 : 0)
