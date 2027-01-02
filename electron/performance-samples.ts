import { app, powerMonitor } from 'electron'
import { execFile } from 'child_process'
import fs from 'fs'
import os from 'os'

// How the computer was coping while speech was transcribed, for diagnostics.ts to report.

const SAMPLE_EVERY_MS = 10_000
const MAX_SAMPLES = 180

const isMac = process.platform === 'darwin'
const MB = 1024 ** 2

function run(command: string, args: string[]): Promise<string> {
  return new Promise(resolve => {
    execFile(command, args, { timeout: 3000, maxBuffer: 8 * MB }, (err, stdout) => resolve(err ? '' : stdout))
  })
}

const numberIn = (text: string, pattern: RegExp): number | null => {
  const value = Number(pattern.exec(text)?.[1] ?? NaN)
  return Number.isFinite(value) ? value : null
}

/** Memory in use the way Activity Monitor counts it. macOS keeps little memory strictly "free". */
export function parseVmStat(text: string): number | null {
  const page = numberIn(text, /page size of (\d+)/)
  const pages = (name: string) => numberIn(text, new RegExp(`${name}:\\s+(\\d+)`))
  const anonymous = pages('Anonymous pages')
  const wired = pages('Pages wired down')
  const compressed = pages('Pages occupied by compressor')
  if (page === null || anonymous === null || wired === null || compressed === null) return null
  return Math.round((anonymous - (pages('Pages purgeable') ?? 0) + wired + compressed) * page / MB)
}

/** Totals for the speech engines and Ollama. Other programs are never recorded. */
export function parseProcesses(text: string) {
  const engine = { mb: 0, cpu: 0 }
  const ollama = { mb: 0, cpu: 0 }
  const liveText = { mb: 0, cpu: 0 }
  const assistant = { mb: 0, cpu: 0 }
  for (const line of text.split('\n')) {
    const match = /^\s*(\d+)\s+([\d.]+)\s+(.+)$/.exec(line)
    if (!match) continue
    const name = match[3].split('/').pop()!.trim()
    const target = /^whisper-(server|cli)$/.test(name) ? engine : /^ollama/i.test(name) ? ollama : name === 'live-text' ? liveText
      : name === 'llama-server' ? assistant : null
    if (!target) continue
    target.mb += Math.round(Number(match[1]) / 1024)
    target.cpu += Math.round(Number(match[2]))
  }
  return { engine, ollama, liveText, assistant }
}

export async function takeSample() {
  const [vm, system, processes, power] = isMac
    ? await Promise.all([
      run('/usr/bin/vm_stat', []),
      run('/usr/sbin/sysctl', ['kern.memorystatus_vm_pressure_level', 'vm.swapusage']),
      run('/bin/ps', ['-axo', 'rss=,%cpu=,comm=']),
      run('/usr/bin/pmset', ['-g']),
    ])
    : ['', '', '', '']
  const totalMb = Math.round(os.totalmem() / MB)
  const usedMb = parseVmStat(vm) ?? totalMb - Math.round(os.freemem() / MB)
  const own = app.getAppMetrics()
  const pressure = numberIn(system, /pressure_level: (\d)/)
  // Named powermode on Macs that also have High Power Mode (2)
  const lowPower = numberIn(power, /\b(?:low)?powermode\s+(\d)/)
  return {
    at: Date.now(),
    memoryUsedMb: usedMb,
    memoryAvailableMb: totalMb - usedMb,
    memoryPressure: pressure === null ? null : ({ 1: 'normal', 2: 'warning', 4: 'critical' }[pressure] ?? null),
    swapUsedMb: numberIn(system, /used = ([\d.]+)M/),
    appMb: Math.round(own.reduce((sum, p) => sum + p.memory.workingSetSize, 0) / 1024),
    appCpu: Math.round(own.reduce((sum, p) => sum + p.cpu.percentCPUUsage, 0)),
    ...parseProcesses(processes),
    load: +os.loadavg()[0].toFixed(1),
    // macOS gives apps a heat level, not degrees
    heat: isMac ? powerMonitor.getCurrentThermalState() : 'unknown',
    onBattery: powerMonitor.isOnBatteryPower(),
    lowPowerMode: lowPower === null ? null : lowPower === 1,
  }
}

type Sample = Awaited<ReturnType<typeof takeSample>>
const samples: Sample[] = []
let lastSampleAt = 0

/** Call while transcribing. Returns at once and does nothing if a sample was taken recently. */
export function samplePerformance() {
  if (Date.now() - lastSampleAt < SAMPLE_EVERY_MS) return
  lastSampleAt = Date.now()
  takeSample().then(sample => {
    samples.push(sample)
    if (samples.length > MAX_SAMPLES) samples.shift()
  }).catch(() => { /* a missing sample must never affect transcription */ })
}

export const getSamples = (): readonly Sample[] => samples

async function readHardware() {
  const [sysctl, gpu] = isMac
    ? await Promise.all([
      run('/usr/sbin/sysctl', ['hw.model', 'hw.perflevel0.physicalcpu', 'hw.perflevel1.physicalcpu']),
      run('/usr/sbin/ioreg', ['-rc', 'AGXAccelerator', '-d1']),
    ])
    : ['', '']
  const disk = await fs.promises.statfs(app.getPath('userData')).catch(() => null)
  return {
    platform: process.platform,
    os: process.getSystemVersion(),
    arch: process.arch,
    // For example Mac16,12. Tells a fanless MacBook Air from a Pro with the same chip.
    model: /hw\.model: (\S+)/.exec(sysctl)?.[1] ?? 'unknown',
    chip: os.cpus()[0]?.model ?? 'unknown',
    cores: os.cpus().length,
    performanceCores: numberIn(sysctl, /perflevel0\.physicalcpu: (\d+)/),
    efficiencyCores: numberIn(sysctl, /perflevel1\.physicalcpu: (\d+)/),
    gpuCores: numberIn(gpu, /"gpu-core-count" = (\d+)/),
    ramMb: Math.round(os.totalmem() / MB),
    diskFreeGb: disk && Math.round(disk.bavail * disk.bsize / 1024 ** 3),
  }
}

let hardware: ReturnType<typeof readHardware> | undefined
export const getHardware = () => hardware ??= readHardware()
