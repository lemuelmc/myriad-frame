/**
 * Myriad Frame — Electron + Vue 3 desktop front-end for sd-cli (stable-diffusion.cpp).
 * Author: Lemuel Raganas
 * License: Apache License 2.0 — permissive; allows use, modification, and distribution
 * (commercial or private) provided the license notice and copyright are preserved.
 */

import { defineStore } from 'pinia'
import { watch } from 'vue'
import type {
  AudioRuntimeCheckResult,
  AudioRuntimeVersionInfo,
  DownloadEntry,
  DownloadProgress,
  DownloadsListResult,
  HubCheckResult,
  LlmStatusInfo,
  ModelFile,
  ModelType,
  PerformanceSettings,
  RuntimeCheckResult,
  RuntimeVersionInfo,
  SamplingDefaults,
  Settings
} from '@shared/types'
import { DOWNLOAD_ABORTED_MESSAGE, applySamplingOverrides } from '@shared/types'
import type { ThemeKey } from '@shared/types'
import { applyTheme, assertThemeKey, currentTheme, THEMES } from '../theme'
import { toast } from '../toast'
import { useAppStore } from './app'

export interface ModelDownloadState {
  type: ModelType
  url: string
  downloadedBytes: number
  totalBytes: number
}

export interface RuntimeDownloadState {
  version: string
  downloadedBytes: number
  totalBytes: number
  /** 'downloading' while fetching, 'extracting' while unpacking the runtime archive */
  phase?: 'downloading' | 'extracting'
}

/** Default performance settings; every generation falls back to these. */
export const defaultPerformance: PerformanceSettings = {
  enabled: false,
  // 'none' = do not emit --flash-attn at all (sd-cli's own default applies)
  flashAttention: 'none',
  flashAttentionCustom: '',
  backend: 'off',
  backendCustom: 'controlnet=cpu,vae=cpu',
  sageAttention: false,
  autoFit: 'none',
  maxVram: '',
  convDirect: 'off',
  vaeTiling: {
    tileSize: 'off',
    overlap: 0.0
  },
  offloadToCpu: 'off',
  paramBackend: 'off',
  paramBackendCustom: '',
  temporalTiling: false,
  extraTilingArgs: ''
}

