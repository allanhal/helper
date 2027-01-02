const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('electronAPI', {
  // Platform info (synchronous, no IPC needed)
  platform: process.platform,
  // Audio
  getDesktopSourceId: () => ipcRenderer.invoke('get-desktop-source-id'),
  prepareTranscriber: () => ipcRenderer.invoke('prepare-transcriber'),
  pushLiveText: (source, id, samples, complete) => ipcRenderer.send('live-text:push', source, id, samples, complete),
  pushMacAudio: (recording, samples) => ipcRenderer.send('live-text:mac-audio', recording, samples),
  onLiveSpeakers: (cb) => {
    const handler = (_e, update) => cb(update)
    ipcRenderer.on('live-speakers', handler)
    return () => ipcRenderer.removeListener('live-speakers', handler)
  },
  onEngineStatus: (cb) => {
    const handler = (_e, status) => cb(status)
    ipcRenderer.on('engine-status', handler)
    return () => ipcRenderer.removeListener('engine-status', handler)
  },
  onLiveText: (cb) => {
    const handler = (_e, update) => cb(update)
    ipcRenderer.on('live-text', handler)
    return () => ipcRenderer.removeListener('live-text', handler)
  },
  onLiveTextReady: (cb) => {
    const handler = (_e, ready) => cb(ready)
    ipcRenderer.on('live-text-ready', handler)
    return () => ipcRenderer.removeListener('live-text-ready', handler)
  },
  transcribeDraft: (samples, source) => ipcRenderer.invoke('transcribe-draft', samples, source),
  transcribe: (samples, source, waitedMs, id) => ipcRenderer.invoke('transcribe', samples, source, waitedMs, id),
  mergeTranscripts: (results) => ipcRenderer.invoke('merge-transcripts', results),
  saveFile: (content, format) => ipcRenderer.invoke('save-file', content, format),
  openScreenRecordingSettings: () => ipcRenderer.invoke('open-screen-recording-settings'),
  getPermissionStatus: () => ipcRenderer.invoke('get-permission-status'),
  // Native audio (macOS 14.2+)
  nativeAudioAvailable: () => ipcRenderer.invoke('native-audio:available'),
  startNativeAudio: () => ipcRenderer.invoke('native-audio:start'),
  stopNativeAudio: () => ipcRenderer.invoke('native-audio:stop'),
  playTestSound: () => ipcRenderer.invoke('native-audio:test-sound'),
  openAudioSettings: (source) => ipcRenderer.invoke('open-audio-settings', source),
  onNativeAudioFrame: (cb) => {
    const handler = (_e, frame) => cb(frame)
    ipcRenderer.on('native-audio-frame', handler)
    return () => ipcRenderer.removeListener('native-audio-frame', handler)
  },
  onNativeAudioStatus: (cb) => {
    const handler = (_e, status) => cb(status)
    ipcRenderer.on('native-audio-status', handler)
    return () => ipcRenderer.removeListener('native-audio-status', handler)
  },
  // Diagnostics reports
  previewReport: () => ipcRenderer.invoke('report:preview'),
  setAutoReport: (on) => ipcRenderer.invoke('report:auto', on),
  // Logging
  log: (level, message, data) => ipcRenderer.invoke('log', level, message, data),
  getLogPath: () => ipcRenderer.invoke('get-log-path'),
  // Model management
  getAllModels: () => ipcRenderer.invoke('get-all-models'),
  setActiveModel: (name) => ipcRenderer.invoke('set-active-model', name),
  downloadModel: (name) => ipcRenderer.invoke('download-model', name),
  deleteModel: (name) => ipcRenderer.invoke('delete-model', name),
  importModelFile: (srcPath) => ipcRenderer.invoke('import-model-file', srcPath),
  ensureDefaultModel: () => ipcRenderer.invoke('ensure-default-model'),
  // Model selection
  toggleModelSelected: (name) => ipcRenderer.invoke('toggle-model-selected', name),
  // System stats
  getSystemStats: () => ipcRenderer.invoke('get-system-stats'),
  onSystemStats: (cb) => {
    const handler = (_e, s) => cb(s)
    ipcRenderer.on('system-stats', handler)
    return () => ipcRenderer.removeListener('system-stats', handler)
  },
  // Ollama model config
  getOllamaModel: () => ipcRenderer.invoke('get-ollama-model'),
  setOllamaModel: (model) => ipcRenderer.invoke('set-ollama-model', model),
  getOllamaModels: () => ipcRenderer.invoke('get-ollama-models'),
  pullOllamaModel: (name) => ipcRenderer.invoke('pull-ollama-model', name),
  // Push events
  onDownloadProgress: (cb) => {
    const handler = (_e, p) => cb(p)
    ipcRenderer.on('model-download-progress', handler)
    return () => ipcRenderer.removeListener('model-download-progress', handler)
  },
  onModelDownloadComplete: (cb) => {
    const handler = (_e, p) => cb(p)
    ipcRenderer.on('model-download-complete', handler)
    return () => ipcRenderer.removeListener('model-download-complete', handler)
  },
  onMergeChunk: (cb) => {
    const handler = (_e, text) => cb(text)
    ipcRenderer.on('merge-chunk', handler)
    return () => ipcRenderer.removeListener('merge-chunk', handler)
  },
  onMergeDone: (cb) => {
    const handler = (_e, result) => cb(result)
    ipcRenderer.on('merge-done', handler)
    return () => ipcRenderer.removeListener('merge-done', handler)
  },
  // Questions about the conversation
  prepareAssistant: () => ipcRenderer.invoke('assistant:prepare'),
  downloadAssistant: () => ipcRenderer.invoke('assistant:download'),
  askAssistant: (question, transcript) => ipcRenderer.invoke('assistant:ask', question, transcript),
  summarize: (transcript) => ipcRenderer.invoke('assistant:summarize', transcript),
  getAssistantSettings: () => ipcRenderer.invoke('assistant:settings'),
  saveAssistantSettings: (input) => ipcRenderer.invoke('assistant:save-settings', input),
  forgetAssistantKey: (provider) => ipcRenderer.invoke('assistant:forget-key', provider),
  catchUpAssistant: (transcript) => ipcRenderer.send('assistant:catch-up', transcript),
  onAssistantStatus: (cb) => {
    const handler = (_e, status) => cb(status)
    ipcRenderer.on('assistant-status', handler)
    return () => ipcRenderer.removeListener('assistant-status', handler)
  },

  // Live Understanding
  startUnderstandingSession: (model) => ipcRenderer.invoke('start-understanding-session', model),
  stopUnderstandingSession: () => ipcRenderer.invoke('stop-understanding-session'),
  pushTranscriptChunk: (text) => ipcRenderer.invoke('push-transcript-chunk', text),
  clearUnderstanding: () => ipcRenderer.invoke('clear-understanding'),
  resumeUnderstandingSession: () => ipcRenderer.invoke('resume-understanding-session'),
  pauseUnderstandingSession: () => ipcRenderer.invoke('pause-understanding-session'),
  onQuestionDetected: (cb) => {
    const handler = (_e, ctx) => cb(ctx)
    ipcRenderer.on('understanding-question', handler)
    return () => ipcRenderer.removeListener('understanding-question', handler)
  },
  onAnswerGenerated: (cb) => {
    const handler = (_e, ctx) => cb(ctx)
    ipcRenderer.on('understanding-answer', handler)
    return () => ipcRenderer.removeListener('understanding-answer', handler)
  },
  onThreadsStatus: (cb) => {
    const handler = (_e, statuses) => cb(statuses)
    ipcRenderer.on('threads-status', handler)
    return () => ipcRenderer.removeListener('threads-status', handler)
  },
  // Sessions DB
  dbGetSessions: (topicFilter) => ipcRenderer.invoke('db:getSessions', topicFilter),
  dbGetSession: (id) => ipcRenderer.invoke('db:getSession', id),
  dbDeleteSession: (id) => ipcRenderer.invoke('db:deleteSession', id),
  dbGetTopics: () => ipcRenderer.invoke('db:getTopics'),
  dbUpdateActionDone: (id, done) => ipcRenderer.invoke('db:updateActionDone', id, done),
})
