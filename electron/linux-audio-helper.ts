import { execFile, spawn, type ChildProcess } from 'child_process'

// The Linux counterpart of native/audio-helper: records what the computer plays and the built-in
// mic as separate tracks, through PulseAudio or PipeWire. Runs as its own process, started by
// native-audio.ts, and speaks the same protocol (see main.swift). Ends when stdin closes.

type Source = 'system' | 'mic'

const FOLLOW_MS = 2000
const SETTLE_MS = 3000
const RESTART_MS = 1000

const recorders: Partial<Record<Source, { child: ChildProcess; device: string }>> = {}
const settled = new Set<Source>()
let ready = false
let ending = false

function send(type: 's' | 'm' | 'j', payload: Buffer) {
  const header = Buffer.alloc(5)
  header.write(type, 0, 'latin1')
  header.writeUInt32LE(payload.length, 1)
  process.stdout.write(Buffer.concat([header, payload]))
}

const event = (e: Record<string, unknown>) => send('j', Buffer.from(JSON.stringify(e)))

function attempted(source: Source) {
  settled.add(source)
  if (ready || settled.size < 2) return
  ready = true
  event({ event: 'ready' })
}

function pactl(...args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile('pactl', args, { timeout: 3000, env: { ...process.env, LC_ALL: 'C' } }, (err, stdout) => resolve(err ? '' : stdout.trim()))
  })
}

async function pickDevice(source: Source): Promise<string | null> {
  if (source === 'system') {
    const sink = await pactl('get-default-sink')
    return sink ? `${sink}.monitor` : null
  }
  const names = (await pactl('list', 'short', 'sources')).split('\n').map((line) => line.split('\t')[1] ?? '')
  const builtIn = names.find((n) => /^alsa_input\.(pci|platform)-/.test(n))
  if (builtIn) return builtIn
  const fallback = await pactl('get-default-source')
  return fallback && !fallback.endsWith('.monitor') ? fallback : null
}

async function follow(source: Source) {
  const device = await pickDevice(source)
  const running = recorders[source]
  if (ending || device === running?.device) return
  if (!device) {
    if (!running) {
      if (!settled.has(source)) event({ event: 'error', source, message: source === 'mic' ? 'no microphone found' : 'no speakers found' })
      attempted(source)
    }
    return
  }
  delete recorders[source]
  running?.child.kill()
  const child = spawn('parec', [
    `--device=${device}`, '--format=s16le', '--rate=16000', '--channels=1', '--latency-msec=40', '--client-name=Meeting Helper',
  ], { stdio: ['ignore', 'pipe', 'ignore'] })
  const mine = recorders[source] = { child, device }
  let started = false
  let odd = Buffer.alloc(0)
  child.stdout.on('data', (data: Buffer) => {
    if (recorders[source] !== mine) return
    if (!started) {
      started = true
      event({ event: source === 'mic' ? 'mic-started' : 'system-started', sampleRate: 16000 })
      attempted(source)
    }
    // A read can end in the middle of a sample
    const all = odd.length > 0 ? Buffer.concat([odd, data]) : data
    const whole = all.length - all.length % 2
    odd = Buffer.from(all.subarray(whole))
    if (whole > 0) send(source === 'mic' ? 'm' : 's', all.subarray(0, whole))
  })
  let over = false
  const ended = (message: string) => {
    if (over || ending || recorders[source] !== mine) return
    over = true
    event({ event: 'error', source, message })
    attempted(source)
    // Leaves a pause before trying again
    setTimeout(() => { if (recorders[source] === mine) delete recorders[source] }, RESTART_MS)
  }
  child.on('error', () => ended('parec could not start'))
  child.on('exit', () => ended('recording stopped'))
}

function end() {
  ending = true
  for (const { child } of Object.values(recorders)) child.kill()
  process.exit(0)
}

process.stdin.on('end', end).on('close', end).resume()
process.stdout.on('error', end)
process.on('SIGTERM', end)

const followBoth = () => { void follow('system'); void follow('mic') }
followBoth()
setInterval(followBoth, FOLLOW_MS)
setTimeout(() => { attempted('system'); attempted('mic') }, SETTLE_MS)
