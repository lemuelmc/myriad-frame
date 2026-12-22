/**
 * Myriad Frame — Electron + Vue 3 desktop front-end for sd-cli (stable-diffusion.cpp).
 * Author: Lemuel Raganas
 * License: Apache License 2.0 — permissive; allows use, modification, and distribution
 * (commercial or private) provided the license notice and copyright are preserved.
 */

import { contextBridge, ipcRenderer } from 'electron'
import type {
  AllConfigs,
  AudioGenerationRequest,
  AudioRuntimeCheckResult,
  AudioRuntimeVersionInfo,
  AudioStatusInfo,
  ChatMessage,
  ConfigUpdateStatus,
  DownloadEntry,
  DownloadProgress,
  DownloadsListResult,
  GenProgress,
  GenerationRequest,
  GenStateInfo,
  HubCatalog,
  UpscaleRequest,
  UpscaleResult,
  HubCheckResult,
  InitState,
  InitStatus,
  LlmEnhanceResult,
  LlmStatusInfo,
  LogLevel,
  LogsInfo,
  MaskSaveRequest,
  MaskSaveResult,
  ResizeSaveRequest,
  ResizeSaveResult,
  ModelFile,
  ModelType,
  PlatformInfo,
  ResolutionEntry,
  RuntimeCheckResult,
  RuntimeKey,
  RuntimeVersionInfo,
  MovePayload,
  Session,
  SessionExportResult,
  SessionFolder,
  SessionInputs,
  Settings,
  ThemeKey,
  TokenEntry,
  TokenEntryInput,
  TokenEntryResult,
  TokenImportResult
} from '@shared/types'

export interface AboutInfo {
  name: string
  version: string
  electron: string
  chrome: string
  node: string
  platform: string
}

