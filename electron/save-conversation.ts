import { BrowserWindow, dialog } from 'electron'
import fs from 'fs'
import { logger } from './logger.js'

// Saves the conversation in the format the user picked. The text comes ready from the window
// (src/utils/export.ts); a PDF is printed from its HTML version.

const FORMATS: Record<string, string> = { txt: 'Text', md: 'Markdown', pdf: 'PDF', srt: 'SubRip' }

export async function htmlToPdf(html: string): Promise<Buffer> {
  const page = new BrowserWindow({
    show: false,
    webPreferences: { javascript: false, sandbox: true, nodeIntegration: false, contextIsolation: true, partition: 'pdf' },
  })
  try {
    // Nothing but the text itself may be loaded
    page.webContents.session.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !details.url.startsWith('data:') }))
    await page.loadURL(`data:text/html;charset=utf-8;base64,${Buffer.from(html).toString('base64')}`)
    return await page.webContents.printToPDF({ pageSize: 'A4', margins: { top: 0.7, bottom: 0.7, left: 0.7, right: 0.7 } })
  } finally {
    page.destroy()
  }
}

export async function saveConversation(window: BrowserWindow, content: unknown, format: unknown): Promise<'saved' | 'cancelled' | 'failed'> {
  if (typeof content !== 'string' || typeof format !== 'string' || !Object.keys(FORMATS).includes(format)) return 'failed'
  const { canceled, filePath } = await dialog.showSaveDialog(window, {
    defaultPath: `transcript-${new Date().toISOString().slice(0, 10)}.${format}`,
    filters: [{ name: FORMATS[format], extensions: [format] }],
  })
  if (canceled || !filePath) return 'cancelled'
  try {
    await fs.promises.writeFile(filePath, format === 'pdf' ? await htmlToPdf(content) : content)
    return 'saved'
  } catch (err) {
    logger.error('Save error', err)
    return 'failed'
  }
}
