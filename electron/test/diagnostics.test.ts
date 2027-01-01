import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { isPackaged: true, getVersion: () => '0.0.0', getPath: () => '/nonexistent', getAppMetrics: () => [] },
  powerMonitor: { isOnBatteryPower: () => false, getCurrentThermalState: () => 'nominal' },
}))
const recentLog: unknown[] = vi.hoisted(() => [])
vi.mock('../logger.js', () => ({ recentLog, logger: { info() {}, warn() {}, error() {} } }))

Object.assign(process, { getSystemVersion: () => '15.0' })

const { parseProcesses, parseVmStat } = await import('../performance-samples')
const { buildReport, errorLabel, recordEvent, withoutPaths } = await import('../diagnostics')

describe('diagnostics report', () => {
  it('never includes transcript text quoted by an error', async () => {
    recordEvent('a', new Error('whisper.cpp error:\n[00:00] our secret salary plan'), 'error')
    try { JSON.parse('secret salary') } catch (err) { recordEvent('b', err, 'error') }
    recentLog.push(
      { at: 0, level: 'ERROR', message: 'Failed', data: new Error('said secret') },
      { at: 0, level: 'INFO', message: 'Mic stream started: "secret AirPods"', data: { text: 'secret', lastOutput: 'salary', ms: 42, language: 'pt' } },
      { at: 0, level: 'INFO', message: 'x', data: ['secret'] }, { at: 0, level: 'INFO', message: 'x', data: 'secret' })
    const text = JSON.stringify(await buildReport())
    expect(text).not.toContain('secret')
    expect(text).not.toContain('salary')
    expect(text).toContain('"ms":42,"language":"pt"')
  })

  it('keeps useful known errors', () => {
    expect(errorLabel(new Error('whisper-server HTTP 500'))).toBe('whisper-server HTTP 500')
    expect(errorLabel(Object.assign(new Error('spawn /Users/x'), { code: 'ENOENT' }))).toBe('ENOENT')
  })

  it('counts only the speech engine and Ollama', () => {
    const { engine, ollama } = parseProcesses(
      ' 2048 50.0 /Applications/Meeting Helper.app/Contents/Resources/whisper-server\n 1024 9.0 /Applications/Private.app/Private\n 4096 1.0 ollama\n')
    expect(engine).toEqual({ mb: 2, cpu: 50 })
    expect(ollama).toEqual({ mb: 4, cpu: 1 })
  })

  it('reads memory use like Activity Monitor', () => {
    expect(parseVmStat('(page size of 1048576 bytes)\nAnonymous pages: 100.\nPages purgeable: 10.\nPages wired down: 20.\nPages occupied by compressor: 5.')).toBe(115)
    expect(parseVmStat('')).toBeNull()
  })

  it('removes folders that reveal the account name', () => {
    expect(withoutPaths('cannot open /Users/jane doe/Library/a.bin: denied')).toBe('cannot open <path>: denied')
  })
})