const api = {
  // app
  configs: (): Promise<AllConfigs> => ipcRenderer.invoke('app:configs'),
  /** Full init state; lets the renderer catch up on init events it missed. */
  initState: (): Promise<InitState> => ipcRenderer.invoke('app:initState'),
  /**
   * Result of the launch-time config update check (the `updates:available`
   * push payload), or null before the first check of the session completes.
   * The renderer pulls it on mount to catch up when the check completed
   * before it mounted — the same pattern as initState().
   */
  updateStatus: (): Promise<ConfigUpdateStatus | null> => ipcRenderer.invoke('updates:get'),
  platform: (): Promise<PlatformInfo> => ipcRenderer.invoke('app:platform'),
  resolutions: (diffusionType: string): Promise<ResolutionEntry[]> =>
    ipcRenderer.invoke('app:resolutions', diffusionType),
  about: (): Promise<AboutInfo> => ipcRenderer.invoke('app:about'),
  pickImages: (): Promise<string[]> => ipcRenderer.invoke('app:pickImages'),
  /**
   * Parameterized media picker (the sampling.json channel `accepts` lists:
   * audio for S2V, images for FLF2V's end-image). Resolves [] when canceled.
   */
  pickMedia: (filters: { name: string; extensions: string[] }[]): Promise<string[]> =>
    ipcRenderer.invoke('app:pickMedia', filters),
  /** Native directory picker (the LoRA dialog's custom dir); null when canceled. */
  pickDirectory: (): Promise<string | null> => ipcRenderer.invoke('app:pickDirectory'),
  imageFromPath: (p: string): Promise<string> => ipcRenderer.invoke('app:imageFromPath', p),
  /**
   * Persist a cropped / resized image (PNG data URL from the ResizeCropOverlay)
   * as a NEW file under data/media/resize — the original file is never modified.
   * Resolves the absolute written path; rejects on a malformed payload.
   */
  resizeSave: (req: ResizeSaveRequest): Promise<ResizeSaveResult> =>
    ipcRenderer.invoke('resize:save', req),
  /** Resolves the absolute saved file path, or null when canceled/failed. */
  saveMediaFile: (p: string): Promise<string | null> => ipcRenderer.invoke('app:saveMediaFile', p),
  /**
   * Convert a generated .wav to MP3 / FLAC / OGG / M4A (plans/save-audio-as-format.md).
   * The converted file lands next to the source — or in `outputDir` when
   * given (a folder the user picked); resolves its absolute path, or null
   * on invalid input / conversion failure (the renderer toasts it).
   */
  convertAudioAs: (
    p: string,
    format: 'mp3' | 'flac' | 'ogg' | 'm4a',
    bitrateKbps?: number,
    outputDir?: string
  ): Promise<string | null> =>
    ipcRenderer.invoke('app:convertAudio', p, format, bitrateKbps, outputDir),
  /**
   * Extract a single frame from a generated video at `timeSeconds` as a PNG
   * under data/media/frames/ (plans/video-frame-extraction.md). Resolves the
   * absolute written path, or null when the source is missing / extraction
   * fails (the renderer toasts the error).
   */
  extractFrame: (p: string, timeSeconds: number): Promise<string | null> =>
    ipcRenderer.invoke('app:extractFrame', p, timeSeconds),
  /**
   * Extract a downscaled JPEG preview frame (data URL) at `timeSeconds` —
   * the avi scrub preview (the streamable branch scrubs the native <video>
   * element instead). Resolves the data URL, or null on failure.
   */
  extractFramePreview: (p: string, timeSeconds: number): Promise<string | null> =>
    ipcRenderer.invoke('app:extractFramePreview', p, timeSeconds),
  /**
   * Probe video metadata ({ durationSec, fps? }) for the avi slider bounds +
   * frame stepping (the streamable branch reads duration natively from the
   * <video> element). Resolves null on missing source / probe failure.
   */
  probeVideo: (p: string): Promise<{ durationSec: number; fps?: number } | null> =>
    ipcRenderer.invoke('app:probeVideo', p),
  /**
   * Probe audio metadata ({ durationSec }) for the Wan2.2 S2V
   * audio-duration → frames suggestion. Resolves null on missing source /
   * probe failure.
   */
  probeAudio: (p: string): Promise<{ durationSec: number } | null> =>
    ipcRenderer.invoke('app:probeAudio', p),
  /** Reveal the file in the OS file manager (selects the file). */
  showInFolder: (p: string): Promise<boolean> => ipcRenderer.invoke('app:showInFolder', p),
  /** Open the file with the OS default application (e.g. the .avi video player). */
  openPath: (p: string): Promise<boolean> => ipcRenderer.invoke('app:openPath', p),

  // runtime
  runtimeVersions: (): Promise<RuntimeVersionInfo[]> => ipcRenderer.invoke('runtime:versions'),
  /**
   * Resolves `true` when the download completes, `false` when Pause/Cancel
   * aborted it (expected — not an error, so the invoke never rejects for it).
   */
  runtimeDownload: (version: string, key: RuntimeKey): Promise<boolean> =>
    ipcRenderer.invoke('runtime:download', version, key),
  /** Fetch the remote runtime config; writes the override when it differs. */
  runtimeCheckUpdates: (): Promise<RuntimeCheckResult> =>
    ipcRenderer.invoke('runtime:checkUpdates'),
  /** Delete the runtime config override so the bundled config becomes active. */
  runtimeResetConfig: (): Promise<void> => ipcRenderer.invoke('runtime:resetConfig'),

  // hub
  hubCatalog: (): Promise<HubCatalog | null> => ipcRenderer.invoke('hub:catalog'),
  hubRefresh: (): Promise<HubCatalog> => ipcRenderer.invoke('hub:refresh'),
  /** Fetch the remote hub config; writes the override when it differs. */
  hubCheckUpdates: (): Promise<HubCheckResult> => ipcRenderer.invoke('hub:checkUpdates'),
  /** Delete the hub config override so the bundled config becomes active. */
  hubResetConfig: (): Promise<void> => ipcRenderer.invoke('hub:resetConfig'),

  // models
  modelsList: (type: ModelType): Promise<ModelFile[]> => ipcRenderer.invoke('models:list', type),
  /**
   * Resolves the destination path on success. When Pause/Cancel aborts the
   * download (expected — not an error), resolves the '' sentinel instead of
   * rejecting; the settings store rethrows DOWNLOAD_ABORTED_MESSAGE for it.
   */
  modelsDownload: (
    type: ModelType,
    url: string,
    provider?: string,
    force?: boolean,
    family?: string
  ): Promise<string> =>
    ipcRenderer.invoke('models:download', type, url, provider, force, family),
  /**
   * Delete ONE installed file. `provider` / `diffusionType` scope the delete
   * to the row's exact directory (list rows); `url` (catalog-entry sites
   * only) enables the gated chain-resolution fallback that reaches a
   * shared-URL file stored under another family's dir. Omitting the context
   * keeps the legacy delete-all-matches behavior.
   */
  modelsRemove: (
    type: ModelType,
    name: string,
    provider?: string,
    diffusionType?: string,
    url?: string
  ): Promise<void> => ipcRenderer.invoke('models:remove', type, name, provider, diffusionType, url),
  /**
   * Verify an installed model file. `provider` / `diffusionType` (the catalog
   * entry's fields) scope pathFor's resolution to the entry's exact
   * family/provider slot; `url` doubles as the resolution's expectUrl.
   */
  modelsVerify: (
    type: ModelType,
    name: string,
    url: string,
    provider?: string,
    diffusionType?: string
  ): Promise<{ ok: boolean; actual: number; expected: number; exists: boolean }> =>
    ipcRenderer.invoke('models:verify', type, name, url, provider, diffusionType),

  // downloads registry
  downloadsList: (): Promise<DownloadsListResult> => ipcRenderer.invoke('downloads:list'),
  /**
   * Cancel or remove a download. `arg` is either a runtime version (short
   * numeric string) or a model download URL (full http(s)://). The manager
   * validates the value against both namespaces and throws if it matches
   * neither, so a future bad value fails loudly.
   */
  downloadsCancel: (arg: string): Promise<void> => ipcRenderer.invoke('downloads:cancel', arg),
  downloadsSetPaused: (paused: boolean): Promise<void> => ipcRenderer.invoke('downloads:setPaused', paused),

  // tokens (data/hub-tokens.json — Settings → Tokens)
  tokensList: (): Promise<TokenEntry[]> => ipcRenderer.invoke('tokens:list'),
  tokensAdd: (input: TokenEntryInput): Promise<TokenEntryResult> =>
    ipcRenderer.invoke('tokens:add', input),
  tokensUpdate: (key: string, token: string): Promise<TokenEntryResult> =>
    ipcRenderer.invoke('tokens:update', key, token),
  tokensDelete: (key: string): Promise<void> =>
    ipcRenderer.invoke('tokens:delete', key),
  /** Main shows the open dialog, parses the file, merges entries; null when canceled. */
  tokensImportFile: (): Promise<TokenImportResult | null> =>
    ipcRenderer.invoke('tokens:importFile'),
  /** Main shows the save dialog and writes the raw JSON; null when canceled. */
  tokensExportFile: (): Promise<string | null> =>
    ipcRenderer.invoke('tokens:exportFile'),
  // Registered source NAMES (deduped) — populates the token dialog's source dropdown.
  sourcesList: (): Promise<string[]> => ipcRenderer.invoke('sources:list'),

  // settings
  settingsGet: (): Promise<Settings> => ipcRenderer.invoke('settings:get'),
  settingsSave: (patch: Partial<Settings>): Promise<Settings> => ipcRenderer.invoke('settings:save', patch),

  // theme: persists the selection in main, broadcasts the change back so the
  // renderer applies it live (preload can't reach the renderer's Pinia store —
  // they're isolated contexts — so this goes through IPC).
  setTheme: (key: ThemeKey): Promise<void> => ipcRenderer.invoke('theme:set', key),
  onThemeChange: (cb: (key: ThemeKey) => void): void => {
    ipcRenderer.on('theme:changed', (_e, key: ThemeKey) => cb(key))
  },

  // logs
  /** Read the tail of data/logs/latest.log (Settings → Logs, read on demand). */
  logsGet: (): Promise<LogsInfo> => ipcRenderer.invoke('logs:get'),
  /**
   * Fire-and-forget renderer console forwarding (installed in renderer
   * main.ts). `send`, not `invoke` — no response is needed and per-call
   * request/response overhead is unnecessary for chatty renderer output.
   */
  logsForward: (level: LogLevel, args: unknown[]): void =>
    ipcRenderer.send('logs:forward', level, args),

  // sessions
  sessionsList: (): Promise<Session[]> => ipcRenderer.invoke('sessions:list'),
  sessionsGet: (id: string): Promise<Session | null> => ipcRenderer.invoke('sessions:get', id),
  sessionsCreate: (name?: string, folderId?: string | null): Promise<Session> =>
    ipcRenderer.invoke('sessions:create', name, folderId),
  sessionsRename: (id: string, name: string): Promise<Session> => ipcRenderer.invoke('sessions:rename', id, name),
  sessionsRemove: (id: string): Promise<void> => ipcRenderer.invoke('sessions:remove', id),
  sessionsRemoveMessage: (id: string, messageId: string): Promise<Session> =>
    ipcRenderer.invoke('sessions:removeMessage', id, messageId),
  sessionsSetInputs: (id: string, patch: SessionInputs): Promise<Session> =>
    ipcRenderer.invoke('sessions:setInputs', id, patch),
  /** Export a session bundle; null = the user cancelled the folder picker. */
  sessionsExport: (sessionId: string): Promise<SessionExportResult | null> =>
    ipcRenderer.invoke('sessions:export', sessionId),

  // session folders (plans/session-folders.md)
  sessionsFoldersList: (): Promise<SessionFolder[]> => ipcRenderer.invoke('sessions:foldersList'),
  sessionsFolderCreate: (name: string, parentId?: string | null): Promise<SessionFolder> =>
    ipcRenderer.invoke('sessions:folderCreate', name, parentId),
  sessionsFolderRename: (id: string, name: string): Promise<void> => ipcRenderer.invoke('sessions:folderRename', id, name),
  /** Returns the ids of all removed sessions (empty for 'unparent'). */
  sessionsFolderRemove: (id: string, mode: 'unparent' | 'delete'): Promise<string[]> =>
    ipcRenderer.invoke('sessions:folderRemove', id, mode),
  /** One channel for session AND folder reparent/reorder. */
  sessionsMove: (payload: MovePayload): Promise<void> => ipcRenderer.invoke('sessions:move', payload),

  // masks (data/tmp/masks — inpaint / outpaint)
  /** Persist the painted mask (and padded init image for outpaint) as PNGs. */
  masksSave: (req: MaskSaveRequest): Promise<MaskSaveResult> =>
    ipcRenderer.invoke('masks:save', req),
  /** Delete saved mask / init files; paths outside data/tmp/masks are ignored. */
  masksClear: (paths: string[]): Promise<void> => ipcRenderer.invoke('masks:clear', paths),
  /**
   * Pushed when main purged a stale inpaint/outpaint reference during
   * gen:start (the mask/background file no longer exists) — the renderer must
   * drop its sticky maskState (main already showed the warning dialog).
   */
  onMasksInvalidated: (cb: (p: { sessionId: string }) => void): void => {
    ipcRenderer.on('masks:invalidated', (_e, p: { sessionId: string }) => cb(p))
  },

  // generation
  genPreview: (req: GenerationRequest): Promise<{ binary: string; args: string[]; command: string }> => ipcRenderer.invoke('gen:preview', req),
  genStart: (req: GenerationRequest): Promise<string> => ipcRenderer.invoke('gen:start', req),
  genStop: (sessionId: string): Promise<void> => ipcRenderer.invoke('gen:stop', sessionId),
  genIsRunning: (sessionId: string): Promise<boolean> => ipcRenderer.invoke('gen:isRunning', sessionId),
  genState: (sessionId: string): Promise<GenStateInfo> => ipcRenderer.invoke('gen:state', sessionId),
  // image upscaler
  upscaleStart: (req: UpscaleRequest): Promise<UpscaleResult> => ipcRenderer.invoke('upscale:start', req),

  // llm (prompt enhancer)
  /** One-shot prompt enhancement through the configured llama.cpp model.
   *  `family` selects the hub system_prompts entry; `target` discriminates
   *  ('lyric_gen' = the lyrics writer). */
  llmEnhance: (req: { prompt: string; family?: string; target?: string }): Promise<LlmEnhanceResult> => ipcRenderer.invoke('llm:enhance', req),
  /** Cancel the in-flight enhancement (the Enhance button's second click). */
  llmStop: (): Promise<void> => ipcRenderer.invoke('llm:stop'),
  /** Runtime + model status for the Settings → Language Models row + Enhance gating. */
  llmStatus: (): Promise<LlmStatusInfo> => ipcRenderer.invoke('llm:status'),
  /** Manual (re)install of the llama.cpp runtime; resolves the binary path. */
  llmInstallRuntime: (): Promise<string> => ipcRenderer.invoke('llm:installRuntime'),
  /** Pushed during a manual runtime install (the runtime:progress pattern). */
  onLlmProgress: (cb: (p: DownloadProgress) => void): void => {
    ipcRenderer.on('llm:progress', (_e, p: DownloadProgress) => cb(p))
  },

  // audio (text-to-music — the llm pattern, plans/audio-cpp-text-to-music.md)
  /** Runtime status for the music feature gating (audio.cpp, data/bin/audio/). */
  audioStatus: (): Promise<AudioStatusInfo> => ipcRenderer.invoke('audio:status'),
  /** Manual (re)install of the audio.cpp runtime; resolves the binary path. */
  audioInstallRuntime: (): Promise<string> => ipcRenderer.invoke('audio:installRuntime'),
  /** All configured audio runtime versions (newest first) with install/download state. */
  audioVersions: (): Promise<AudioRuntimeVersionInfo[]> => ipcRenderer.invoke('audio:versions'),
  /**
   * Download one audio runtime version for the given platform key. Resolves
   * `true` on completion, `false` when Pause/Cancel aborted it (expected — the
   * invoke never rejects for it; the renderer translates the sentinel).
   */
  audioDownload: (version: string, key: string): Promise<boolean> =>
    ipcRenderer.invoke('audio:download', version, key),
  /** Fetch the remote audio runtime config; writes the override when it differs. */
  audioCheckUpdates: (): Promise<AudioRuntimeCheckResult> =>
    ipcRenderer.invoke('audio:checkUpdates'),
  /** Delete the audio runtime config override so the bundled config becomes active. */
  audioResetConfig: (): Promise<void> => ipcRenderer.invoke('audio:resetConfig'),
  /** Pushed during a manual runtime install (the llm:progress pattern). */
  onAudioProgress: (cb: (p: { version: string } & DownloadProgress) => void): void => {
    ipcRenderer.on('audio:progress', (_e, p: { version: string } & DownloadProgress) => cb(p))
  },
  /**
   * Start a text-to-music generation through the audio.cpp runtime. Dedicated
   * handler (NOT gen:start) — resolves the assistant message id once the child
   * has been spawned; progress/done/error arrive on `gen:progress` (the
   * gen:start event pattern), the result .wav rides the done event's image.
   */
  audioGenerate: (req: AudioGenerationRequest): Promise<string> =>
    ipcRenderer.invoke('audio:generate', req),
  /** Kill the in-flight audio generation for the session (Send→Stop pattern). */
  audioStop: (sessionId: string): Promise<void> => ipcRenderer.invoke('audio:stop', sessionId),
  /**
   * Pushed when the audio handler drops a non-fatal music option (e.g. a stale
   * musicLora path — the flag is omitted, generation continues). The renderer
   * toasts with the line (plans/ace-step-sampling-support.md Phase 4).
   */
  onAudioNotice: (cb: (message: string) => void): void => {
    ipcRenderer.on('audio:notice', (_e, message: string) => cb(message))
  },
  /**
   * Music counterpart of genPreview (plans/ace-step-sampling-support.md
   * Phase 7): returns the binary + full argument list + pasteable command line
   * audio:generate WOULD spawn, without spawning (debug.preview-gated).
   */
  audioPreview: (req: AudioGenerationRequest): Promise<{ binary: string; args: string[]; command: string }> =>
    ipcRenderer.invoke('audio:preview', req),
  /** Whether an audio generation is currently running for the session. */
  audioIsRunning: (sessionId: string): Promise<boolean> => ipcRenderer.invoke('audio:isRunning', sessionId),

  // events (main -> renderer)
  onInitStatus: (cb: (s: InitStatus) => void): void => {
    ipcRenderer.on('init:status', (_e, s: InitStatus) => cb(s))
  },
  onAppReady: (cb: (p: { platform?: PlatformInfo }) => void): void => {
    ipcRenderer.on('app:ready', (_e, p) => cb(p))
  },
  /** Pushed when the launch-time update check finds config changes (detect-only). */
  onUpdateAvailable: (cb: (p: ConfigUpdateStatus) => void): void => {
    ipcRenderer.on('updates:available', (_e, p: ConfigUpdateStatus) => cb(p))
  },
  /**
   * Pushed when the launch-time app-version check finds a version strictly
   * greater than the bundled one (detect-only). The renderer toasts with a
   * download link.
   */
  onAppUpdateAvailable: (cb: (p: boolean) => void): void => {
    ipcRenderer.on('app:available', (_e, p: boolean) => cb(p))
  },
  onGenProgress: (cb: (p: GenProgress) => void): void => {
    ipcRenderer.on('gen:progress', (_e, p: GenProgress) => cb(p))
  },
  onRuntimeProgress: (cb: (p: { version: string } & DownloadProgress) => void): void => {
    ipcRenderer.on('runtime:progress', (_e, p) => cb(p))
  },
  onModelsProgress: (cb: (p: { type: ModelType; url: string } & DownloadProgress) => void): void => {
    ipcRenderer.on('models:progress', (_e, p) => cb(p))
  },
  onHubProgress: (cb: (p: { message: string }) => void): void => {
    ipcRenderer.on('hub:progress', (_e, p: { message: string }) => cb(p))
  },
  onDownloadsChanged: (cb: (p: DownloadsListResult) => void): void => {
    ipcRenderer.on('downloads:changed', (_e, p: DownloadsListResult) => cb(p))
  }
}

export type RendererApi = typeof api

contextBridge.exposeInMainWorld('api', api)

export type { ChatMessage, DownloadEntry }