export const useSettingsStore = defineStore('settings', {
  state: () => ({
    settings: {} as Settings,
    /** Active theme key; source of truth is documentElement data-theme. */
    theme: 'default' as ThemeKey,
    runtimeVersions: [] as RuntimeVersionInfo[],
    runtimeDownloading: null as RuntimeDownloadState | null,
    /** Configured audio.cpp runtime versions (newest first) + install state. */
    audioRuntimeVersions: [] as AudioRuntimeVersionInfo[],
    /** Live progress of an audio runtime download (audio:progress pushes). */
    audioRuntimeDownloading: null as RuntimeDownloadState | null,
    modelDownloads: {} as Record<string, ModelDownloadState>,
    modelLists: {} as Record<ModelType, ModelFile[]>,
    /** Persisted model-download registry (status only; live progress is in modelDownloads). */
    pendingDownloads: [] as DownloadEntry[],
    /** In-memory pause flag (not persisted; a relaunch resumes normal auto-retry). */
    downloadsPaused: false,
    /** Runtime row from the last `downloads:list` / `downloads:changed` payload. */
    downloadsRuntime: null as {
      version: string
      installed: boolean
      downloading: boolean
      phase?: 'downloading' | 'extracting'
      progress?: { downloadedBytes: number; totalBytes: number }
    } | null,
    /** Audio runtime row from the last `downloads:list` / `downloads:changed` payload. */
    downloadsAudioRuntime: null as {
      version: string
      installed: boolean
      downloading: boolean
      phase?: 'downloading' | 'extracting'
    } | null,
    /** llama.cpp runtime + default-model status (Settings → Language Models). */
    llmStatus: null as LlmStatusInfo | null,
    /** Live progress of a manual LLM runtime install (llm:progress pushes). */
    llmRuntimeProgress: null as { downloadedBytes: number; totalBytes: number; phase?: 'downloading' | 'extracting' } | null,
    /** Accessibility: font size scale. */
    fontSize: 'medium' as 'small' | 'medium' | 'large' | 'extra-large',
    /** Accessibility: icon size scale. */
    iconSize: 'medium' as 'small' | 'medium' | 'large' | 'extra-large'
  }),
  getters: {
    selectedVersion(): string | null {
      return this.settings.runtimeVersion ?? this.runtimeVersions[0]?.version ?? null
    },
    selectedAudioVersion(): string | null {
      return this.settings.audioRuntimeVersion ?? this.audioRuntimeVersions[0]?.version ?? null
    },
    performance(): PerformanceSettings {
      // Merge saved overrides onto the defaults so the UI always has a value.
      return {
        ...defaultPerformance,
        ...(this.settings.performance ?? {})
      }
    },
    /**
     * The app-wide "busy downloading" signal: true while ANY download is
     * actively transferring (models, runtime, or LLM runtime). Paused queues
     * do NOT animate the indicator. All inputs are already maintained by the
     * existing downloads:changed / models:progress / llm:progress wiring —
     * zero new IPC.
     */
    busyDownloading(): boolean {
      if (this.downloadsPaused) return false
      return (
        this.pendingDownloads.some((e) => e.status === 'downloading') ||
        Object.keys(this.modelDownloads).length > 0 ||
        this.runtimeDownloading !== null ||
        this.audioRuntimeDownloading !== null ||
        this.llmRuntimeProgress !== null
      )
    },
    /** Number of active downloads (models + runtime) for the footer tooltip. */
    activeDownloadCount(): number {
      if (this.downloadsPaused) return 0
      let n = this.pendingDownloads.filter((e) => e.status === 'downloading').length
      n += Object.keys(this.modelDownloads).length
      if (this.runtimeDownloading !== null) n += 1
      if (this.audioRuntimeDownloading !== null) n += 1
      if (this.llmRuntimeProgress !== null) n += 1
      return n
    }
  },
  actions: {
    async load() {
      this.settings = await window.api.settingsGet()
      this.fontSize = (this.settings.fontSize ?? 'medium') as 'small' | 'medium' | 'large' | 'extra-large'
      this.iconSize = (this.settings.iconSize ?? 'medium') as 'small' | 'medium' | 'large' | 'extra-large'
      await this.loadRuntimeVersions()
      await this.loadAudioRuntimeVersions()
      try {
        const list = await window.api.downloadsList()
        this.applyDownloadsList(list)
      } catch {
        /* registry unavailable */
      }
    },
    /**
     * Refresh pendingDownloads + downloadsPaused from the manager's list, and
     * prune stale modelDownloads keys: a key is removed when its URL is absent
     * from the refreshed list (completed/removed) or its entry status is
     * 'failed'. Keys for entries still reported 'pending'/'downloading' are
     * kept.
     */
    applyDownloadsList(list: DownloadsListResult): void {
      this.pendingDownloads = list.models
      this.downloadsPaused = list.paused
      this.downloadsRuntime = {
        version: list.runtime.version,
        installed: list.runtime.installed,
        downloading: list.runtime.downloading,
        phase: list.runtime.phase
      }
      // Clear the live runtime progress bar once the in-flight entry is gone
      // (finish() drops it and broadcasts downloads:changed); otherwise the
      // "extracting" 100% state stays pinned forever.
      if (!list.runtime.downloading) {
        this.runtimeDownloading = null
      }
      // Audio runtime row (may be undefined before the config has any version).
      this.downloadsAudioRuntime = list.audioRuntime
        ? {
            version: list.audioRuntime.version,
            installed: list.audioRuntime.installed,
            downloading: list.audioRuntime.downloading,
            phase: list.audioRuntime.phase
          }
        : null
      if (!list.audioRuntime?.downloading) {
        this.audioRuntimeDownloading = null
      }
      const known = new Set(list.models.map((e) => e.url))
      for (const key of Object.keys(this.modelDownloads)) {
        // Strip only the leading `type:` prefix. The URL itself contains
        // colons (`https://…`), so the old `split(':', 2)` truncated every
        // key to `'https'`, which never matched the list — every
        // downloads:changed broadcast then wiped ALL live progress keys and
        // still-downloading rows snapped back to an indeterminate "0 B" bar.
        const url = key.slice(key.indexOf(':') + 1)
        const entry = list.models.find((e) => e.url === url)
        if (!known.has(url) || entry?.status === 'failed') {
          delete this.modelDownloads[key]
        }
      }
    },
    async cancelDownload(arg: string): Promise<void> {
      await window.api.downloadsCancel(arg)
    },
    async setPaused(paused: boolean): Promise<void> {
      await window.api.downloadsSetPaused(paused)
    },
    async save(patch: Partial<Settings>) {
      this.settings = await window.api.settingsSave(patch)
    },
    /**
     * Persist + apply a theme. Validates against the registry (throws on an
     * unknown key), then persists the choice so it survives relaunch. Applies
     * immediately so the switch is synchronous from the caller's perspective.
     */
    async setTheme(key: ThemeKey): Promise<void> {
      assertThemeKey(key)
      this.theme = key
      applyTheme(key)
      await this.save({ theme: key })
    },
    /** Restore the persisted theme on launch. Call after `load()`. */
    applyPersistedTheme(): void {
      const key = this.settings.theme ?? 'default'
      this.theme = key
      applyTheme(key)
    },
    /** Apply font/icon size overrides to the document. Call after `applyPersistedTheme()`. */
    applyAccessibility(): void {
      const html = document.documentElement
      html.dataset.fontSize = this.fontSize
      html.dataset.iconSize = this.iconSize
    },
    /** Watch for accessibility changes and apply them live. Call once after `load()`. */
    initAccessibilityWatch(): void {
      watch(
        () => [this.fontSize, this.iconSize] as const,
        () => this.applyAccessibility(),
        { flush: 'post' }
      )
    },
    async loadRuntimeVersions() {
      this.runtimeVersions = await window.api.runtimeVersions()
    },
    async loadAudioRuntimeVersions() {
      this.audioRuntimeVersions = await window.api.audioVersions()
    },
    /**
     * Shared post-change refresh for the Audio Runtime Check and Reset:
     * re-pull the audio version list and the app configs, and clear a
     * stale audioRuntimeVersion that no longer exists (the `??` fallbacks in
     * the selectedAudioVersion getter and the main-process selection then
     * resolve to the newest version, matching fresh-install behavior).
     */
    async refreshAudioRuntimeConfig(): Promise<void> {
      await this.loadAudioRuntimeVersions()
      await useAppStore().loadConfigs()
      const versions = new Set(this.audioRuntimeVersions.map((v) => v.version))
      if (
        this.settings.audioRuntimeVersion !== undefined &&
        !versions.has(this.settings.audioRuntimeVersion)
      ) {
        // `save({ audioRuntimeVersion: undefined })` drops the key from the
        // persisted JSON (JSON.stringify omits undefined), so the ?? fallbacks
        // resolve to the newest version. Do NOT pin a specific version.
        await this.save({ audioRuntimeVersion: undefined })
      }
      try {
        this.applyDownloadsList(await window.api.downloadsList())
      } catch {
        /* registry unavailable */
      }
    },
    /**
     * Fetch the remote audio runtime config and apply it (the refresh runs
     * after main has committed the override; on failure log and continue so
     * the UI still toasts the real check result).
     */
    async checkAudioRuntimeUpdates(): Promise<AudioRuntimeCheckResult> {
      const result = await window.api.audioCheckUpdates()
      try {
        await this.refreshAudioRuntimeConfig()
      } catch (e) {
        console.warn('[settings] audio runtime config refresh failed:', (e as Error).message)
      }
      return result
    },
    /** Delete the override so the bundled audio runtime config becomes active. */
    async resetAudioRuntimeConfig(): Promise<void> {
      await window.api.audioResetConfig()
      try {
        await this.refreshAudioRuntimeConfig()
      } catch (e) {
        // The reset itself succeeded; a stale list self-heals when Settings
        // is reopened.
        console.warn('[settings] audio runtime config refresh failed:', (e as Error).message)
      }
    },
    /**
     * Download one audio runtime version for the given platform key. Mirrors
     * downloadRuntime(): the `false` abort sentinel becomes a
     * DOWNLOAD_ABORTED_MESSAGE throw so awaiters keep filtering it.
     */
    async downloadAudioRuntime(version: string, key: string) {
      this.audioRuntimeDownloading = { version, downloadedBytes: 0, totalBytes: 0 }
      try {
        const ok = await window.api.audioDownload(version, key)
        if (!ok) throw new Error(DOWNLOAD_ABORTED_MESSAGE)
      } finally {
        this.audioRuntimeDownloading = null
        await this.loadAudioRuntimeVersions()
      }
    },
    /**
     * Shared post-change refresh for Check and Reset: re-pull the versions
     * list and the app configs, clear a runtimeVersion that no longer exists
     * (the `??` fallbacks in the selectedVersion getter and the gen:start
     * handler then resolve to the newest version, matching fresh-install
     * behavior), and refresh the Downloads-section runtime row (driven by
     * `downloads:list`, which computes
     * `version = settings.runtimeVersion ?? listRuntimeVersion() ?? ''`).
     */
    async refreshRuntimeConfig(): Promise<void> {
      await this.loadRuntimeVersions()
      await useAppStore().loadConfigs()
      const versions = new Set(this.runtimeVersions.map((v) => v.version))
      if (
        this.settings.runtimeVersion !== undefined &&
        !versions.has(this.settings.runtimeVersion)
      ) {
        // `save({ runtimeVersion: undefined })` drops the key from the
        // persisted JSON (JSON.stringify omits undefined), so the ?? fallbacks
        // resolve to the newest version. Do NOT pin a specific version.
        await this.save({ runtimeVersion: undefined })
      }
      try {
        this.applyDownloadsList(await window.api.downloadsList())
      } catch {
        /* registry unavailable */
      }
    },
    /**
     * Fetch the remote runtime config and apply it. The refresh runs *after*
     * main has already committed the override; if it throws, we log and
     * continue so the UI still toasts the real check result — never
     * "Check failed" for a successful update. A stale list self-heals the
     * next time Settings is opened.
     */
    async checkRuntimeUpdates(): Promise<RuntimeCheckResult> {
      const result = await window.api.runtimeCheckUpdates()
      try {
        await this.refreshRuntimeConfig()
      } catch (e) {
        console.warn('[settings] runtime config refresh failed:', (e as Error).message)
      }
      return result
    },
    /** Delete the override so the bundled runtime config becomes active. */
    async resetRuntimeConfig(): Promise<void> {
      await window.api.runtimeResetConfig()
      try {
        await this.refreshRuntimeConfig()
      } catch (e) {
        // The reset itself succeeded; a stale list self-heals when Settings
        // is reopened.
        console.warn('[settings] runtime config refresh failed:', (e as Error).message)
      }
    },
    /**
     * Shared post-change refresh for hub Check and Reset: re-pull the app
     * configs so `configs.hub` (providers + repo maps) feeds ChatPanel,
     * ModelPickerDialog and the Settings search helpers.
     */
    async refreshHubConfig(): Promise<void> {
      await useAppStore().loadConfigs()
    },
    /**
     * Fetch the remote hub config and apply it. The refresh runs *after*
     * main has already committed the override; if it throws, we log and
     * continue so the UI still toasts the real check result — never
     * "Check failed" for a successful update. The catalog rescan is
     * deliberately NOT here — it is a UI-level concern (SettingsDialog
     * fires it after the toast).
     */
    async checkHubUpdates(): Promise<HubCheckResult> {
      const result = await window.api.hubCheckUpdates()
      try {
        await this.refreshHubConfig()
      } catch (e) {
        console.warn('[settings] hub config refresh failed:', (e as Error).message)
      }
      return result
    },
    /** Delete the override so the bundled hub config becomes active. */
    async resetHubConfig(): Promise<void> {
      await window.api.hubResetConfig()
      try {
        await this.refreshHubConfig()
      } catch (e) {
        // The reset itself succeeded; a stale list self-heals when Settings
        // is reopened.
        console.warn('[settings] hub config refresh failed:', (e as Error).message)
      }
    },
    async downloadRuntime(version: string, key: string) {
      this.runtimeDownloading = { version, downloadedBytes: 0, totalBytes: 0 }
      try {
        // `false` is the Pause/Cancel sentinel from the runtime:download
        // handler (the invoke resolves it instead of rejecting, because
        // Electron logs every handler rejection as "Error occurred in
        // handler"). Rethrow the abort error so the dialog's
        // isAbortedDownload filter keeps working.
        const ok = await window.api.runtimeDownload(version, key as never)
        if (!ok) throw new Error(DOWNLOAD_ABORTED_MESSAGE)
      } finally {
        this.runtimeDownloading = null
        await this.loadRuntimeVersions()
      }
    },
    async listModels(type: ModelType) {
      this.modelLists[type] = await window.api.modelsList(type)
    },
    /** Pull the LLM runtime + default-model status (Settings → Language Models). */
    async loadLlmStatus() {
      this.llmStatus = await window.api.llmStatus()
    },
    /**
     * Manual (re)install of the llama.cpp runtime. Streams llm:progress into
     * `llmRuntimeProgress` for the row's progress bar; refreshes the status
     * afterwards. Errors propagate to the caller (the section toasts them).
     * The llm:progress listener is registered ONCE (ipcRenderer.on has no
     * removal in the preload bridge — repeated installs must not stack
     * duplicate listeners).
     */
    llmProgressHooked: false,
    async installLlmRuntime() {
      if (!this.llmProgressHooked) {
        this.llmProgressHooked = true
        window.api.onLlmProgress((p) => {
          this.llmRuntimeProgress = { downloadedBytes: p.downloadedBytes, totalBytes: p.totalBytes, phase: p.phase }
        })
      }
      try {
        await window.api.llmInstallRuntime()
      } finally {
        this.llmRuntimeProgress = null
        await this.loadLlmStatus()
      }
    },
    /** `family` — the requester's own model family (the catalog entry's
     *  diffusionType): threads through to the download destination so a URL
     *  shared across families always lands in (and short-circuits against)
     *  the requester's own family slot. */
    async downloadModel(type: ModelType, url: string, provider?: string, force = false, family?: string) {
      const key = `${type}:${url}`
      this.modelDownloads[key] = { type, url, downloadedBytes: 0, totalBytes: 0 }
      try {
        const dest = await window.api.modelsDownload(type, url, provider, force, family)
        // '' is the Pause/Cancel sentinel from the models:download handler
        // (the invoke resolves it instead of rejecting, because Electron logs
        // every handler rejection as "Error occurred in handler"). Rethrow the
        // abort error so awaiters keep filtering it via DOWNLOAD_ABORTED_MESSAGE.
        if (dest === '') throw new Error(DOWNLOAD_ABORTED_MESSAGE)
        return dest
      } catch (err) {
        // HTTP 401 — the model likely requires auth or is gated behind ToS.
        // Show an additional hint toast with the relevant domain so the user
        // knows where to create an account / generate a token / accept ToS.
        const msg = (err as Error).message ?? ''
        if (/HTTP 401/.test(msg)) {
          let domain = ''
          try {
            domain = new URL(url).hostname.replace(/^www\./, '')
          } catch { /* ignore malformed URLs */ }
          toast(
            `Model may require Auth or Gated behind ToS. Please create an account ${domain} and generate a token or accept the ToS.`,
            'error',
            10000
          )
        }
        throw err
      } finally {
        delete this.modelDownloads[key]
        await this.listModels(type)
      }
    },
    /**
     * Delete ONE installed file. `provider` / `diffusionType` scope the
     * delete to the row's exact directory (model-collision-hardening plan
     * §3.3); `url` — catalog-entry delete sites only — enables the gated
     * chain-resolution fallback that reaches a shared-URL file stored under
     * another family's dir. List rows pass their ModelFile context; catalog
     * entries additionally thread e.url.
     */
    async removeModel(type: ModelType, name: string, provider?: string, diffusionType?: string, url?: string) {
      await window.api.modelsRemove(type, name, provider, diffusionType, url)
      await this.listModels(type)
    },
    /**
     * Flat scalar overrides (settings.json per-type) merged into the
     * descriptor defaults — the same semantics as main's
     * `effectiveSampling()` (shared `applySamplingOverrides` helper), so the
     * two merge sites can never diverge.
     */
    samplingFor(diffusionType: string, defaults: SamplingDefaults): SamplingDefaults {
      return applySamplingOverrides(defaults, this.settings.sampling?.[diffusionType])
    }
  }
})
