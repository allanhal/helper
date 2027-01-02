declare global {
  const __APP_VERSION__: string
  interface TranscribeResult {
    model: string
    text: string
    language?: string
    /** [text, start ms, end ms], when known */
    words?: Array<[string, number, number]>
  }

  interface AssistantStatus {
    state: 'unsupported' | 'missing' | 'downloading' | 'loading' | 'ready' | 'failed'
    /** Share downloaded, 0 to 1 */
    done: number
    provider: AssistantProvider
    /** Size of the recommended model */
    downloadGb: number
    /** A better model than the one in use: not downloaded yet, or the share downloaded so far */
    upgrade: 'available' | number | null
  }

  type CloudProvider = 'claude' | 'openai'
  type AssistantProvider = 'local' | CloudProvider
  type CloudError = 'key' | 'credit' | 'limit' | 'model' | 'offline' | 'rejected' | 'failed'
  type SummaryError = CloudError | 'no-model'
  type SettingsProblem = CloudError | 'endpoint' | 'missing-key' | 'storage'

  interface AssistantSettings {
    provider: AssistantProvider
    localSupported: boolean
    claude: { endpoint: string; model: string; hasKey: boolean }
    openai: { endpoint: string; model: string; hasKey: boolean }
  }

  interface AssistantAnswer {
    /** For promises the quotes are the answer, and text is empty */
    kind: 'answer' | 'promises'
    text: string
    /** Transcript lines it is based on */
    quotes: string[]
  }

  /** Recording waits while the speech models load */
  interface EngineStatus {
    loading: boolean
    /** Share downloaded, 0 to 1 */
    done: number
  }

  type AudioSource = 'system' | 'mic'

  interface NativeAudioStatus {
    system: boolean
    mic: boolean
    errors: Partial<Record<AudioSource, string>>
  }

  interface NativeAudioFrame {
    source: AudioSource
    /** 16 kHz mono Int16 LE */
    pcm: Uint8Array
  }

  interface ModelInfo {
    name: string
    label: string
    sizeMb: number
    ramMb: number
    stars: number
    source?: 'local'
    exists: boolean
    downloading: boolean
    active: boolean
    selected: boolean
  }

  interface SystemStats {
    freeMb: number
    totalMb: number
    processMb: number
    cpuCount: number
  }

  /** ModelInfo extended with transient UI-only download state */
  interface ModelState extends ModelInfo {
    downloadPct?: number
    downloadError?: string
  }

  interface DownloadProgress {
    model: string
    pct: number       // 0–100, -1 = error
    mb?: number
    totalMb?: number
    /** Exact bytes received so far (added for fine-grained speed/ETA UI). */
    bytesDownloaded?: number
    /** Exact total bytes from Content-Length (0 if unknown). */
    totalBytes?: number
    done?: boolean
    error?: string
  }

  interface ModelDownloadComplete {
    model: string
    ok: boolean
    error?: string
  }

  interface QuestionContext {
    has_question: boolean
    question: string
    last_updated_at: number
  }

  interface AnswerContext {
    question: string
    answer: string
    confidence: number
    last_updated_at: number
  }

  type ThreadId = 'question' | 'answer'

  interface ThreadStatus {
    id: ThreadId
    label: string
    running: boolean
    last_ran_at: number | null
    last_duration_ms: number | null
    error: string | null
    trigger_chars: number
    chars_since_last: number
    model: string
    call_count: number
    input_tokens: number
    output_tokens: number
    last_prompt_chars: number
    last_response_chars: number
  }

  interface StoredActionItem {
    id: number
    task: string
    owner: string | null
    deadline: string | null
    done: boolean
  }

  interface StoredSession {
    id: string
    started_at: number
    ended_at: number | null
    summary: string
    chunk_count: number
    topics: string[]
    action_items: StoredActionItem[]
    key_decisions: string[]
  }

  interface ElectronAPI {
    // Platform
    platform: string
    // Audio
    getDesktopSourceId: () => Promise<string | null>
    prepareTranscriber: () => Promise<EngineStatus>
    onEngineStatus: (cb: (status: EngineStatus) => void) => () => void
    /** Newest sound of a phrase being spoken; a new id starts a new phrase, `complete` ends it */
    pushLiveText: (source: AudioSource | undefined, id: number, samples: Float32Array, complete?: boolean) => void
    /** The Mac's audio without gaps, for telling speakers apart */
    pushMacAudio: (recording: number, samples: Float32Array) => void
    onLiveSpeakers: (cb: (update: { recording: number; until: number; turns: Array<[number, number, number]> }) => void) => () => void
    onLiveText: (cb: (update: { source: AudioSource | 'mixed'; id: number; text: string }) => void) => () => void
    onLiveTextReady: (cb: (ready: boolean) => void) => () => void
    /** Text so far of a phrase still being spoken; empty when unavailable */
    transcribeDraft: (samples: Float32Array, source?: AudioSource) => Promise<string>
    transcribe: (samples: Float32Array, source?: AudioSource, waitedMs?: number, id?: number) => Promise<TranscribeResult[]>
    mergeTranscripts: (results: TranscribeResult[]) => Promise<{ ok: boolean; reason?: string }>
    saveFile: (content: string, format: 'txt' | 'md' | 'pdf' | 'srt') => Promise<'saved' | 'cancelled' | 'failed'>
    openScreenRecordingSettings: () => Promise<void>
    getPermissionStatus: () => Promise<{ mic: string; screen: string }>
    // Native audio (macOS 14.2+)
    nativeAudioAvailable: () => Promise<boolean>
    startNativeAudio: () => Promise<NativeAudioStatus>
    stopNativeAudio: () => Promise<void>
    playTestSound: () => Promise<void>
    openAudioSettings: (source: AudioSource) => Promise<void>
    onNativeAudioFrame: (cb: (frame: NativeAudioFrame) => void) => () => void
    onNativeAudioStatus: (cb: (status: NativeAudioStatus) => void) => () => void
    // Diagnostics reports
    previewReport: () => Promise<unknown>
    setAutoReport: (on: boolean) => Promise<void>
    // Logging
    log: (level: 'info' | 'warn' | 'error', message: string, data?: unknown) => Promise<void>
    getLogPath: () => Promise<string>
    // Model management
    getAllModels: () => Promise<ModelInfo[]>
    setActiveModel: (name: string) => Promise<{ ok: boolean; reason?: string }>
    toggleModelSelected: (name: string) => Promise<{ ok: boolean; reason?: string }>
    downloadModel: (name: string) => Promise<{ ok: boolean; alreadyExists?: boolean; reason?: string }>
    deleteModel: (name: string) => Promise<{ ok: boolean; reason?: string }>
    importModelFile: (srcPath: string) => Promise<{ ok: boolean; name?: string; reason?: string }>
    ensureDefaultModel: () => Promise<{ present: boolean; model: string }>
    // System stats
    getSystemStats: () => Promise<SystemStats>
    onSystemStats: (cb: (s: SystemStats) => void) => () => void
    // Ollama model config
    getOllamaModel: () => Promise<string>
    setOllamaModel: (model: string) => Promise<{ ok: boolean }>
    getOllamaModels: () => Promise<Array<{ name: string; size: number }>>
    pullOllamaModel: (name: string) => Promise<{ ok: boolean; reason?: string }>
    // Push events
    onDownloadProgress: (cb: (p: DownloadProgress) => void) => () => void
    onModelDownloadComplete: (cb: (p: ModelDownloadComplete) => void) => () => void
    onMergeChunk: (cb: (text: string) => void) => () => void
    onMergeDone: (cb: (result: { ok: boolean; reason?: string }) => void) => () => void
    // Questions about the conversation
    prepareAssistant: () => Promise<AssistantStatus>
    downloadAssistant: () => Promise<void>
    askAssistant: (question: string, transcript: string) => Promise<AssistantAnswer | { error: CloudError } | null>
    /** Null when another request replaced it */
    summarize: (transcript: string) => Promise<{ text: string } | { error: SummaryError } | null>
    getAssistantSettings: () => Promise<AssistantSettings>
    /** Tries the key first. An empty key keeps the saved one. Resolves to what is wrong, or null. */
    saveAssistantSettings: (input: { provider: AssistantProvider; endpoint?: string; model?: string; key?: string }) => Promise<SettingsProblem | null>
    forgetAssistantKey: (provider: CloudProvider) => Promise<AssistantSettings>
    /** Lets the model read new lines ahead of the next question */
    catchUpAssistant: (transcript: string) => void
    onAssistantStatus: (cb: (status: AssistantStatus) => void) => () => void

    // Live Understanding
    startUnderstandingSession: (model?: string) => Promise<{ ok: boolean }>
    stopUnderstandingSession: () => Promise<{ ok: boolean }>
    pushTranscriptChunk: (text: string) => Promise<{ ok: boolean }>
    clearUnderstanding: () => Promise<{ ok: boolean }>
    resumeUnderstandingSession: () => Promise<{ ok: boolean }>
    pauseUnderstandingSession: () => Promise<{ ok: boolean }>
    onQuestionDetected:  (cb: (ctx: QuestionContext | null) => void) => () => void
    onAnswerGenerated:   (cb: (ctx: AnswerContext | null) => void) => () => void
    onThreadsStatus:     (cb: (statuses: ThreadStatus[]) => void) => () => void
    // Sessions DB
    dbGetSessions: (topicFilter?: string) => Promise<StoredSession[]>
    dbGetSession: (id: string) => Promise<StoredSession | null>
    dbDeleteSession: (id: string) => Promise<{ ok: boolean }>
    dbGetTopics: () => Promise<Array<{ name: string; count: number }>>
    dbUpdateActionDone: (id: number, done: boolean) => Promise<{ ok: boolean }>
  }

  interface Window {
    electronAPI: ElectronAPI
  }
}

export {}
