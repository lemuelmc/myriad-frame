<!--
Myriad Frame — Electron + Vue 3 desktop front-end for sd-cli (stable-diffusion.cpp).
Author: Lemuel Raganas
License: Apache License 2.0 — permissive; allows use, modification, and distribution
(commercial or private) provided the license notice and copyright are preserved.
-->
<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue'
import type {
  CatalogEntry,
  DownloadEntry,
  HubDiffusionModel,
  LlmSettings,
  LlmSystemPromptEntry,
  ModelFile,
  ModelType,
  PerformanceSettings,
  RuntimeKey,
  SamplingDefaults,
  SamplingOverrideValues,
  TokenEntry
} from '@shared/types'
import {
  DOWNLOAD_ABORTED_MESSAGE,
  SAMPLER_METHODS,
  SCHEDULERS,
  matchDefaultSystemPrompt,
  matchLlmSystemPrompt,
  normalizeLlmFamily
} from '@shared/types'
import { useAppStore } from '../stores/app'
import { defaultPerformance, useSettingsStore, type ModelDownloadState } from '../stores/settings'
import { baseName, matchesSearch, normalizeForSearch, providerLabel } from '../search'
import { gateBadgeFor, familyTags, requiredCompanionsFor, requiredEncoderBundle, resolveEncoderBundle } from '../deps'
import { toast } from '../toast'
import { confirm } from '../confirm'
import { listThemes } from '../theme'
import DownloadProgress from './DownloadProgress.vue'
import TokenEntryDialog from './TokenEntryDialog.vue'
import LoraBrowser from './LoraBrowser.vue'
import logoWide from '../../../assets/logo-wide-small.png'
import releaseNotesMd from '../../../../configurations/release-notes.md?raw'
import { marked } from 'marked'

const emit = defineEmits<{ close: [] }>()
const appStore = useAppStore()
const settingsStore = useSettingsStore() 

type Section = 'appearance' | 'about' | 'release-notes' | 'models' | 'vae' | 'encoder' | 'vision' | 'tokenizer' | 'audio_encoder' | 'audio_vae' | 'latent_upscaler' | 'lora' | 'adetailer' | 'llm_models' | 'llm_inference' | 'sampling' | 'runtime' | 'audio_runtime' | 'performance' | 'downloads' | 'tokens' | 'logs' | 'upscaler' | 'accessibility' | 'application'
const section = ref<Section>('appearance')  // default to appearance instead of 'about'

const sections: { id: Section; label: string }[] = [
  { id: 'about', label: 'About' },
  { id: 'release-notes', label: 'Release Notes' },
  { id: 'models', label: 'Models' },
  { id: 'vae', label: 'VAE' },
  { id: 'encoder', label: 'Text Encoder' },
  { id: 'vision', label: 'Vision' },
  { id: 'tokenizer', label: 'Tokenizer' },
  { id: 'audio_encoder', label: 'Audio Encoder' },
  { id: 'audio_vae', label: 'Audio VAE' },
  { id: 'latent_upscaler', label: 'Latent Upscaler' },
  { id: 'lora', label: 'LoRA' },
  { id: 'adetailer', label: 'ADetailer' },
  { id: 'llm_models', label: 'Language Models' },
  { id: 'llm_inference', label: 'Language Inference' },
  { id: 'sampling', label: 'Sampling' },
  { id: 'performance', label: 'Performance' },
  { id: 'runtime', label: 'Runtime' },
  { id: 'audio_runtime', label: 'Audio Runtime' },
  { id: 'downloads', label: 'Downloads' },
  { id: 'upscaler', label: 'Upscaler' },
  { id: 'tokens', label: 'Tokens' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'accessibility', label: 'Accessibility' },
  { id: 'application', label: 'Application' },
  { id: 'logs', label: 'Logs' }
]

// ---------- sidebar search ----------
const sidebarSearchInput = ref<HTMLInputElement | null>(null)
const sidebarQuery = ref('')
const sidebarNeedle = computed(() => normalizeForSearch(sidebarQuery.value).trim())
const visibleSections = computed(() => {
  const needle = sidebarNeedle.value
  if (!needle) return sections
  return sections.filter((s) => {
    const labelWords = normalizeForSearch(s.label).split(' ').filter(Boolean)
    const needles = needle.split(/\s+/).filter(Boolean)
    return needles.every((n) => labelWords.some((w) => w.startsWith(n)))
  })
})
function onSidebarSearchKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    sidebarQuery.value = ''
    ;(e.currentTarget as HTMLInputElement).blur()
  }
}
function clearSidebarSearch(): void {
  sidebarQuery.value = ''
  sidebarSearchInput.value?.focus()
}
watch(section, (id) => {
  const visible = visibleSections.value
  if (visible.some((s) => s.id === id)) return
  nextTick(() => {
    const btn = document.querySelector(
      `.dialog-nav button[data-section-id="${id}"]`
    ) as HTMLElement | null
    btn?.scrollIntoView({ block: 'nearest' })
  })
})

/** Persist + apply the chosen theme. `settingsStore.theme` already reflects the
 * selection via v-model; this validates, applies, and persists the choice. */
function onThemeChange(): void {
  void settingsStore.setTheme(settingsStore.theme)
}

// ---------- Accessibility ----------
const FONT_SIZE_OPTIONS = ['small', 'medium', 'large', 'extra-large'] as const

/** Map fontSize enum to slider index (0-3). */
const fontSliderValue = computed(() =>
  FONT_SIZE_OPTIONS.indexOf(settingsStore.fontSize as 'small' | 'medium' | 'large' | 'extra-large')
)

/** Persist + apply accessibility settings on change. */
function onAccessibilityChange(): void {
  void settingsStore.save({ fontSize: settingsStore.fontSize, iconSize: settingsStore.iconSize })
}

// ---------- application ----------
const debugEnabled = ref<boolean>(settingsStore.settings.debug ?? false)
/** Persist the debug toggle. Main reads the same settings.json key to gate the
 * full command-line logging for sd-cli, upscaling, ffmpeg and llama-cli. */
function saveDebug(): void {
  void settingsStore.save({ debug: debugEnabled.value })
}

/** Slider handler: map numeric value back to string enum and save. */
function onFontSliderChange(): void {
  const idx = Number((document.querySelector('input[type="range"]') as HTMLInputElement)?.value ?? 1)
  const size = FONT_SIZE_OPTIONS[Math.min(3, Math.max(0, idx))] as 'small' | 'medium' | 'large' | 'extra-large'
  settingsStore.fontSize = size
  void settingsStore.save({ fontSize: size, iconSize: settingsStore.iconSize })
}

// ---------- release notes ----------
// configurations/release-notes.md is inlined at build time via Vite's ?raw
// suffix; marked renders it to HTML. The content is trusted (bundled with the
// app, never user input), so no sanitizer is layered on top. Links are forced
// to target="_blank" so the main process setWindowOpenHandler routes them to
// the system browser instead of navigating the Electron window away from the
// app.
const releaseNotesHtml = computed(() => {
  const md = releaseNotesMd.replace(/^#[^\n]*\n+/, '')
  return marked.parse(md, { async: false }).replace(/<a\s/g, '<a target="_blank" rel="noopener" ')
})

const diffusionTypes = computed(() =>
  [...new Set((appStore.catalog?.entries ?? []).map((e) => e.diffusionType))]
) 

// ---------- models (diffusion only) ----------
const modelFiles = computed(() => settingsStore.modelLists.diffusion ?? [])
const diffusionEntries = computed(() =>
  (appStore.catalog?.entries ?? []).filter((e) => {
    if (e.type !== 'diffusion') return false
    const lname = e.name.toLowerCase()
    // Exclude standalone VAE weights and LoRA adapters — neither is a selectable
    // diffusion checkpoint, even when scanned under a diffusion repo tree.
    if (lname.includes('vae') || lname.includes('lora') || lname.includes('text_encoders')) return false
    return !e.name.startsWith('text_encoders/') && !e.name.startsWith('vae/')
  })
)
// Providers come from the hub config; threaded explicitly into the shared
// search helpers (see ../search.ts).
const hubProviders = computed(() => appStore.configs?.hub.providers ?? [])
const providerGroups = computed(() => {
  const map = new Map<string, CatalogEntry[]>()
  for (const e of diffusionEntries.value) {
    const p = providerLabel(e.provider, hubProviders.value)
    const arr = map.get(p) ?? []
    arr.push(e)
    map.set(p, arr)
  }
  return [...map.entries()]
})
const installedNames = computed(() => new Set(modelFiles.value.map((f) => f.name)))

/**
 * Stable v-for key for an installed row (model-collision-hardening plan §6):
 * duplicate basenames previously collided as Vue keys — the composite
 * family/provider/name is unique per listed path.
 */
function rowKey(f: ModelFile): string {
  return `${f.diffusionType ?? ''}/${f.provider ?? ''}/${f.name}`
}

/** The `family · provider` subtitle for an installed row — empty for legacy
 *  flat rows (no context to show). */
function rowContext(f: ModelFile): string {
  return [f.diffusionType, f.provider].filter(Boolean).join(' · ')
}

/**
 * Models-section search filter. The needle is normalized (space, '-' and '_'
 * become equivalent) and trimmed so leading/trailing separators are dropped;
 * an empty needle (blank query, or separators only) means no filtering — the
 * filtered computeds return the full lists rather than matching a whitespace
 * needle. `installedNames` and `depDownloads` intentionally keep deriving from
 * the unfiltered `modelFiles`.
 */
const modelQuery = ref('')
const modelNeedle = computed(() => normalizeForSearch(modelQuery.value).trim())
const filteredModelFiles = computed(() => {
  const needle = modelNeedle.value
  if (!needle) return modelFiles.value
  return modelFiles.value.filter((f) => normalizeForSearch(f.name).includes(needle))
})
const filteredProviderGroups = computed(() => {
  const needle = modelNeedle.value
  if (!needle) return providerGroups.value
  const out: [string, CatalogEntry[]][] = []
  for (const [provider, entries] of providerGroups.value) {
    const hit = entries.filter((e) =>
      matchesSearch(e, needle, hubProviders.value, familyTags(e.diffusionType))
    )
    if (hit.length) out.push([provider, hit])
  }
  return out
})
async function refreshHub(): Promise<void> {
  try {
    await appStore.refreshCatalog()
  } catch (err) {
    toast(`Hub refresh failed: ${(err as Error).message}`, 'error')
  }
}

// ---------- hub config update check (Models section) ----------
const hubChecking = ref(false)
const hubResetting = ref(false)
async function checkHubUpdates(): Promise<void> {
  hubChecking.value = true
  try {
    const result = await settingsStore.checkHubUpdates()
    if (result.updated) {
      if (result.addedModels.length) {
        let msg = `Hub config updated (new: ${result.addedModels.join(', ')})`
        if (result.removedModels.length) {
          msg += ` (removed: ${result.removedModels.join(', ')})`
        }
        toast(msg, 'ok')
      } else {
        // Content-only change (e.g. upstream fixed a download URL or bumped updatedOn).
        toast('Hub config updated', 'ok')
      }
      // The catalog cache was built from the previous config — rescan so the
      // "Available from hub" list reflects the new config without a second
      // click. Fire-and-forget: refreshHub() toasts its own scan failures,
      // and the real check outcome was already toasted above.
      void refreshHub()
    } else {
      toast('Hub config is up to date', 'ok')
    }
  } catch (err) {
    toast(`Check failed: ${(err as Error).message}`, 'error')
  } finally {
    hubChecking.value = false
  }
}
async function resetHubConfig(): Promise<void> {
  hubResetting.value = true
  try {
    await settingsStore.resetHubConfig()
    toast('Hub config reset to bundled', 'ok')
    // The catalog may have been built from the override — rescan so the
    // "Available from hub" list matches the bundled config again.
    void refreshHub()
  } catch (err) {
    toast(`Reset failed: ${(err as Error).message}`, 'error')
  } finally {
    hubResetting.value = false
  }
}
/**
 * True when the error is the manager's deliberate-cancel abort (Cancel/Pause
 * from the Downloads section) — its outcome was already toasted by the
 * canceling action, so it must not surface as a "download failed" error here.
 */
function isAbortedDownload(err: unknown): boolean {
  return (err as Error).message === DOWNLOAD_ABORTED_MESSAGE
}
/** Every catalog member of the entry's MoE group (same family + groupId), or
 *  the entry alone for plain single-file models. A MoE pair is not optional —
 *  downloading only the low-noise expert would make gen:start fail on the
 *  missing high-noise companion. */
function groupMembers(e: CatalogEntry): CatalogEntry[] {
  if (!e.groupId) return [e]
  return (appStore.catalog?.entries ?? []).filter(
    (x) => x.type === 'diffusion' && x.groupId === e.groupId && x.diffusionType === e.diffusionType
  )
}
async function downloadEntry(e: CatalogEntry): Promise<void> {
  try {
    const group = groupMembers(e)
    for (const m of group) await settingsStore.downloadModel('diffusion', m.url, m.provider, false, m.diffusionType)
    toast(
      group.length > 1 ? `Downloaded ${e.name} (+${group.length - 1} MoE companion)` : `Downloaded ${e.name}`,
      'ok'
    )
  } catch (err) {
    if (!isAbortedDownload(err)) toast(`Download failed: ${(err as Error).message}`, 'error')
  }
}
/**
 * Force a redownload of a model that is already installed. `force` makes the
 * download flow re-download even when the file already exists with a matching
 * size, replacing the on-disk file. MoE groups redownload as a pair.
 */
async function redownloadEntry(e: CatalogEntry): Promise<void> {
  try {
    const group = groupMembers(e)
    for (const m of group) await settingsStore.downloadModel('diffusion', m.url, m.provider, true, m.diffusionType)
    toast(
      group.length > 1 ? `Redownloaded ${e.name} (+${group.length - 1} MoE companion)` : `Redownloaded ${e.name}`,
      'ok'
    )
  } catch (err) {
    if (!isAbortedDownload(err)) toast(`Download failed: ${(err as Error).message}`, 'error')
  }
}
/**
 * Delete an installed row by its exact location: the ModelFile row carries
 * the provider/diffusionType context `models.list()` classified it with, so
 * main deletes ONE path (model-collision-hardening plan §3.3) instead of
 * every provider subdir matching the basename. List rows carry no url — no
 * chain fallback.
 */
async function removeModel(f: ModelFile): Promise<void> {
  const ok = await confirm(`Delete ${f.name}?`, { confirmLabel: 'Delete', cancelLabel: 'Cancel' })
  if (!ok) return
  await settingsStore.removeModel('diffusion', f.name, f.provider, f.diffusionType)
}
function dlState(e: CatalogEntry) {
  return settingsStore.modelDownloads[`diffusion:${e.url}`]
}
function catalogEntryFor(type: ModelType, name: string): CatalogEntry | undefined {
  // Basename compare: a slashed catalog name matches its on-disk basename
  // after the manager's basename-normalized storage (plan §3.1).
  return (appStore.catalog?.entries ?? []).find(
    (e) => e.type === type && baseName(e.name) === baseName(name)
  )
}
function installedDlState(type: ModelType, name: string) {
  const e = catalogEntryFor(type, name)
  return e ? settingsStore.modelDownloads[`${type}:${e.url}`] : undefined
}
/**
 * Catalog description for an installed model file, resolved by file name —
 * the same lookup `installedDlState` uses. Undefined for files that are not
 * in the catalog (e.g. manually placed) — nothing renders then.
 */
function installedDesc(name: string): string | undefined {
  return catalogEntryFor('diffusion', name)?.description
}
function diffusionTypeForName(name: string): string | undefined {
  return diffusionEntries.value.find((e) => baseName(e.name) === baseName(name))?.diffusionType
}
/**
 * Access badge for a hub entry's diffusion family, from the FRESH hub config
 * (`model_families[].access` via accessForFamily()): 'Auth' when downloads
 * need an API token, 'Gated' when a token AND accepting the terms/license on
 * the model page are required, null when freely downloadable. Rendered in
 * the same accent style as the CivitAI source badge — which is suppressed
 * while an access badge shows, since the access badge already covers the
 * token requirement.
 */
function accessBadge(e: CatalogEntry): 'Auth' | 'Gated' | null {
  return gateBadgeFor(e)
}
/** Hover text for the access badge — what it requires + where to configure the token. */
function accessTitle(e: CatalogEntry): string {
  const badge = gateBadgeFor(e)
  return badge === 'Gated'
    ? 'Gated model — requires a token AND accepting the terms/license on the model page. Configure a token (Settings → Tokens)'
    : 'Requires authentication — configure a token (Settings → Tokens)'
}
function defaultDepEntry(type: ModelType, dt: string): CatalogEntry | undefined {
  const entries = (appStore.catalog?.entries ?? []).filter(
    (e) => e.type === type && e.diffusionType === dt
  )
  if (!entries.length) return undefined
  return entries.find((e) => e.isDefault) ?? entries[0]
}
function dependencyEntries(dt: string): CatalogEntry[] {
  // `requires` blocks route the companion dependencies to a DIFFERENT
  // diffusion family (wan2_2_t2v uses the wan2_1 VAE + encoder; S2V adds the
  // wan2_2 audio encoder). The companion arrays are NEVER empty — an
  // undeclared kind falls back to the diffusion type itself under the kind's
  // default CLI flag.
  const vaeFamily = requiredCompanionsFor(dt, 'vae')[0].from
  const encFamily = requiredCompanionsFor(dt, 'encoder')[0].from
  const audFamily = requiredCompanionsFor(dt, 'audio_encoder')[0].from
  const visFamily = requiredCompanionsFor(dt, 'vision')[0].from
  const tokFamily = requiredCompanionsFor(dt, 'tokenizer')[0].from
  const avFamily = requiredCompanionsFor(dt, 'audio_vae')[0].from
  const luFamily = requiredCompanionsFor(dt, 'latent_upscaler')[0].from
  const embFamily = requiredCompanionsFor(dt, 'embedding')[0].from
  const v = defaultDepEntry('vae', vaeFamily)
  // Encoder slot: a bundle diffusion type (`defaults[]`, SD3.5-style)
  // downloads the whole bundle. Prefer the config-resolved bundle — a
  // catalog-only lookup leaves bundle types with zero dependency entries
  // whenever the cached catalog is stale — then every `isDefault` encoder
  // entry from the catalog, then the plain single-entry fallback.
  // Array-form `requires.encoder` (hub.json, e.g. hunyuan_video_1_5) resolves
  // each text encoder from its own `from` family with its own `use_as` — the
  // fresh-config source of truth — and takes precedence over the SD3.5
  // `defaults[]` bundle and the single-file chain.
  const requiredBundle = requiredEncoderBundle(dt)
  const bundle = requiredBundle.length ? requiredBundle : resolveEncoderBundle(encFamily)
  let enc: CatalogEntry[]
  if (bundle.length) {
    enc = bundle
  } else {
    const marked = (appStore.catalog?.entries ?? []).filter(
      (e) => e.type === 'encoder' && e.diffusionType === encFamily && e.isDefault
    )
    enc = marked.length
      ? marked
      : [defaultDepEntry('encoder', encFamily)].filter((x): x is CatalogEntry => Boolean(x))
  }
  const vis = defaultDepEntry('vision', visFamily)
  const tok = defaultDepEntry('tokenizer', tokFamily)
  const aud = defaultDepEntry('audio_encoder', audFamily)
  // LTX 2.5 companions — resolved from the companion family (the hub entry's
  // `requires.audio_vae` / `requires.latent_upscaler.from` when declared, else
  // the diffusion type itself), so the per-family dependency bundle surfaced
  // in the Models section includes the audio VAE and the latent upscaler too.
  const av = defaultDepEntry('audio_vae', avFamily)
  const lu = defaultDepEntry('latent_upscaler', luFamily)
  // ACE-Step 1.5 companions — the Qwen3 text-embedding file, resolved from the
  // companion family (the hub entry's `requires.embedding.from`) so the
  // per-family dependency bundle surfaced in the Models section includes it.
  const emb = defaultDepEntry('embedding', embFamily)
  return [v, ...enc, vis, tok, aud, av, lu, emb].filter((x): x is CatalogEntry => Boolean(x))
}
const depDownloads = computed(() => {
  const out: { key: string; label: string; state: ModelDownloadState }[] = []
  const seen = new Set<string>()
  for (const f of modelFiles.value) {
    // The row's own classification wins (exact); the name lookup stays as the
    // fallback for rows listed before the metadata existed.
    const dt = f.diffusionType ?? diffusionTypeForName(f.name)
    if (!dt) continue
    for (const e of dependencyEntries(dt)) {
      const key = `${e.type}:${e.url}`
      if (seen.has(key)) continue
      const s = settingsStore.modelDownloads[key]
      if (s) {
        seen.add(key)
        out.push({ key, label: e.name, state: s })
      }
    }
  }
  return out
})
/**
 * Download the dependency set for an installed row. The row's own
 * `diffusionType` (from models.list()) is authoritative; the name lookup
 * stays as the fallback.
 */
async function downloadDependencies(f: ModelFile): Promise<void> {
  const dt = f.diffusionType ?? diffusionTypeForName(f.name)
  if (!dt) {
    toast('Could not determine the diffusion type for this model', 'error')
    return
  }
  const deps = dependencyEntries(dt)
  if (!deps.length) {
    toast('No dependencies configured for this diffusion type', 'info')
    return
  }
  let missing = 0
  for (const e of deps) {
    const installed = settingsStore.modelLists[e.type]?.some(
      (row) => baseName(row.name) === baseName(e.name)
    )
    if (!installed) {
      missing++
      try {
        await settingsStore.downloadModel(e.type, e.url, e.provider, false, e.diffusionType)
        toast(`Downloaded ${e.name}`, 'ok')
      } catch (err) {
        if (!isAbortedDownload(err)) toast(`Download failed: ${(err as Error).message}`, 'error')
      }
    }
  }
  if (!missing) toast('All dependencies already installed', 'ok')
  else toast(`Downloaded ${missing} of ${deps.length} dependencies`, 'ok')
} 

// ---------- vae ----------
const vaeType = ref(diffusionTypes.value[0] ?? '')
const vaeEntries = computed(() =>
  (appStore.catalog?.entries ?? []).filter((e) => e.type === 'vae' && e.diffusionType === vaeType.value)
)
/**
 * VAE-section search filter, mirroring the Models section: normalized
 * (space, '-' and '_' equivalent) + trimmed needle; an empty needle (blank
 * query or separators only) means no filtering. `defaultVae` is keyed by
 * name and unaffected by filtering.
 */
const vaeQuery = ref('')
const vaeNeedle = computed(() => normalizeForSearch(vaeQuery.value).trim())
const filteredVaeEntries = computed(() => {
  const needle = vaeNeedle.value
  if (!needle) return vaeEntries.value
  return vaeEntries.value.filter((e) => matchesSearch(e, needle, hubProviders.value))
})
const defaultVae = computed(() => settingsStore.settings.defaultVae?.[vaeType.value] ?? '')
async function setDefaultVae(name: string): Promise<void> {
  const map = { ...(settingsStore.settings.defaultVae ?? {}) }
  if (name) map[vaeType.value] = name
  else delete map[vaeType.value]
  await settingsStore.save({ defaultVae: map })
}
const vaeFiles = computed(() => settingsStore.modelLists.vae ?? [])
const vaeInstalledNames = computed(() => new Set(vaeFiles.value.map((f) => f.name)))
async function downloadVae(e: CatalogEntry): Promise<void> {
  try {
    await settingsStore.downloadModel('vae', e.url, e.provider, false, e.diffusionType)
    toast(`Downloaded ${e.name}`, 'ok')
  } catch (err) {
    if (!isAbortedDownload(err)) toast(`Download failed: ${(err as Error).message}`, 'error')
  }
}
/** Force a re-download of a VAE that is already installed (replaces the on-disk file). */
async function redownloadVae(e: CatalogEntry): Promise<void> {
  try {
    await settingsStore.downloadModel('vae', e.url, e.provider, true, e.diffusionType)
    toast(`Redownloaded ${e.name}`, 'ok')
  } catch (err) {
    if (!isAbortedDownload(err)) toast(`Download failed: ${(err as Error).message}`, 'error')
  }
}
function vaeDlState(e: CatalogEntry) {
  return settingsStore.modelDownloads[`vae:${e.url}`]
}
async function removeVae(f: ModelFile): Promise<void> {
  const ok = await confirm(`Delete ${f.name}?`, { confirmLabel: 'Delete', cancelLabel: 'Cancel' })
  if (!ok) return
  await settingsStore.removeModel('vae', f.name, f.provider, f.diffusionType)
}

// ---------- encoder ----------
const encoderType = ref(diffusionTypes.value[0] ?? '')
const encoderFiles = computed(() => settingsStore.modelLists.encoder ?? [])
const encoderEntries = computed(() =>
  (appStore.catalog?.entries ?? []).filter((e) => e.type === 'encoder' && e.diffusionType === encoderType.value)
)
/**
 * Encoder-section search filter, mirroring the Models section: normalized
 * (space, '-' and '_' equivalent) + trimmed needle; an empty needle (blank
 * query or separators only) means no filtering. `encoderInstalledNames` (the
 * "installed" tag on hub rows) keeps deriving from the unfiltered
 * `encoderFiles` so installed tags don't vanish while a query is active;
 * `defaultEncoder` is keyed by name and unaffected.
 */
const encoderQuery = ref('')
const encoderNeedle = computed(() => normalizeForSearch(encoderQuery.value).trim())
const filteredEncoderFiles = computed(() => {
  const needle = encoderNeedle.value
  if (!needle) return encoderFiles.value
  return encoderFiles.value.filter((f) => normalizeForSearch(f.name).includes(needle))
})
const filteredEncoderEntries = computed(() => {
  const needle = encoderNeedle.value
  if (!needle) return encoderEntries.value
  return encoderEntries.value.filter((e) => matchesSearch(e, needle, hubProviders.value))
})
const encoderInstalledNames = computed(() => new Set(encoderFiles.value.map((f) => f.name)))
const defaultEncoder = computed(() => settingsStore.settings.defaultEncoder?.[encoderType.value] ?? '')
// SD3.5-style bundle type (`defaults[]` present): the bundle is fixed by the
// config, so the per-file "Set default" control is meaningless and hidden.
const encoderIsBundle = computed(() => resolveEncoderBundle(encoderType.value).length > 0)
async function setDefaultEncoder(name: string): Promise<void> {
  const map = { ...(settingsStore.settings.defaultEncoder ?? {}) }
  if (name) map[encoderType.value] = name
  else delete map[encoderType.value]
  await settingsStore.save({ defaultEncoder: map })
}
async function downloadEncoder(e: CatalogEntry): Promise<void> {
  try {
    await settingsStore.downloadModel('encoder', e.url, e.provider, false, e.diffusionType)
    toast(`Downloaded ${e.name}`, 'ok')
  } catch (err) {
    if (!isAbortedDownload(err)) toast(`Download failed: ${(err as Error).message}`, 'error')
  }
}
/** Context-scoped delete (one path — see removeModel). */
async function removeEncoder(f: ModelFile): Promise<void> {
  const ok = await confirm(`Delete ${f.name}?`, { confirmLabel: 'Delete', cancelLabel: 'Cancel' })
  if (!ok) return
  await settingsStore.removeModel('encoder', f.name, f.provider, f.diffusionType)
}
function encoderDlState(e: CatalogEntry) {
  return settingsStore.modelDownloads[`encoder:${e.url}`]
}
/** Force a re-download of a text encoder that is already installed (replaces the on-disk file). */
async function redownloadEncoder(e: CatalogEntry): Promise<void> {
  try {
    await settingsStore.downloadModel('encoder', e.url, e.provider, true, e.diffusionType)
    toast(`Redownloaded ${e.name}`, 'ok')
  } catch (err) {
    if (!isAbortedDownload(err)) toast(`Download failed: ${(err as Error).message}`, 'error')
  }
}

// ---------- vision (mmproj) ----------
const visionType = ref(diffusionTypes.value[0] ?? '')
const visionFiles = computed(() => settingsStore.modelLists.vision ?? [])
const visionEntries = computed(() =>
  (appStore.catalog?.entries ?? []).filter((e) => e.type === 'vision' && e.diffusionType === visionType.value)
)
/**
 * Vision-section search filter, mirroring the Models section: normalized
 * (space, '-' and '_' equivalent) + trimmed needle; an empty needle (blank
 * query or separators only) means no filtering. `visionInstalledNames` (the
 * "installed" tag on hub rows) keeps deriving from the unfiltered
 * `visionFiles` so installed tags don't vanish while a query is active;
 * `defaultVision` is keyed by name and unaffected.
 */
const visionQuery = ref('')
const visionNeedle = computed(() => normalizeForSearch(visionQuery.value).trim())
const filteredVisionFiles = computed(() => {
  const needle = visionNeedle.value
  if (!needle) return visionFiles.value
  return visionFiles.value.filter((f) => normalizeForSearch(f.name).includes(needle))
})
const filteredVisionEntries = computed(() => {
  const needle = visionNeedle.value
  if (!needle) return visionEntries.value
  return visionEntries.value.filter((e) => matchesSearch(e, needle, hubProviders.value))
})
const visionInstalledNames = computed(() => new Set(visionFiles.value.map((f) => f.name)))
const defaultVision = computed(() => settingsStore.settings.defaultVision?.[visionType.value] ?? '')
async function setDefaultVision(name: string): Promise<void> {
  const map = { ...(settingsStore.settings.defaultVision ?? {}) }
  if (name) map[visionType.value] = name
  else delete map[visionType.value]
  await settingsStore.save({ defaultVision: map })
}
async function downloadVision(e: CatalogEntry): Promise<void> {
  try {
    await settingsStore.downloadModel('vision', e.url, e.provider, false, e.diffusionType)
    toast(`Downloaded ${e.name}`, 'ok')
  } catch (err) {
    if (!isAbortedDownload(err)) toast(`Download failed: ${(err as Error).message}`, 'error')
  }
}
/** Context-scoped delete (one path — see removeModel). */
async function removeVision(f: ModelFile): Promise<void> {
  const ok = await confirm(`Delete ${f.name}?`, { confirmLabel: 'Delete', cancelLabel: 'Cancel' })
  if (!ok) return
  await settingsStore.removeModel('vision', f.name, f.provider, f.diffusionType)
}
function visionDlState(e: CatalogEntry) {
  return settingsStore.modelDownloads[`vision:${e.url}`]
}
/** Force a re-download of a vision model that is already installed (replaces the on-disk file). */
async function redownloadVision(e: CatalogEntry): Promise<void> {
  try {
    await settingsStore.downloadModel('vision', e.url, e.provider, true, e.diffusionType)
    toast(`Redownloaded ${e.name}`, 'ok')
  } catch (err) {
    if (!isAbortedDownload(err)) toast(`Download failed: ${(err as Error).message}`, 'error')
  }
}
function visionHasEntries(): boolean {
  return [...new Set((appStore.catalog?.entries ?? []).map((e) => e.diffusionType))].some((dt) =>
    (appStore.catalog?.entries ?? []).some((e) => e.type === 'vision' && e.diffusionType === dt)
  )
} 

// ---------- tokenizer ----------
const tokenizerType = ref(diffusionTypes.value[0] ?? '')
const tokenizerFiles = computed(() => settingsStore.modelLists.tokenizer ?? [])
const tokenizerEntries = computed(() =>
  (appStore.catalog?.entries ?? []).filter((e) => e.type === 'tokenizer' && e.diffusionType === tokenizerType.value)
)
/**
 * Tokenizer-section search filter, mirroring the Models section: normalized
 * (space, '-' and '_' equivalent) + trimmed needle; an empty needle (blank
 * query or separators only) means no filtering. `tokenizerInstalledNames` (the
 * "installed" tag on hub rows) keeps deriving from the unfiltered
 * `tokenizerFiles` so installed tags don't vanish while a query is active;
 * `defaultTokenizer` is keyed by name and unaffected.
 */
const tokenizerQuery = ref('')
const tokenizerNeedle = computed(() => normalizeForSearch(tokenizerQuery.value).trim())
const filteredTokenizerFiles = computed(() => {
  const needle = tokenizerNeedle.value
  if (!needle) return tokenizerFiles.value
  return tokenizerFiles.value.filter((f) => normalizeForSearch(f.name).includes(needle))
})
const filteredTokenizerEntries = computed(() => {
  const needle = tokenizerNeedle.value
  if (!needle) return tokenizerEntries.value
  return tokenizerEntries.value.filter((e) => matchesSearch(e, needle, hubProviders.value))
})
const tokenizerInstalledNames = computed(() => new Set(tokenizerFiles.value.map((f) => f.name)))
const defaultTokenizer = computed(() => settingsStore.settings.defaultTokenizer?.[tokenizerType.value] ?? '')
async function setDefaultTokenizer(name: string): Promise<void> {
  const map = { ...(settingsStore.settings.defaultTokenizer ?? {}) }
  if (name) map[tokenizerType.value] = name
  else delete map[tokenizerType.value]
  await settingsStore.save({ defaultTokenizer: map })
}
async function downloadTokenizer(e: CatalogEntry): Promise<void> {
  try {
    await settingsStore.downloadModel('tokenizer', e.url, e.provider, false, e.diffusionType)
    toast(`Downloaded ${e.name}`, 'ok')
  } catch (err) {
    if (!isAbortedDownload(err)) toast(`Download failed: ${(err as Error).message}`, 'error')
  }
}
/** Context-scoped delete (one path — see removeModel). */
async function removeTokenizer(f: ModelFile): Promise<void> {
  const ok = await confirm(`Delete ${f.name}?`, { confirmLabel: 'Delete', cancelLabel: 'Cancel' })
  if (!ok) return
  await settingsStore.removeModel('tokenizer', f.name, f.provider, f.diffusionType)
}

// ---------- audio encoder (Wan2.2 S2V wav2vec2) ----------
// The type dropdown lists diffusion types; the entries resolve from the
// REQUIRED family (repo.audio_encoder is keyed by the wan2_2 family and
// reached through `requires.audio_encoder.from`), so picking `wan2_2_s2v`
// surfaces the wav2vec2 entry. Types without a required audio encoder list
// none.
const audioEncoderType = ref(diffusionTypes.value[0] ?? '')
const audioEncoderFiles = computed(() => settingsStore.modelLists.audio_encoder ?? [])
const audioEncoderEntries = computed(() =>
  (appStore.catalog?.entries ?? []).filter(
    (e) =>
      e.type === 'audio_encoder' &&
      e.diffusionType === requiredCompanionsFor(audioEncoderType.value, 'audio_encoder')[0].from
  )
)
const audioEncoderInstalledNames = computed(() => new Set(audioEncoderFiles.value.map((f) => f.name)))
async function downloadAudioEncoder(e: CatalogEntry): Promise<void> {
  try {
    await settingsStore.downloadModel('audio_encoder', e.url, e.provider, false, e.diffusionType)
    toast(`Downloaded ${e.name}`, 'ok')
  } catch (err) {
    if (!isAbortedDownload(err)) toast(`Download failed: ${(err as Error).message}`, 'error')
  }
}
function audioEncoderDlState(e: CatalogEntry) {
  return settingsStore.modelDownloads[`audio_encoder:${e.url}`]
}
/** Force a re-download of an audio encoder that is already installed (replaces the on-disk file). */
async function redownloadAudioEncoder(e: CatalogEntry): Promise<void> {
  try {
    await settingsStore.downloadModel('audio_encoder', e.url, e.provider, true, e.diffusionType)
    toast(`Redownloaded ${e.name}`, 'ok')
  } catch (err) {
    if (!isAbortedDownload(err)) toast(`Download failed: ${(err as Error).message}`, 'error')
  }
}
async function removeAudioEncoder(f: ModelFile): Promise<void> {
  const ok = await confirm(`Delete ${f.name}?`, { confirmLabel: 'Delete', cancelLabel: 'Cancel' })
  if (!ok) return
  await settingsStore.removeModel('audio_encoder', f.name, f.provider, f.diffusionType)
}
// Pre-existing write-side gap fixed (ltx25-support plan §5.10): the Settings
// type carried `defaultAudioEncoder` and the chat panel read it, but no UI
// ever wrote it — the default picker below clones the tokenizer pattern.
const defaultAudioEncoder = computed(() => settingsStore.settings.defaultAudioEncoder?.[audioEncoderType.value] ?? '')
async function setDefaultAudioEncoder(name: string): Promise<void> {
  const map = { ...(settingsStore.settings.defaultAudioEncoder ?? {}) }
  if (name) map[audioEncoderType.value] = name
  else delete map[audioEncoderType.value]
  await settingsStore.save({ defaultAudioEncoder: map })
}
/**
 * Section visibility gate — mirrors visionHasEntries/tokenizerHasEntries, but
 * also honors the FRESH hub config: the section renders whenever the catalog
 * holds ANY audio-encoder entry OR the hub declares any audio encoder. Gating
 * on the SELECTED type's entries instead hid the whole section: the default
 * selection is the first catalog family (which has no audio encoder) and the
 * type dropdown lives INSIDE the section, so it was unreachable (blank) —
 * reading as "missing download/model management". A stale catalog cache (no
 * audio_encoder rows yet) no longer hides the section either — the empty
 * state + Refresh hub button take over.
 */
function audioEncoderHasEntries(): boolean {
  return (
    (appStore.catalog?.entries ?? []).some((e) => e.type === 'audio_encoder') ||
    Object.keys(appStore.configs?.hub.repo.audio_encoder ?? {}).length > 0
  )
}
/**
 * Diffusion types whose REQUIRED audio-encoder family has catalog entries —
 * drives the dropdown default below so the section opens on a type that
 * actually lists the wav2vec2 entry (e.g. wan2_2_s2v → wan2_2) instead of an
 * empty list for an unrelated family.
 */
const audioEncoderTypes = computed(() =>
  diffusionTypes.value.filter((t) =>
    (appStore.catalog?.entries ?? []).some(
      (e) => e.type === 'audio_encoder' && e.diffusionType === requiredCompanionsFor(t, 'audio_encoder')[0].from
     )
  )
)
// Keep the selection resolvable: fix an empty/stale selection once entries
// arrive (the catalog loads async) or when it stops resolving (hub rescan);
// never fight a still-valid user choice. Falls back to the first diffusion
// type so the dropdown always shows something (the empty state explains).
watch(
  audioEncoderTypes,
  (types) => {
    if (audioEncoderType.value && types.includes(audioEncoderType.value)) return
    audioEncoderType.value = types[0] ?? diffusionTypes.value[0] ?? ''
  },
  { immediate: true }
)

// ---------- audio vae (LTX 2.5 audio track) ----------
// The type dropdown lists diffusion types; the entries resolve from the
// diffusion type DIRECTLY (no `requires` indirection — repo.audio_vae is
// keyed by the family itself). Types without a hub audio VAE list none.
const audioVaeType = ref(diffusionTypes.value[0] ?? '')
const audioVaeFiles = computed(() => settingsStore.modelLists.audio_vae ?? [])
const audioVaeEntries = computed(() =>
  (appStore.catalog?.entries ?? []).filter(
    (e) => e.type === 'audio_vae' && e.diffusionType === audioVaeType.value
  )
)
const audioVaeInstalledNames = computed(() => new Set(audioVaeFiles.value.map((f) => f.name)))
const defaultAudioVae = computed(() => settingsStore.settings.defaultAudioVae?.[audioVaeType.value] ?? '')
async function setDefaultAudioVae(name: string): Promise<void> {
  const map = { ...(settingsStore.settings.defaultAudioVae ?? {}) }
  if (name) map[audioVaeType.value] = name
  else delete map[audioVaeType.value]
  await settingsStore.save({ defaultAudioVae: map })
}
async function downloadAudioVae(e: CatalogEntry): Promise<void> {
  try {
    await settingsStore.downloadModel('audio_vae', e.url, e.provider, false, e.diffusionType)
    toast(`Downloaded ${e.name}`, 'ok')
  } catch (err) {
    if (!isAbortedDownload(err)) toast(`Download failed: ${(err as Error).message}`, 'error')
  }
}
function audioVaeDlState(e: CatalogEntry) {
  return settingsStore.modelDownloads[`audio_vae:${e.url}`]
}
/** Force a re-download of an audio VAE that is already installed (replaces the on-disk file). */
async function redownloadAudioVae(e: CatalogEntry): Promise<void> {
  try {
    await settingsStore.downloadModel('audio_vae', e.url, e.provider, true, e.diffusionType)
    toast(`Redownloaded ${e.name}`, 'ok')
  } catch (err) {
    if (!isAbortedDownload(err)) toast(`Download failed: ${(err as Error).message}`, 'error')
  }
}
async function removeAudioVae(f: ModelFile): Promise<void> {
  const ok = await confirm(`Delete ${f.name}?`, { confirmLabel: 'Delete', cancelLabel: 'Cancel' })
  if (!ok) return
  await settingsStore.removeModel('audio_vae', f.name, f.provider, f.diffusionType)
}
/**
 * Section visibility gate — mirrors visionHasEntries/tokenizerHasEntries, but
 * also honors the FRESH hub config: the section renders whenever the catalog
 * holds ANY audio-VAE entry OR the hub declares any audio VAE. Gating on the
 * SELECTED type's entries instead hid the whole section (the type dropdown
 * lives inside it), reading as "missing download/model management" for every
 * diffusion type but ltx_2_5. A stale catalog cache (no audio_vae rows yet)
 * no longer hides the section either — the empty state + Refresh hub button
 * take over.
 */
function audioVaeHasEntries(): boolean {
  return (
    (appStore.catalog?.entries ?? []).some((e) => e.type === 'audio_vae') ||
    Object.keys(appStore.configs?.hub.repo.audio_vae ?? {}).length > 0
  )
}
/** Diffusion types that have audio-VAE catalog entries (drives the dropdown default). */
const audioVaeTypes = computed(() =>
  diffusionTypes.value.filter((t) =>
    (appStore.catalog?.entries ?? []).some((e) => e.type === 'audio_vae' && e.diffusionType === t)
  )
)
// Keep the selection resolvable — same semantics as the audio-encoder watcher.
watch(
  audioVaeTypes,
  (types) => {
    if (audioVaeType.value && types.includes(audioVaeType.value)) return
    audioVaeType.value = types[0] ?? diffusionTypes.value[0] ?? ''
  },
  { immediate: true }
)

// ---------- latent upscaler (LTX 2.5 hires fix) ----------
// Same shape as the audio VAE section: the entries resolve from the diffusion
// type DIRECTLY (repo.latent_upscaler is keyed by the family itself).
const latentUpscalerType = ref(diffusionTypes.value[0] ?? '')
const latentUpscalerFiles = computed(() => settingsStore.modelLists.latent_upscaler ?? [])
const latentUpscalerEntries = computed(() =>
  (appStore.catalog?.entries ?? []).filter(
    (e) => e.type === 'latent_upscaler' && e.diffusionType === latentUpscalerType.value
  )
)
const latentUpscalerInstalledNames = computed(() => new Set(latentUpscalerFiles.value.map((f) => f.name)))
const defaultLatentUpscaler = computed(() => settingsStore.settings.defaultLatentUpscaler?.[latentUpscalerType.value] ?? '')
async function setDefaultLatentUpscaler(name: string): Promise<void> {
  const map = { ...(settingsStore.settings.defaultLatentUpscaler ?? {}) }
  if (name) map[latentUpscalerType.value] = name
  else delete map[latentUpscalerType.value]
  await settingsStore.save({ defaultLatentUpscaler: map })
}
async function downloadLatentUpscaler(e: CatalogEntry): Promise<void> {
  try {
    await settingsStore.downloadModel('latent_upscaler', e.url, e.provider, false, e.diffusionType)
    toast(`Downloaded ${e.name}`, 'ok')
  } catch (err) {
    if (!isAbortedDownload(err)) toast(`Download failed: ${(err as Error).message}`, 'error')
  }
}
function latentUpscalerDlState(e: CatalogEntry) {
  return settingsStore.modelDownloads[`latent_upscaler:${e.url}`]
}
/** Force a re-download of a latent upscaler that is already installed (replaces the on-disk file). */
async function redownloadLatentUpscaler(e: CatalogEntry): Promise<void> {
  try {
    await settingsStore.downloadModel('latent_upscaler', e.url, e.provider, true, e.diffusionType)
    toast(`Redownloaded ${e.name}`, 'ok')
  } catch (err) {
    if (!isAbortedDownload(err)) toast(`Download failed: ${(err as Error).message}`, 'error')
  }
}
async function removeLatentUpscaler(f: ModelFile): Promise<void> {
  const ok = await confirm(`Delete ${f.name}?`, { confirmLabel: 'Delete', cancelLabel: 'Cancel' })
  if (!ok) return
  await settingsStore.removeModel('latent_upscaler', f.name, f.provider, f.diffusionType)
}
/**
 * Section visibility gate — mirrors visionHasEntries/tokenizerHasEntries, but
 * also honors the FRESH hub config: the section renders whenever the catalog
 * holds ANY latent-upscaler entry OR the hub declares any latent upscaler.
 * Gating on the SELECTED type's entries instead hid the whole section (the
 * type dropdown lives inside it), reading as "missing download/model
 * management" for every diffusion type but ltx_2_5. A stale catalog cache (no
 * latent_upscaler rows yet) no longer hides the section either — the empty
 * state + Refresh hub button take over.
 */
function latentUpscalerHasEntries(): boolean {
  return (
    (appStore.catalog?.entries ?? []).some((e) => e.type === 'latent_upscaler') ||
    Object.keys(appStore.configs?.hub.repo.latent_upscaler ?? {}).length > 0
  )
}
/** Diffusion types that have latent-upscaler catalog entries (drives the dropdown default). */
const latentUpscalerTypes = computed(() =>
  diffusionTypes.value.filter((t) =>
    (appStore.catalog?.entries ?? []).some((e) => e.type === 'latent_upscaler' && e.diffusionType === t)
  )
)
// Keep the selection resolvable — same semantics as the audio-encoder watcher.
watch(
  latentUpscalerTypes,
  (types) => {
    if (latentUpscalerType.value && types.includes(latentUpscalerType.value)) return
    latentUpscalerType.value = types[0] ?? diffusionTypes.value[0] ?? ''
  },
  { immediate: true }
)

// ---------- pixel upscaler (image upscale via `sd-cli -M upscale`) ----------
// The hub config is a map of GROUP → ARRAY of entries; the group key (e.g.
// 'esregan') is the catalog diffusionType ("family") used for the
// family-scoped on-disk layout. NO default-picker — the default is
// hub-config-driven (the isDefault stamp), not user-picked.
const upscalerGroups = computed(() =>
  [
    ...new Set(
      (appStore.catalog?.entries ?? [])
        .filter((e) => e.type === 'pixel_upscaler')
        .map((e) => e.diffusionType ?? '')
    )
  ].filter(Boolean)
)
const upscalerGroup = ref('')
const upscalerFiles = computed(() => settingsStore.modelLists.pixel_upscaler ?? [])
const upscalerEntries = computed(() =>
  (appStore.catalog?.entries ?? []).filter(
    (e) => e.type === 'pixel_upscaler' && e.diffusionType === upscalerGroup.value
  )
)
const upscalerInstalledNames = computed(() => new Set(upscalerFiles.value.map((f) => baseName(f.name))))
async function downloadUpscaler(e: CatalogEntry): Promise<void> {
  try {
    await settingsStore.downloadModel('pixel_upscaler', e.url, e.provider, false, e.diffusionType)
    toast(`Downloaded ${e.name}`, 'ok')
  } catch (err) {
    if (!isAbortedDownload(err)) toast(`Download failed: ${(err as Error).message}`, 'error')
  }
}
function upscalerDlState(e: CatalogEntry) {
  return settingsStore.modelDownloads[`pixel_upscaler:${e.url}`]
}
async function removeUpscaler(f: ModelFile): Promise<void> {
  const ok = await confirm(`Delete ${f.name}?`, { confirmLabel: 'Delete', cancelLabel: 'Cancel' })
  if (!ok) return
  await settingsStore.removeModel('pixel_upscaler', f.name, f.provider, f.diffusionType)
}

// Keep the selected group valid as the catalog changes: default to the first
// group when the current selection is empty or no longer exists.
watch(
  upscalerGroups,
  (groups) => {
    if (!groups.includes(upscalerGroup.value)) upscalerGroup.value = groups[0] ?? ''
  },
  { immediate: true }
)

// ---------- adetailer (YOLOv8 object detector repair pass) ----------
const adetailerFiles = computed(() => settingsStore.modelLists['adetailer'] ?? [])
const adetailerEntries = computed(() =>
  (appStore.catalog?.entries ?? []).filter((e) => e.type === 'adetailer')
)
const adetailerInstalledNames = computed(() => new Set(adetailerFiles.value.map((f) => f.name)))
const defaultAdetailer = computed(() => settingsStore.settings.adetailerDefault ?? '')
async function setDefaultAdetailer(name: string): Promise<void> {
  await settingsStore.save({ adetailerDefault: name || undefined })
}
async function downloadAdetailer(e: CatalogEntry): Promise<void> {
  try {
    await settingsStore.downloadModel('adetailer', e.url, e.provider, false, e.diffusionType)
    toast(`Downloaded ${e.name}`, 'ok')
  } catch (err) {
    if (!isAbortedDownload(err)) toast(`Download failed: ${(err as Error).message}`, 'error')
  }
}
function adetailerDlState(e: CatalogEntry) {
  return settingsStore.modelDownloads[`adetailer:${e.url}`]
}
async function removeAdetailer(f: ModelFile): Promise<void> {
  const ok = await confirm(`Delete ${f.name}?`, { confirmLabel: 'Delete', cancelLabel: 'Cancel' })
  if (!ok) return
  await settingsStore.removeModel('adetailer', f.name, f.provider, f.diffusionType)
}
async function redownloadAdetailer(e: CatalogEntry): Promise<void> {
  try {
    await settingsStore.downloadModel('adetailer', e.url, e.provider, true, e.diffusionType)
    toast(`Redownloaded ${e.name}`, 'ok')
  } catch (err) {
    if (!isAbortedDownload(err)) toast(`Download failed: ${(err as Error).message}`, 'error')
  }
}

function tokenizerDlState(e: CatalogEntry) {
  return settingsStore.modelDownloads[`tokenizer:${e.url}`]
}
/** Force a re-download of a tokenizer that is already installed (replaces the on-disk file). */
async function redownloadTokenizer(e: CatalogEntry): Promise<void> {
  try {
    await settingsStore.downloadModel('tokenizer', e.url, e.provider, true, e.diffusionType)
    toast(`Redownloaded ${e.name}`, 'ok')
  } catch (err) {
    if (!isAbortedDownload(err)) toast(`Download failed: ${(err as Error).message}`, 'error')
  }
}
function tokenizerHasEntries(): boolean {
  return [...new Set((appStore.catalog?.entries ?? []).map((e) => e.diffusionType))].some((dt) =>
    (appStore.catalog?.entries ?? []).some((e) => e.type === 'tokenizer' && e.diffusionType === dt)
  )
}

// ---------- sampling ----------
const samplingType = ref(diffusionTypes.value[0] ?? '')
const samplingBase = computed<SamplingDefaults | null>(() => appStore.configs?.sampling[samplingType.value] ?? null)
// Pretty-printed, indented JSON for the collapsible "defaults" summary.
const samplingJsonExpanded = ref(false)
function toggleSamplingJson(): void {
  samplingJsonExpanded.value = !samplingJsonExpanded.value
}
const samplingPrettyJson = computed(() => (samplingBase.value ? JSON.stringify(samplingBase.value, null, 2) : '—'))
const samplingOverride = ref<SamplingOverrideValues>({})
function loadOverride(): void {
  samplingOverride.value = { ...(settingsStore.settings.sampling?.[samplingType.value] ?? {}) }
  // Map undefined and null → '' for the placeholder-bound fields so an
  // empty select / empty textarea displays instead of a blank select.
  for (const k of ['sampler', 'scheduler', 'negative'] as const) {
    if (samplingOverride.value[k] == null) samplingOverride.value[k] = ''
  }
}
watch(samplingType, loadOverride)
async function saveSampling(): Promise<void> {
  // Drop empty-string values for the placeholder-bound fields so the merge
  // in effectiveSampling() never spawns `--sampling-method ""` /
  // `--scheduler ""` / `--negative-prompt ""`.
  const o = { ...samplingOverride.value }
  for (const k of ['sampler', 'scheduler', 'negative'] as const) {
    if (typeof o[k] === 'string' && !(o[k] as string).trim()) delete o[k]
  }
  // flow_shift: only a finite number (incl 0) is kept — '' / null / undefined
  // / non-numeric junk deletes the override key so the sampling.json default
  // applies.
  const fs = o.flow_shift
  if (fs !== undefined && !(typeof fs === 'number' && Number.isFinite(fs))) delete o.flow_shift
  samplingOverride.value = o
  const map = { ...(settingsStore.settings.sampling ?? {}) }
  if (Object.keys(samplingOverride.value).length) map[samplingType.value] = samplingOverride.value
  else delete map[samplingType.value]
  // `samplingOverride.value` is a deeply reactive Proxy (Vue ref). A shallow
  // spread leaves the override object as a reactive Proxy, which
  // `ipcRenderer.invoke` cannot structured-clone (it throws "An object could
  // not be cloned", silently dropping the save and the toast). JSON
  // round-trip unwraps every level into a plain, serializable object before
  // it crosses the preload bridge.
  const payload = JSON.parse(JSON.stringify({ sampling: { ...map } }))
  try {
    await settingsStore.save(payload)
    toast('Sampling saved', 'ok')
  } catch (err) {
    toast(`Failed to save sampling overrides: ${(err as Error).message}`, 'error')
  }
}
function resetSampling(): void {
  samplingOverride.value = {}
  void saveSampling()
} 

// ---------- performance ----------
const perf = ref<PerformanceSettings>(settingsStore.performance)
// Persist every v-model mutation so the flags survive a reload (debounced).
// Do NOT sync back from settingsStore.performance: its getter returns a fresh
// object each time, which would re-trigger this watcher and loop forever.
let saveTimer: ReturnType<typeof setTimeout> | undefined
watch(
  () => perf.value,
  () => {
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      void savePerformance()
    }, 400)
  },
  { deep: true }
)
async function savePerformance(): Promise<void> {
  // `perf.value` is a deeply reactive Proxy (Vue ref). A shallow spread leaves
  // nested objects (e.g. `vaeTiling`) as reactive Proxies, which
  // `ipcRenderer.invoke` cannot structured-clone. JSON round-trip unwraps every
  // level into a plain, serializable object before it crosses the preload bridge.
  const payload = JSON.parse(JSON.stringify({ performance: { ...perf.value } }))
  try {
    await settingsStore.save(payload)
    toast('Performance settings saved', 'ok')
  } catch (err) {
    toast(`Failed to save performance settings: ${(err as Error).message}`, 'error')
  }
}

// ---------- runtime ----------
const platform = computed(() => appStore.platform)
const recommendedKey = computed<RuntimeKey | undefined>(() => platform.value?.runtimeKey)
const selectedVersion = computed(() => settingsStore.selectedVersion)
async function selectVersion(v: string): Promise<void> {
  await settingsStore.save({ runtimeVersion: v })
}
async function downloadRuntime(v: string): Promise<void> {
  const key = recommendedKey.value
  if (!key) {
    toast('Could not determine platform runtime key', 'error')
    return
  }
  try {
    await settingsStore.downloadRuntime(v, key)
    toast(`Runtime ${v} ready`, 'ok')
  } catch (err) {
    // A cancel/pause aborts the runtime download; the store rethrows the
    // DOWNLOAD_ABORTED_MESSAGE error for it — cancelRuntime() already toasted
    // it; not a failure.
    if (!isAbortedDownload(err)) {
      toast(`Runtime download failed: ${(err as Error).message}`, 'error')
    }
  }
}

// ---------- runtime config update check ----------
const runtimeChecking = ref(false)
const runtimeResetting = ref(false)
/** Comma-join versions sorted numerically descending (same order as the versions list). */
function fmtVersions(vs: string[]): string {
  return [...vs].sort((a, b) => Number(b) - Number(a)).map((v) => `v${v}`).join(', ')
}
async function checkRuntimeUpdates(): Promise<void> {
  runtimeChecking.value = true
  try {
    const result = await settingsStore.checkRuntimeUpdates()
    if (result.updated) {
      if (result.newVersions.length) {
        let msg = `Runtime config updated (new: ${fmtVersions(result.newVersions)})`
        if (result.removedVersions.length) {
          msg += ` (removed: ${fmtVersions(result.removedVersions)})`
        }
        toast(msg, 'ok')
      } else {
        // Content-only change (e.g. upstream fixed a download URL).
        toast('Runtime config updated', 'ok')
      }
    } else {
      toast('Runtime is up to date', 'ok')
    }
  } catch (err) {
    toast(`Check failed: ${(err as Error).message}`, 'error')
  } finally {
    runtimeChecking.value = false
  }
}
async function resetRuntimeConfig(): Promise<void> {
  runtimeResetting.value = true
  try {
    await settingsStore.resetRuntimeConfig()
    toast('Runtime config reset to bundled', 'ok')
  } catch (err) {
    toast(`Reset failed: ${(err as Error).message}`, 'error')
  } finally {
    runtimeResetting.value = false
  }
}

// ---------- audio runtime ----------
const audioRuntimeKey = computed<string | undefined>(() => platform.value?.audioRuntimeKey)
const selectedAudioVersion = computed(() => settingsStore.selectedAudioVersion)
async function selectAudioVersion(v: string): Promise<void> {
  await settingsStore.save({ audioRuntimeVersion: v })
}
async function downloadAudioRuntime(v: string): Promise<void> {
  const key = audioRuntimeKey.value
  if (!key) {
    toast('Could not determine audio runtime platform key', 'error')
    return
  }
  try {
    await settingsStore.downloadAudioRuntime(v, key)
    toast(`Audio runtime ${v} ready`, 'ok')
  } catch (err) {
    // A cancel/pause aborts the download; the store rethrows the
    // DOWNLOAD_ABORTED_MESSAGE error for it — cancelAudioRuntime() already
    // toasted it; not a failure.
    if (!isAbortedDownload(err)) {
      toast(`Audio runtime download failed: ${(err as Error).message}`, 'error')
    }
  }
}
async function cancelAudioRuntime(): Promise<void> {
  const v = settingsStore.audioRuntimeDownloading?.version
  if (!v) return
  try {
    // The audio: prefix namespaces the shared runtime download map.
    await settingsStore.cancelDownload(`audio:${v}`)
    toast('Audio runtime download canceled', 'ok')
  } catch (err) {
    toast(`Cancel failed: ${(err as Error).message}`, 'error')
  }
}

// ---------- audio runtime config update check ----------
const audioRuntimeChecking = ref(false)
const audioRuntimeResetting = ref(false)
async function checkAudioRuntimeUpdates(): Promise<void> {
  audioRuntimeChecking.value = true
  try {
    const result = await settingsStore.checkAudioRuntimeUpdates()
    if (result.updated) {
      if (result.newVersions.length || result.removedVersions.length) {
        let msg = 'Audio runtime config updated'
        if (result.newVersions.length) msg += ` (new: ${result.newVersions.join(', ')})`
        if (result.removedVersions.length) msg += ` (removed: ${result.removedVersions.join(', ')})`
        toast(msg, 'ok')
      } else {
        // Content-only change (e.g. upstream fixed a download URL).
        toast('Audio runtime config updated', 'ok')
      }
    } else {
      toast('Audio runtime is up to date', 'ok')
    }
  } catch (err) {
    toast(`Check failed: ${(err as Error).message}`, 'error')
  } finally {
    audioRuntimeChecking.value = false
  }
}
async function resetAudioRuntimeConfig(): Promise<void> {
  audioRuntimeResetting.value = true
  try {
    await settingsStore.resetAudioRuntimeConfig()
    toast('Audio runtime config reset to bundled', 'ok')
  } catch (err) {
    toast(`Reset failed: ${(err as Error).message}`, 'error')
  } finally {
    audioRuntimeResetting.value = false
  }
}
function fmtBytes(n: number): string {
  if (!n) return '—'
  const units = ['B', 'KB', 'MB', 'GB']
  let i = 0
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024
    i++
  }
  return `${n.toFixed(1)} ${units[i]}`
}

// ---------- downloads (control UI) ----------
function entryProgress(e: DownloadEntry): ModelDownloadState | undefined {
  return settingsStore.modelDownloads[`${e.type}:${e.url}`]
}
function canCancelEntry(e: DownloadEntry): boolean {
  if (e.status !== 'downloading') return false
  // Cancel is disabled while the runtime is extracting (fast, temp zips already
  // fully downloaded).
  if (settingsStore.downloadsRuntime?.phase === 'extracting') return false
  return true
}
async function cancelEntry(e: DownloadEntry): Promise<void> {
  try {
    await settingsStore.cancelDownload(e.url)
    toast('Download canceled', 'ok')
  } catch (err) {
    toast(`Cancel failed: ${(err as Error).message}`, 'error')
  }
}
async function retryEntry(e: DownloadEntry): Promise<void> {
  try {
    await settingsStore.downloadModel(e.type, e.url, e.provider)
    toast('Retrying download', 'ok')
  } catch (err) {
    if (!isAbortedDownload(err)) toast(`Retry failed: ${(err as Error).message}`, 'error')
  }
}
async function removeEntry(e: DownloadEntry): Promise<void> {
  const ok = await confirm(`Remove ${e.name} from the download registry?`, {
    confirmLabel: 'Remove',
    cancelLabel: 'Cancel'
  })
  if (!ok) return
  try {
    await settingsStore.cancelDownload(e.url)
    toast('Download removed', 'ok')
  } catch (err) {
    toast(`Remove failed: ${(err as Error).message}`, 'error')
  }
}
async function togglePause(): Promise<void> {
  const next = !settingsStore.downloadsPaused
  try {
    await settingsStore.setPaused(next)
    toast(next ? 'Downloads paused' : 'Downloads resumed', 'ok')
  } catch (err) {
    toast(`Operation failed: ${(err as Error).message}`, 'error')
  }
}
async function cancelRuntime(): Promise<void> {
  const v = settingsStore.downloadsRuntime?.version
  if (!v) return
  try {
    await settingsStore.cancelDownload(v)
    toast('Runtime download canceled', 'ok')
  } catch (err) {
    toast(`Cancel failed: ${(err as Error).message}`, 'error')
  }
}

// ---------- tokens (data/hub-tokens.json) ----------
const tokenEntries = ref<TokenEntry[]>([])
/** Dialog open flag + the entry being edited (null = add mode). */
const tokenDialogOpen = ref(false)
const editingToken = ref<TokenEntry | null>(null)

/** Loaded on section open via the section watcher (read on demand, never polled). */
async function refreshTokens(): Promise<void> {
  try {
    tokenEntries.value = await window.api.tokensList()
  } catch (err) {
    toast(`Failed to load tokens: ${(err as Error).message}`, 'error')
  }
}
function openAddToken(): void {
  editingToken.value = null
  tokenDialogOpen.value = true
}
function openEditToken(e: TokenEntry): void {
  editingToken.value = e
  tokenDialogOpen.value = true
}
function onTokenSaved(): void {
  void refreshTokens()
}
async function deleteTokenEntry(e: TokenEntry): Promise<void> {
  const ok = await confirm(`Delete token entry "${e.key}"?`, {
    confirmLabel: 'Delete',
    cancelLabel: 'Cancel'
  })
  if (!ok) return
  try {
    await window.api.tokensDelete(e.key)
    toast(`Deleted ${e.key}`, 'ok')
    await refreshTokens()
  } catch (err) {
    toast(`Delete failed: ${(err as Error).message}`, 'error')
  }
}
async function importTokensFromFile(): Promise<void> {
  try {
    const res = await window.api.tokensImportFile()
    if (res === null) return // canceled — silent no-op
    toast(`Imported: ${res.added} added, ${res.updated} updated, ${res.skipped} skipped`, 'ok')
    if (res.errors.length) {
      const extra = res.errors.length > 1 ? ` (+${res.errors.length - 1} more)` : ''
      toast(`${res.errors[0]}${extra}`, 'error')
    }
    await refreshTokens()
  } catch (err) {
    toast(`Import failed: ${(err as Error).message}`, 'error')
  }
}
async function exportTokensToFile(): Promise<void> {
  try {
    const p = await window.api.tokensExportFile()
    if (p === null) return // canceled — silent no-op
    toast(`Exported to ${p}`, 'ok')
  } catch (err) {
    toast(`Export failed: ${(err as Error).message}`, 'error')
  }
}
/** Pattern-type caption per row (mirrors the dialog's live preview). */
function tokenPatternCaption(e: TokenEntry): string {
  if (e.patternType === 'full-wildcard') {
    return 'Full wildcard (ALL repos — a bad token here affects public downloads too)'
  }
  if (e.patternType === 'partial-wildcard') {
    // Prefix SHAPE (source-agnostic): "org-level" for a single-segment
    // prefix ("org/*") vs "nested" for a multi-segment one ("a/b/*"). On
    // HuggingFace the nested form can never match (repo slugs are exactly
    // org/repo) — a harmless dead entry.
    const shape = e.repoPattern.slice(0, -2).includes('/') ? 'nested' : 'org-level'
    return `Partial wildcard (${shape})`
  }
  return 'Exact match'
}

// ---------- logs ----------
const logsContent = ref('')
const logsSize = ref(0)
const logsRefreshedAt = ref('')
const logsLoading = ref(false)
const logsPre = ref<HTMLElement | null>(null)

/**
 * Read the tail of data/logs/latest.log. Fired via the immediate watcher on
 * `section` below, which covers both dialog mount (no-op unless Logs is the
 * initial section) and every nav activation — the section is read on demand,
 * never polled.
 */
async function refreshLogs(): Promise<void> {
  logsLoading.value = true
  try {
    const info = await window.api.logsGet()
    logsContent.value = info.content
    logsSize.value = info.size
    logsRefreshedAt.value = new Date().toLocaleTimeString()
    // Auto-scroll to the bottom: the newest lines are what matters when
    // diagnosing a failure.
    await nextTick()
    const el = logsPre.value
    if (el) el.scrollTop = el.scrollHeight
  } catch (err) {
    toast(`Failed to read logs: ${(err as Error).message}`, 'error')
  } finally {
    logsLoading.value = false
  }
}
watch(
  section,
  (s) => {
    if (s === 'logs') void refreshLogs()
    if (s === 'tokens') void refreshTokens()
  },
  { immediate: true }
)

// ---------- llm (Language Models + Language Inference) ----------
const llmTypes = computed(() => appStore.configs?.hub.llm_models ?? [])
const llmType = ref('')
// Default the type dropdown to the hub default llm_type, else the first
// configured type (configs load async — react once they arrive).
watch(
  () => llmTypes.value,
  (types) => {
    if (llmType.value || types.length === 0) return
    const def = appStore.configs?.hub.repo?.llm?.default?.llm_type
    llmType.value = def && types.some((t) => t.name === def) ? def : types[0]!.name
  },
  { immediate: true }
)

const llmFiles = computed(() => settingsStore.modelLists.llm ?? [])
const llmEntries = computed(() =>
  (appStore.catalog?.entries ?? []).filter((e) => e.type === 'llm' && e.diffusionType === llmType.value)
)
const llmInstalledNames = computed(() => new Set(llmFiles.value.map((f) => baseName(f.name))))
const llmSelected = computed(() => settingsStore.settings.llm?.model ?? null)

function llmRowKey(f: ModelFile): string {
  return `${f.diffusionType ?? ''}/${f.provider ?? ''}/${f.name}`
}

/**
 * Save a patch into settings.llm — the FULL merged object. settings:save
 * merges patches SHALLOWLY (`{ ...current, ...patch }`), so a partial
 * `{ llm: … }` patch would wipe the rest of the block.
 */
async function saveLlm(patch: Partial<LlmSettings>): Promise<void> {
  const current = settingsStore.settings.llm ?? {}
  await settingsStore.save({ llm: { ...current, ...patch } })
}

async function downloadLlm(e: CatalogEntry): Promise<void> {
  try {
    await settingsStore.downloadModel('llm', e.url, e.provider, false, e.diffusionType)
    toast(`Downloaded ${e.name}`, 'ok')
  } catch (err) {
    if (!isAbortedDownload(err)) toast(`Download failed: ${(err as Error).message}`, 'error')
  }
}

/** Context-scoped delete (one path — see removeModel). */
async function removeLlm(f: ModelFile): Promise<void> {
  const ok = await confirm(`Delete ${f.name}?`, { confirmLabel: 'Delete', cancelLabel: 'Cancel' })
  if (!ok) return
  await settingsStore.removeModel('llm', f.name, f.provider, f.diffusionType)
}

function llmDlState(e: CatalogEntry) {
  return settingsStore.modelDownloads[`llm:${e.url}`]
}
/** Force a re-download of a language model that is already installed (replaces the on-disk file). */
async function redownloadLlm(e: CatalogEntry): Promise<void> {
  try {
    await settingsStore.downloadModel('llm', e.url, e.provider, true, e.diffusionType)
    toast(`Redownloaded ${e.name}`, 'ok')
  } catch (err) {
    if (!isAbortedDownload(err)) toast(`Download failed: ${(err as Error).message}`, 'error')
  }
}

/** Whether a hub row is the effective default: the explicit settings pick,
 *  or (no pick) the hub-default-stamped entry. */
function isLlmDefault(e: CatalogEntry): boolean {
  const sel = llmSelected.value
  if (sel) return sel.model === e.name && sel.provider === (e.provider ?? 'default')
  return !!e.isDefault
}

/** Set-default toggle: clicking the active selection clears the override
 *  (inherit the hub default); clicking another entry selects it. */
async function setDefaultLlm(e: CatalogEntry): Promise<void> {
  const sel = llmSelected.value
  if (sel && sel.model === e.name && sel.provider === (e.provider ?? 'default')) {
    await saveLlm({ model: undefined })
    toast('Default language model reset to the hub default', 'ok')
    return
  }
  await saveLlm({
    model: { llmType: e.diffusionType, provider: e.provider ?? 'default', model: e.name }
  })
  toast(`Default language model set to ${e.name}`, 'ok')
}

// llama.cpp runtime status row (Install / Re-install + llm:progress).
const llmInstalling = ref(false)
async function installLlmRuntime(): Promise<void> {
  llmInstalling.value = true
  try {
    await settingsStore.installLlmRuntime()
    toast('LLM runtime installed', 'ok')
  } catch (err) {
    toast(`LLM runtime install failed: ${(err as Error).message}`, 'error')
  } finally {
    llmInstalling.value = false
  }
}

// ---------- Language Inference ----------
const llmHubDefault = computed(() => appStore.configs?.hub.repo?.llm?.default)
/** The hub `repo.llm.system_prompts` array (the curated family-aware
 *  defaults the per-family drafts inherit from when empty). */
const llmHubSystemPrompts = computed(
  () => appStore.configs?.hub.repo?.llm?.system_prompts ?? []
)
// The placeholder shows the hub's fallback system prompt: the `family:
// 'default'` entry WITHOUT a `for` (the plain enhance target) from the
// family-aware system_prompts array. This is now the `default` family draft
// (see `llmSystemPrompt` below) — used only when no family prompt is present.
const llmHubSystemPrompt = computed(
  () => matchDefaultSystemPrompt(llmHubSystemPrompts.value)?.role ?? ''
)

// ---------- Per-family system-prompt overrides ----------
// Drafts for `settings.llm.systemPrompts`, seeded once at setup from the
// saved settings (the dialog is v-if mounted, so setup re-runs on every
// open). The top "Default system prompt" textarea owns the
// `{ family: 'default', role }` entry via `llmSystemPrompt` below; the map
// never holds the `default` key, so the rebuild can never emit it twice.
interface LlmFamilyDraft {
  enhance: string
  lyrics: string
}
const llmFamilyDrafts = reactive<Record<string, LlmFamilyDraft>>({})
/** Entries the UI does not manage (array `family`, `default` + `for`,
 *  unknown `for` values) — preserved verbatim on every Save. */
const llmSystemPromptPassthrough: LlmSystemPromptEntry[] = []

/** Canonical hub `model_families` entry for a family name (normalized
 *  compare) — the re-keying target for hand-edited alternate spellings
 *  (e.g. `ace_step1_5` → hub `ace_step_1_5`). */
function canonicalLlmFamily(name: string): HubDiffusionModel | undefined {
  const want = normalizeLlmFamily(name)
  return (appStore.configs?.hub.model_families ?? []).find(
    (f) => normalizeLlmFamily(f.name) === want
  )
}

/** Seed the drafts from the saved `systemPrompts` (last entry wins on
 *  duplicate keys). Empty/non-string `role` entries are dropped. */
function seedLlmFamilyDrafts(): void {
  const saved = Array.isArray(settingsStore.settings.llm?.systemPrompts)
    ? settingsStore.settings.llm!.systemPrompts!
    : []
  for (const e of saved) {
    if (!e || typeof e.role !== 'string' || e.role.trim() === '') continue
    if (Array.isArray(e.family)) {
      // Hand-edited multi-family entry — not editable here; keep verbatim.
      llmSystemPromptPassthrough.push(e)
      continue
    }
    if (typeof e.family !== 'string' || e.family.trim() === '') continue
    if (normalizeLlmFamily(e.family) === 'default') {
      // Plain default entry feeds the top textarea (see llmSystemPrompt);
      // a default entry WITH `for` has no UI surface → passthrough.
      if (e.for !== undefined) llmSystemPromptPassthrough.push(e)
      continue
    }
    if (e.for !== undefined && e.for !== 'lyric_gen') {
      llmSystemPromptPassthrough.push(e)
      continue
    }
    const canonical = canonicalLlmFamily(e.family)
    const key = canonical?.name ?? e.family
    const draft = (llmFamilyDrafts[key] ??= { enhance: '', lyrics: '' })
    if (e.for === 'lyric_gen') draft.lyrics = e.role
    else draft.enhance = e.role
  }
}
seedLlmFamilyDrafts()

/** Lazily create the draft object for a family so `v-model` never binds
 *  to undefined for a family with no saved override. */
function llmFamilyDraft(family: string): LlmFamilyDraft {
  return (llmFamilyDrafts[family] ??= { enhance: '', lyrics: '' })
}
const selectedLlmFamily = ref('')
watch(selectedLlmFamily, (fam) => {
  if (fam) llmFamilyDraft(fam)
})

/** Dropdown options: all hub `model_families` in hub order, PLUS any extra
 *  family keys from the saved drafts that match no `model_families` entry
 *  (normalized compare, EXCLUDING `default`) — so overrides for families
 *  removed from a hub update stay visible and editable. */
const llmFamilyOptions = computed<HubDiffusionModel[]>(() => {
  const families = appStore.configs?.hub.model_families ?? []
  const seen = new Set(families.map((f) => normalizeLlmFamily(f.name)))
  const extras: HubDiffusionModel[] = []
  for (const key of Object.keys(llmFamilyDrafts)) {
    const norm = normalizeLlmFamily(key)
    if (norm === 'default' || seen.has(norm)) continue
    seen.add(norm)
    extras.push({ name: key, label: key, type: '' })
  }
  return [...families, ...extras]
})

const llmFamilyOptionCustom = (name: string): boolean => {
  const d = llmFamilyDrafts[name]
  return !!d && (d.enhance.trim() !== '' || d.lyrics.trim() !== '')
}

/** Whether the selected family shows the lyrics textarea — mirrors
 *  `isMusicMode` in ChatPanel (`type === 'text_to_music'`). */
const showLlmLyricsPrompt = computed(() => {
  if (!selectedLlmFamily.value) return false
  return llmFamilyOptions.value.find((f) => f.name === selectedLlmFamily.value)?.type === 'text_to_music'
})

/** The EFFECTIVE inherited prompt for an empty family textarea (the
 *  textarea VALUE is the user side; the transient legacy override window is
 *  intentionally ignored): hub family entry, else the live default draft
 *  when set (the resolver's steps 3→4→5), else the hub `default` entry. */
const llmFamilyHubPrompt = computed(() => {
  if (!selectedLlmFamily.value) return ''
  const hubEntries = llmHubSystemPrompts.value
  return (
    matchLlmSystemPrompt(hubEntries, selectedLlmFamily.value)?.role ??
    (llmSystemPrompt.value.trim() ? llmSystemPrompt.value : undefined) ??
    matchDefaultSystemPrompt(hubEntries)?.role ??
    'System prompt for this family'
  )
})
const llmFamilyHubLyrics = computed(() => {
  if (!selectedLlmFamily.value) return ''
  const hubEntries = llmHubSystemPrompts.value
  return (
    matchLlmSystemPrompt(hubEntries, selectedLlmFamily.value, 'lyric_gen')?.role ??
    (llmSystemPrompt.value.trim() ? llmSystemPrompt.value : undefined) ??
    matchDefaultSystemPrompt(hubEntries, 'lyric_gen')?.role ??
    'Lyrics system prompt for this family'
  )
})

/** Rebuild the `settings.llm.systemPrompts` array from the drafts: passthrough
 *  entries verbatim, then one `default` entry from the top textarea, then one
 *  entry per non-empty enhance/lyrics draft (empty roles are never saved —
 *  empty = inherit the hub default). */
function rebuildLlmSystemPrompts(): LlmSystemPromptEntry[] {
  const entries: LlmSystemPromptEntry[] = [...llmSystemPromptPassthrough]
  if (llmSystemPrompt.value.trim()) {
    entries.push({ family: 'default', role: llmSystemPrompt.value })
  }
  for (const [family, d] of Object.entries(llmFamilyDrafts)) {
    if (d.enhance.trim()) entries.push({ family, role: d.enhance })
    if (d.lyrics.trim()) entries.push({ family, for: 'lyric_gen', role: d.lyrics })
  }
  return entries
}

const LLM_CACHE_TYPES = ['f16', 'bf16', 'q8_0', 'q5_1', 'q4_0'] as const

/** The `default` family draft (the top textarea). Seeded from the saved
 *  `systemPrompts` `default` entry (no `for`), ELSE the legacy
 *  `settings.llm.systemPrompt`, ELSE '' — so an untouched legacy override
 *  still shows and migrates into the `default` entry on the next Save. */
const llmSystemPrompt = ref(
  matchDefaultSystemPrompt(
    Array.isArray(settingsStore.settings.llm?.systemPrompts)
      ? settingsStore.settings.llm!.systemPrompts!
      : []
  )?.role ??
    (typeof settingsStore.settings.llm?.systemPrompt === 'string'
      ? settingsStore.settings.llm.systemPrompt
      : '')
)

// Editable fields — empty string = inherit the hub default (only non-empty
// fields are written to settings.llm on Save). The dialog is v-if mounted, so
// seeding from the saved settings at setup time runs on every open.
const llmFlash = ref<string>(settingsStore.settings.llm?.flashAttention ?? '')
const llmKCache = ref<string>(settingsStore.settings.llm?.kCache ?? '')
const llmVCache = ref<string>(settingsStore.settings.llm?.vCache ?? '')
const str = (v: number | undefined): string => (typeof v === 'number' && Number.isFinite(v) ? String(v) : '')
const llmContextSize = ref(str(settingsStore.settings.llm?.contextSize))
const llmEvalBatch = ref(str(settingsStore.settings.llm?.evalBatchSize))
const llmChunkBatch = ref(str(settingsStore.settings.llm?.chunkBatchSize))
const llmTemp = ref(str(settingsStore.settings.llm?.temp))
const llmMinP = ref(str(settingsStore.settings.llm?.minP))
const llmTopP = ref(str(settingsStore.settings.llm?.topP))
const llmTopK = ref(str(settingsStore.settings.llm?.topK))
const llmRepeatPenalty = ref(str(settingsStore.settings.llm?.repeatPenalty))

function llmNum(s: string): number | undefined {
  const t = s.trim()
  if (!t) return undefined
  const n = Number(t)
  return Number.isFinite(n) ? n : undefined
}

/** Save the inference overrides: only non-empty fields are written (empty =
 *  inherit the hub default), merged into the FULL settings.llm object.
 *  `systemPrompts` is ALWAYS rebuilt from the drafts (empty array ≡ absent
 *  key, so clearing every override via Save works) and the legacy
 *  `systemPrompt` is unconditionally nulled — the migration and the
 *  clearing fix in one move (the value now lives in the rebuilt `default`
 *  entry). */
async function saveLlmInference(): Promise<void> {
  const patch: Partial<LlmSettings> = {}
  patch.systemPrompts = rebuildLlmSystemPrompts()
  patch.systemPrompt = null
  if (llmFlash.value === 'on' || llmFlash.value === 'off') patch.flashAttention = llmFlash.value
  if (llmKCache.value) patch.kCache = llmKCache.value
  if (llmVCache.value) patch.vCache = llmVCache.value
  const ctx = llmNum(llmContextSize.value)
  if (ctx !== undefined) patch.contextSize = Math.round(ctx)
  const eb = llmNum(llmEvalBatch.value)
  if (eb !== undefined) patch.evalBatchSize = Math.round(eb)
  const cb = llmNum(llmChunkBatch.value)
  if (cb !== undefined) patch.chunkBatchSize = Math.round(cb)
  const temp = llmNum(llmTemp.value)
  if (temp !== undefined) patch.temp = temp
  const minP = llmNum(llmMinP.value)
  if (minP !== undefined) patch.minP = minP
  const topP = llmNum(llmTopP.value)
  if (topP !== undefined) patch.topP = topP
  const topK = llmNum(llmTopK.value)
  if (topK !== undefined) patch.topK = Math.round(topK)
  const rp = llmNum(llmRepeatPenalty.value)
  if (rp !== undefined) patch.repeatPenalty = rp
  await saveLlm(patch)
  toast('Language inference settings saved', 'ok')
}

/** Clear the Default system prompt so the hub `default` entry applies again
 *  — both the legacy field and the `default` entry are gone in one click. */
async function resetLlmSystemPrompt(): Promise<void> {
  llmSystemPrompt.value = ''
  await saveLlm({ systemPrompt: null, systemPrompts: rebuildLlmSystemPrompts() })
  toast('System prompt reset to the hub default', 'ok')
}

/** Clear the selected family's drafts and persist immediately (the
 *  resetLlmSystemPrompt immediate-save pattern). `systemPrompt: null` keeps
 *  the migration uniform — otherwise an edited-but-unsaved default draft
 *  written into `systemPrompts` would stay shadowed by the un-nulled legacy
 *  field (step 2 beats step 4 in the resolver). */
async function resetLlmFamilyPrompts(): Promise<void> {
  const fam = selectedLlmFamily.value
  if (!fam) return
  llmFamilyDraft(fam).enhance = ''
  llmFamilyDraft(fam).lyrics = ''
  await saveLlm({ systemPrompt: null, systemPrompts: rebuildLlmSystemPrompts() })
  toast(`System prompt for ${fam} reset to the hub default`, 'ok')
}

onMounted(async () => {
  await settingsStore.listModels('diffusion')
  await settingsStore.listModels('encoder')
  await settingsStore.listModels('vae')
  await settingsStore.listModels('vision')
  await settingsStore.listModels('tokenizer')
  await settingsStore.listModels('audio_encoder')
  await settingsStore.listModels('audio_vae')
  await settingsStore.listModels('latent_upscaler')
  await settingsStore.listModels('pixel_upscaler')
  await settingsStore.listModels('llm')
  void settingsStore.loadLlmStatus()
  loadOverride()
})
</script> 

<template>
  <div class="dialog-backdrop" @click.self="emit('close')">
    <div class="dialog">
      <header class="dialog-header">
        <h2>Settings</h2>
        <button class="icon" title="Close" @click="emit('close')">×</button>
      </header>
      <div class="dialog-body">
        <nav class="dialog-nav">
          <div class="sidebar-search-wrap">
            <input
              ref="sidebarSearchInput"
              v-model="sidebarQuery"
              class="sidebar-search"
              type="text"
              placeholder="Search settings…"
              autocomplete="off"
              @keydown="onSidebarSearchKeydown"
            />
            <button
              v-if="sidebarQuery"
              class="sidebar-search-clear"
              type="button"
              title="Clear search"
              aria-label="Clear search"
              @click="clearSidebarSearch"
            >
              ×
            </button>
          </div>
          <button
            v-for="s in visibleSections"
            :key="s.id"
            :class="{ active: section === s.id }"
            :data-section-id="s.id"
            @click="section = s.id"
          >
            {{ s.label }}
          </button>
        </nav>

        <div class="dialog-content">
          <section v-if="section === 'about'">
            <div class="about-section">
              <img :src="logoWide" alt="Myriad Frame" class="about-logo" />
            </div>
            <h3>About</h3>
            <table class="kv">
              <tbody>
                <tr><td>Application</td><td>{{ appStore.about?.name ?? 'Myriad Frame' }}</td></tr>
                <tr><td>Version</td><td>{{ appStore.about?.version }}</td></tr>
                <tr><td>Platform</td><td>{{ appStore.about?.platform }}</td></tr>
                <tr v-if="platform">
                  <td>GPU</td>
                  <td>{{ platform.gpu }}<template v-if="platform.gpuDetail"> ({{ platform.gpuDetail }})</template></td>
                </tr>
                <tr>
                                  <td>Engine</td>
                                  <td class="mono">stable-diffusion.cpp</td>
                                  </tr>
                                  <tr><td>Home</td><td><a class="about-link" href="https://lemuelmc.github.io/myriad-frame/" target="_blank" rel="noopener noreferrer">https://lemuelmc.github.io/myriad-frame/</a></td></tr>
                                  </tbody>
                                  </table>
                                  <div class="about-footer">By: Lemuel Raganas</div>
                                  </section>
          <section v-if="section === 'release-notes'">
            <h3>Release Notes</h3>
            <div class="release-notes" v-html="releaseNotesHtml"></div>
          </section>
          <section v-if="section === 'models'">
            <div class="section-head">
              <h3>Diffusion models</h3>
              <div class="row">
                <button :disabled="hubChecking" @click="checkHubUpdates()">
                  {{ hubChecking ? 'Checking…' : 'Check' }}
                </button>
                <button :disabled="hubResetting" @click="resetHubConfig()">
                  {{ hubResetting ? 'Resetting…' : 'Reset' }}
                </button>
                <button :disabled="appStore.catalogScanning" @click="refreshHub()">
                  {{ appStore.catalogScanning ? 'Scanning…' : 'Refresh hub' }}
                </button>
              </div>
            </div>
            <p v-if="appStore.catalogScanning" class="muted">{{ appStore.catalogMessage || 'Scanning model hub…' }}</p>
            <div v-if="appStore.catalogScanning" class="progress indeterminate">
              <div class="progress-fill"></div>
            </div>

            <input
              v-model="modelQuery"
              class="model-search"
              type="text"
              placeholder="Filter models — space, '-' and '_' are equivalent"
            />

            <h4>Installed</h4>
            <ul class="file-list">
              <li v-for="f in filteredModelFiles" :key="rowKey(f)" class="dl-item">
                <div class="dl-item-top">
                  <span class="mono">{{ f.name }}</span>
                  <span class="faint">{{ fmtBytes(f.size) }}</span>
                  <button
                    class="icon"
                    title="Download dependencies (VAE, text encoder, vision)"
                    @click="downloadDependencies(f)"
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                      <path d="M12 3v12m0 0 4-4m-4 4-4-4M5 21h14" />
                    </svg>
                  </button>
                  <button class="icon danger" title="Delete" @click="removeModel(f)">
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                      <path d="M3 6h18M8 6V4h8v2m-9 0 1 14h8l1-14" />
                    </svg>
                  </button>
                </div>
                <div v-if="rowContext(f)" class="dl-item-desc">{{ rowContext(f) }}</div>
                <div v-if="installedDesc(f.name)" class="dl-item-desc">{{ installedDesc(f.name) }}</div>
              </li>
              <li v-if="!modelFiles.length" class="muted">No models downloaded yet.</li>
              <li v-else-if="!filteredModelFiles.length" class="muted">No installed models match "{{ modelQuery }}"</li>
            </ul> 

            <div v-if="depDownloads.length" class="dep-dl">
              <DownloadProgress
                v-for="d in depDownloads"
                :key="d.key"
                class="grow"
                :label="`Downloading dependency · ${d.label}`"
                :downloaded-bytes="d.state.downloadedBytes"
                :total-bytes="d.state.totalBytes"
              />
            </div> 

            <h4>Available from hub</h4>
            <div v-for="[provider, entries] in filteredProviderGroups" :key="provider" class="provider-group">
              <h5>{{ provider }}</h5>
              <ul class="file-list">
                <li v-for="e in entries" :key="e.id" class="dl-item">
                  <div class="dl-item-top">
                    <span class="mono">{{ e.name }}</span>
                    <span v-if="e.quant" class="quant-tag">{{ e.quant }}</span>
                    <span
                      v-for="tag in familyTags(e.diffusionType)"
                      :key="tag"
                      class="family-tag"
                    >{{ tag }}</span>
                    <span
                      v-if="accessBadge(e)"
                      class="auth-tag"
                      :title="accessTitle(e)"
                    >{{ accessBadge(e) }}</span>
                    <span
                      v-else-if="e.source === 'civitai'"
                      class="auth-tag"
                      title="Downloads from CivitAI — requires a CivitAI API token (Settings → Tokens)"
                    >Auth</span>
                    <span v-if="e.size" class="faint">{{ fmtBytes(e.size) }}</span>
                    <template v-if="installedNames.has(baseName(e.name))">
                      <span class="ok-tag">installed</span>
                      <button
                        class="icon"
                        title="Force redownload"
                        :disabled="!!dlState(e)"
                        @click="redownloadEntry(e)"
                      >
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                          <path d="M21 2v6h-6M3 22v-6h6" />
                          <path d="M21 13A9 9 0 0 0 5.2 7.2M3 11a9 9 0 0 0 15.8 5.8" />
                        </svg>
                      </button>
                    </template>
                    <template v-else>
                      <button
                        v-if="dlState(e)"
                        class="dl-btn"
                        disabled
                        :title="`${dlState(e)!.downloadedBytes} / ${dlState(e)!.totalBytes} downloaded`"
                      >
                        Downloading…
                      </button>
                      <button v-else class="dl-btn" @click="downloadEntry(e)">Download</button>
                    </template>
                  </div>
                  <div v-if="e.description" class="dl-item-desc">{{ e.description }}</div>
                  <DownloadProgress
                    v-if="dlState(e)"
                    class="grow"
                    :downloaded-bytes="dlState(e)!.downloadedBytes"
                    :total-bytes="dlState(e)!.totalBytes"
                  />
                </li>
              </ul>
            </div>
            <p v-if="!diffusionEntries.length" class="muted">
              No diffusion models in the catalog. Use "Refresh hub" to scan the repositories.
            </p>
            <p v-else-if="!filteredProviderGroups.length" class="muted">
              No models match "{{ modelQuery }}"
            </p>
          </section> 
          <section v-if="section === 'vae'">
            <h3>VAE</h3>
            <label class="muted">Diffusion type</label>
            <select v-model="vaeType">
              <option v-for="t in diffusionTypes" :key="t" :value="t">{{ t }}</option>
            </select>
            <p class="muted">
              Browse the VAEs available for {{ vaeType }}, download the ones you want, and set the default. The default VAE is used in the chat composer unless you pick a different one.
            </p>
            <input
              v-model="vaeQuery"
              class="model-search"
              type="text"
              placeholder="Filter VAE — space, '-' and '_' are equivalent"
            />
            <h4>Installed</h4>
            <ul class="file-list">
              <li v-for="f in vaeFiles" :key="rowKey(f)">
                <span class="mono">{{ f.name }}</span>
                <span class="faint">{{ fmtBytes(f.size) }}</span>
                <button class="icon danger" title="Delete" @click="removeVae(f)">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M3 6h18M8 6V4h8v2m-9 0 1 14h8l1-14" />
                  </svg>
                </button>
              </li>
              <li v-if="!vaeFiles.length" class="muted">No VAEs downloaded yet.</li>
            </ul>

            <h4>Available from hub</h4>
            <ul class="file-list">
              <li v-for="e in filteredVaeEntries" :key="e.id" class="dl-item">
                <div class="dl-item-top">
                  <span class="mono">{{ e.name }}</span>
                  <span v-if="e.size" class="faint">{{ fmtBytes(e.size) }}</span>
                  <template v-if="vaeInstalledNames.has(baseName(e.name))">
                    <span class="ok-tag">installed</span>
                    <button
                      class="icon"
                      title="Force redownload"
                      :disabled="!!vaeDlState(e)"
                      @click="redownloadVae(e)"
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M21 2v6h-6M3 22v-6h6" />
                        <path d="M21 13A9 9 0 0 0 5.2 7.2M3 11a9 9 0 0 0 15.8 5.8" />
                      </svg>
                    </button>
                  </template>
                  <template v-else>
                    <button
                      v-if="vaeDlState(e)"
                      class="dl-btn"
                      disabled
                      :title="`${vaeDlState(e)!.downloadedBytes} / ${vaeDlState(e)!.totalBytes} downloaded`"
                    >
                      Downloading…
                    </button>
                    <button v-else class="dl-btn" @click="downloadVae(e)">Download</button>
                  </template>
                  <button
                    class="set-default"
                    :class="{ active: defaultVae === e.name }"
                    @click="setDefaultVae(e.name)"
                  >
                    {{ defaultVae === e.name ? 'Default' : 'Set default' }}
                  </button>
                </div>
                <DownloadProgress
                  v-if="vaeDlState(e)"
                  class="grow"
                  :downloaded-bytes="vaeDlState(e)!.downloadedBytes"
                  :total-bytes="vaeDlState(e)!.totalBytes"
                />
              </li>
              <li v-if="!vaeEntries.length" class="muted">No VAE entries for this diffusion type.</li>
              <li v-else-if="!filteredVaeEntries.length" class="muted">No VAE entries match "{{ vaeQuery }}"</li>
            </ul>
          </section> 
          <section v-if="section === 'encoder'">
            <div class="section-head">
              <h3>Text Encoder</h3>
              <button :disabled="appStore.catalogScanning" @click="refreshHub()">
                {{ appStore.catalogScanning ? 'Scanning…' : 'Refresh hub' }}
              </button>
            </div>
            <p v-if="appStore.catalogScanning" class="muted">{{ appStore.catalogMessage || 'Scanning model hub…' }}</p>
            <div v-if="appStore.catalogScanning" class="progress indeterminate">
              <div class="progress-fill"></div>
            </div>

            <label class="muted">Diffusion type</label>
            <select v-model="encoderType">
              <option v-for="t in diffusionTypes" :key="t" :value="t">{{ t }}</option>
            </select> 

            <input
              v-model="encoderQuery"
              class="model-search"
              type="text"
              placeholder="Filter text encoders — space, '-' and '_' are equivalent"
            />

            <h4>Installed</h4>
            <ul class="file-list">
              <li v-for="f in filteredEncoderFiles" :key="rowKey(f)">
                <span class="mono">{{ f.name }}</span>
                <span class="faint">{{ fmtBytes(f.size) }}</span>
                <span v-if="rowContext(f)" class="faint">{{ rowContext(f) }}</span>
                <DownloadProgress
                  v-if="installedDlState('encoder', f.name)"
                  class="grow"
                  :downloaded-bytes="installedDlState('encoder', f.name)!.downloadedBytes"
                  :total-bytes="installedDlState('encoder', f.name)!.totalBytes"
                />
                <button class="icon danger" title="Delete" @click="removeEncoder(f)">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M3 6h18M8 6V4h8v2m-9 0 1 14h8l1-14" />
                  </svg>
                </button>
              </li>
              <li v-if="!encoderFiles.length" class="muted">No text encoders downloaded yet.</li>
              <li v-else-if="!filteredEncoderFiles.length" class="muted">No installed text encoders match "{{ encoderQuery }}"</li>
            </ul> 

            <h4>Available from hub</h4>
            <p v-if="encoderIsBundle" class="muted">
              Bundle — the text encoders for this diffusion type download together as one set
              (no per-file default). If the list is empty, refresh the hub to populate it.
            </p>
            <ul class="file-list">
              <li v-for="e in filteredEncoderEntries" :key="e.id" class="dl-item">
                <div class="dl-item-top">
                  <span class="mono">{{ e.name }}</span>
                  <span v-if="e.quant" class="quant-tag">{{ e.quant }}</span>
                  <span v-if="e.size" class="faint">{{ fmtBytes(e.size) }}</span>
                  <template v-if="encoderInstalledNames.has(baseName(e.name))">
                    <span class="ok-tag">installed</span>
                    <button
                      class="icon"
                      title="Force redownload"
                      :disabled="!!encoderDlState(e)"
                      @click="redownloadEncoder(e)"
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M21 2v6h-6M3 22v-6h6" />
                        <path d="M21 13A9 9 0 0 0 5.2 7.2M3 11a9 9 0 0 0 15.8 5.8" />
                      </svg>
                    </button>
                  </template>
                  <template v-else>
                    <button
                      v-if="encoderDlState(e)"
                      class="dl-btn"
                      disabled
                      :title="`${encoderDlState(e)!.downloadedBytes} / ${encoderDlState(e)!.totalBytes} downloaded`"
                    >
                      Downloading…
                    </button>
                    <button v-else class="dl-btn" @click="downloadEncoder(e)">Download</button>
                  </template>
                  <button
                    v-if="!encoderIsBundle"
                    class="set-default"
                    :class="{ active: defaultEncoder === e.name }"
                    @click="setDefaultEncoder(e.name)"
                  >
                    {{ defaultEncoder === e.name ? 'Default' : 'Set default' }}
                  </button>
                </div>
                <DownloadProgress
                  v-if="encoderDlState(e)"
                  class="grow"
                  :downloaded-bytes="encoderDlState(e)!.downloadedBytes"
                  :total-bytes="encoderDlState(e)!.totalBytes"
                />
              </li>
              <li v-if="!encoderEntries.length" class="muted">No text encoder entries for this diffusion type.</li>
              <li v-else-if="!filteredEncoderEntries.length" class="muted">No text encoders match "{{ encoderQuery }}"</li>
            </ul>
          </section> 
          <section v-if="section === 'vision' && visionHasEntries()">
            <div class="section-head">
              <h3>Vision (mmproj)</h3>
              <button :disabled="appStore.catalogScanning" @click="refreshHub()">
                {{ appStore.catalogScanning ? 'Scanning…' : 'Refresh hub' }}
              </button>
            </div>
            <p v-if="appStore.catalogScanning" class="muted">{{ appStore.catalogMessage || 'Scanning model hub…' }}</p>
            <div v-if="appStore.catalogScanning" class="progress indeterminate">
              <div class="progress-fill"></div>
            </div>

            <p class="muted">
              The vision (mmproj) model bridges the diffusion transformer to the text encoder. Only present for
              diffusion types that declare a vision dependency.
            </p> 

            <label class="muted">Diffusion type</label>
            <select v-model="visionType">
              <option v-for="t in diffusionTypes" :key="t" :value="t">{{ t }}</option>
            </select> 

            <input
              v-model="visionQuery"
              class="model-search"
              type="text"
              placeholder="Filter vision models — space, '-' and '_' are equivalent"
            />

            <h4>Installed</h4>
            <ul class="file-list">
              <li v-for="f in filteredVisionFiles" :key="rowKey(f)">
                <span class="mono">{{ f.name }}</span>
                <span class="faint">{{ fmtBytes(f.size) }}</span>
                <span v-if="rowContext(f)" class="faint">{{ rowContext(f) }}</span>
                <DownloadProgress
                  v-if="installedDlState('vision', f.name)"
                  class="grow"
                  :downloaded-bytes="installedDlState('vision', f.name)!.downloadedBytes"
                  :total-bytes="installedDlState('vision', f.name)!.totalBytes"
                />
                <button class="icon danger" title="Delete" @click="removeVision(f)">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M3 6h18M8 6V4h8v2m-9 0 1 14h8l1-14" />
                  </svg>
                </button>
              </li>
              <li v-if="!visionFiles.length" class="muted">No vision models downloaded yet.</li>
              <li v-else-if="!filteredVisionFiles.length" class="muted">No installed vision models match "{{ visionQuery }}"</li>
            </ul> 

            <h4>Available from hub</h4>
            <ul class="file-list">
              <li v-for="e in filteredVisionEntries" :key="e.id" class="dl-item">
                <div class="dl-item-top">
                  <span class="mono">{{ e.name }}</span>
                  <span v-if="e.quant" class="quant-tag">{{ e.quant }}</span>
                  <span v-if="e.size" class="faint">{{ fmtBytes(e.size) }}</span>
                  <template v-if="visionInstalledNames.has(baseName(e.name))">
                    <span class="ok-tag">installed</span>
                    <button
                      class="icon"
                      title="Force redownload"
                      :disabled="!!visionDlState(e)"
                      @click="redownloadVision(e)"
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M21 2v6h-6M3 22v-6h6" />
                        <path d="M21 13A9 9 0 0 0 5.2 7.2M3 11a9 9 0 0 0 15.8 5.8" />
                      </svg>
                    </button>
                  </template>
                  <template v-else>
                    <button
                      v-if="visionDlState(e)"
                      class="dl-btn"
                      disabled
                      :title="`${visionDlState(e)!.downloadedBytes} / ${visionDlState(e)!.totalBytes} downloaded`"
                    >
                      Downloading…
                    </button>
                    <button v-else class="dl-btn" @click="downloadVision(e)">Download</button>
                  </template>
                  <button
                    class="set-default"
                    :class="{ active: defaultVision === e.name }"
                    @click="setDefaultVision(e.name)"
                  >
                    {{ defaultVision === e.name ? 'Default' : 'Set default' }}
                  </button>
                </div>
                <DownloadProgress
                  v-if="visionDlState(e)"
                  class="grow"
                  :downloaded-bytes="visionDlState(e)!.downloadedBytes"
                  :total-bytes="visionDlState(e)!.totalBytes"
                />
              </li>
              <li v-if="!visionEntries.length" class="muted">No vision entries for this diffusion type.</li>
              <li v-else-if="!filteredVisionEntries.length" class="muted">No vision models match "{{ visionQuery }}"</li>
            </ul>
          </section>
          <section v-if="section === 'tokenizer' && tokenizerHasEntries()">
            <div class="section-head">
              <h3>Tokenizer</h3>
              <button :disabled="appStore.catalogScanning" @click="refreshHub()">
                {{ appStore.catalogScanning ? 'Scanning…' : 'Refresh hub' }}
              </button>
            </div>
            <p v-if="appStore.catalogScanning" class="muted">{{ appStore.catalogMessage || 'Scanning model hub…' }}</p>
            <div v-if="appStore.catalogScanning" class="progress indeterminate">
              <div class="progress-fill"></div>
            </div>

            <p class="muted">
              The tokenizer (tokenizer.json) converts prompts into model tokens. Only present for
              diffusion types that declare a tokenizer dependency.
            </p>

            <label class="muted">Diffusion type</label>
            <select v-model="tokenizerType">
              <option v-for="t in diffusionTypes" :key="t" :value="t">{{ t }}</option>
            </select>

            <input
              v-model="tokenizerQuery"
              class="model-search"
              type="text"
              placeholder="Filter tokenizers — space, '-' and '_' are equivalent"
            />

            <h4>Installed</h4>
            <ul class="file-list">
              <li v-for="f in filteredTokenizerFiles" :key="rowKey(f)">
                <span class="mono">{{ f.name }}</span>
                <span class="faint">{{ fmtBytes(f.size) }}</span>
                <span v-if="rowContext(f)" class="faint">{{ rowContext(f) }}</span>
                <DownloadProgress
                  v-if="installedDlState('tokenizer', f.name)"
                  class="grow"
                  :downloaded-bytes="installedDlState('tokenizer', f.name)!.downloadedBytes"
                  :total-bytes="installedDlState('tokenizer', f.name)!.totalBytes"
                />
                <button class="icon danger" title="Delete" @click="removeTokenizer(f)">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M3 6h18M8 6V4h8v2m-9 0 1 14h8l1-14" />
                  </svg>
                </button>
              </li>
              <li v-if="!tokenizerFiles.length" class="muted">No tokenizers downloaded yet.</li>
              <li v-else-if="!filteredTokenizerFiles.length" class="muted">No installed tokenizers match "{{ tokenizerQuery }}"</li>
            </ul>

            <h4>Available from hub</h4>
            <ul class="file-list">
              <li v-for="e in filteredTokenizerEntries" :key="e.id" class="dl-item">
                <div class="dl-item-top">
                  <span class="mono">{{ e.name }}</span>
                  <span v-if="e.size" class="faint">{{ fmtBytes(e.size) }}</span>
                  <template v-if="tokenizerInstalledNames.has(baseName(e.name))">
                    <span class="ok-tag">installed</span>
                    <button
                      class="icon"
                      title="Force redownload"
                      :disabled="!!tokenizerDlState(e)"
                      @click="redownloadTokenizer(e)"
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M21 2v6h-6M3 22v-6h6" />
                        <path d="M21 13A9 9 0 0 0 5.2 7.2M3 11a9 9 0 0 0 15.8 5.8" />
                      </svg>
                    </button>
                  </template>
                  <template v-else>
                    <button
                      v-if="tokenizerDlState(e)"
                      class="dl-btn"
                      disabled
                      :title="`${tokenizerDlState(e)!.downloadedBytes} / ${tokenizerDlState(e)!.totalBytes} downloaded`"
                    >
                      Downloading…
                    </button>
                    <button v-else class="dl-btn" @click="downloadTokenizer(e)">Download</button>
                  </template>
                  <button
                    class="set-default"
                    :class="{ active: defaultTokenizer === e.name }"
                    @click="setDefaultTokenizer(e.name)"
                  >
                    {{ defaultTokenizer === e.name ? 'Default' : 'Set default' }}
                  </button>
                </div>
                <DownloadProgress
                  v-if="tokenizerDlState(e)"
                  class="grow"
                  :downloaded-bytes="tokenizerDlState(e)!.downloadedBytes"
                  :total-bytes="tokenizerDlState(e)!.totalBytes"
                />
              </li>
              <li v-if="!tokenizerEntries.length" class="muted">No tokenizer entries for this diffusion type.</li>
              <li v-else-if="!filteredTokenizerEntries.length" class="muted">No tokenizers match "{{ tokenizerQuery }}"</li>
            </ul>
          </section>
          <section v-if="section === 'audio_encoder' && audioEncoderHasEntries()">
            <div class="section-head">
              <h3>Audio Encoder</h3>
              <button :disabled="appStore.catalogScanning" @click="refreshHub()">
                {{ appStore.catalogScanning ? 'Scanning…' : 'Refresh hub' }}
              </button>
            </div>
            <p v-if="appStore.catalogScanning" class="muted">{{ appStore.catalogMessage || 'Scanning model hub…' }}</p>
            <div v-if="appStore.catalogScanning" class="progress indeterminate">
              <div class="progress-fill"></div>
            </div>

            <p class="muted">
              The wav2vec2 audio encoder drives Wan2.2 S2V (speech-to-video). Only present for
              diffusion types that require an audio encoder.
            </p>

            <label class="muted">Diffusion type</label>
            <select v-model="audioEncoderType">
              <option v-for="t in diffusionTypes" :key="t" :value="t">{{ t }}</option>
            </select>

            <h4>Installed</h4>
            <ul class="file-list">
              <li v-for="f in audioEncoderFiles" :key="rowKey(f)">
                <span class="mono">{{ f.name }}</span>
                <span class="faint">{{ fmtBytes(f.size) }}</span>
                <span v-if="rowContext(f)" class="faint">{{ rowContext(f) }}</span>
                <button class="icon danger" title="Delete" @click="removeAudioEncoder(f)">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M3 6h18M8 6V4h8v2m-9 0 1 14h8l1-14" />
                  </svg>
                </button>
              </li>
              <li v-if="!audioEncoderFiles.length" class="muted">No audio encoders downloaded yet.</li>
            </ul>

            <h4>Available from hub</h4>
            <ul class="file-list">
              <li v-for="e in audioEncoderEntries" :key="e.id" class="dl-item">
                <div class="dl-item-top">
                  <span class="mono">{{ e.name }}</span>
                  <span v-if="e.size" class="faint">{{ fmtBytes(e.size) }}</span>
                  <template v-if="audioEncoderInstalledNames.has(baseName(e.name))">
                    <span class="ok-tag">installed</span>
                    <button
                      class="icon"
                      title="Force redownload"
                      :disabled="!!audioEncoderDlState(e)"
                      @click="redownloadAudioEncoder(e)"
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M21 2v6h-6M3 22v-6h6" />
                        <path d="M21 13A9 9 0 0 0 5.2 7.2M3 11a9 9 0 0 0 15.8 5.8" />
                      </svg>
                    </button>
                  </template>
                  <template v-else>
                    <button
                      v-if="audioEncoderDlState(e)"
                      class="dl-btn"
                      disabled
                      :title="`${audioEncoderDlState(e)!.downloadedBytes} / ${audioEncoderDlState(e)!.totalBytes} downloaded`"
                    >
                      Downloading…
                    </button>
                    <button v-else class="dl-btn" @click="downloadAudioEncoder(e)">Download</button>
                  </template>
                  <button
                    class="set-default"
                    :class="{ active: defaultAudioEncoder === e.name }"
                    @click="setDefaultAudioEncoder(e.name)"
                  >
                    {{ defaultAudioEncoder === e.name ? 'Default' : 'Set default' }}
                  </button>
                </div>
                <DownloadProgress
                  v-if="audioEncoderDlState(e)"
                  class="grow"
                  :downloaded-bytes="audioEncoderDlState(e)!.downloadedBytes"
                  :total-bytes="audioEncoderDlState(e)!.totalBytes"
                />
              </li>
              <li v-if="!audioEncoderEntries.length" class="muted">No audio encoder entries for this diffusion type.</li>
            </ul>
          </section>
          <section v-if="section === 'audio_vae' && audioVaeHasEntries()">
            <div class="section-head">
              <h3>Audio VAE</h3>
              <button :disabled="appStore.catalogScanning" @click="refreshHub()">
                {{ appStore.catalogScanning ? 'Scanning…' : 'Refresh hub' }}
              </button>
            </div>
            <p v-if="appStore.catalogScanning" class="muted">{{ appStore.catalogMessage || 'Scanning model hub…' }}</p>
            <div v-if="appStore.catalogScanning" class="progress indeterminate">
              <div class="progress-fill"></div>
            </div>

            <p class="muted">
              The audio VAE decodes the generated audio track (LTX 2.5 generates video WITH sound).
              Only present for diffusion types that declare an audio VAE.
            </p>

            <label class="muted">Diffusion type</label>
            <select v-model="audioVaeType">
              <option v-for="t in diffusionTypes" :key="t" :value="t">{{ t }}</option>
            </select>

            <h4>Installed</h4>
            <ul class="file-list">
              <li v-for="f in audioVaeFiles" :key="rowKey(f)">
                <span class="mono">{{ f.name }}</span>
                <span class="faint">{{ fmtBytes(f.size) }}</span>
                <span v-if="rowContext(f)" class="faint">{{ rowContext(f) }}</span>
                <button class="icon danger" title="Delete" @click="removeAudioVae(f)">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M3 6h18M8 6V4h8v2m-9 0 1 14h8l1-14" />
                  </svg>
                </button>
              </li>
              <li v-if="!audioVaeFiles.length" class="muted">No audio VAEs downloaded yet.</li>
            </ul>

            <h4>Available from hub</h4>
            <ul class="file-list">
              <li v-for="e in audioVaeEntries" :key="e.id" class="dl-item">
                <div class="dl-item-top">
                  <span class="mono">{{ e.name }}</span>
                  <span v-if="e.size" class="faint">{{ fmtBytes(e.size) }}</span>
                  <template v-if="audioVaeInstalledNames.has(baseName(e.name))">
                    <span class="ok-tag">installed</span>
                    <button
                      class="icon"
                      title="Force redownload"
                      :disabled="!!audioVaeDlState(e)"
                      @click="redownloadAudioVae(e)"
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M21 2v6h-6M3 22v-6h6" />
                        <path d="M21 13A9 9 0 0 0 5.2 7.2M3 11a9 9 0 0 0 15.8 5.8" />
                      </svg>
                    </button>
                  </template>
                  <template v-else>
                    <button
                      v-if="audioVaeDlState(e)"
                      class="dl-btn"
                      disabled
                      :title="`${audioVaeDlState(e)!.downloadedBytes} / ${audioVaeDlState(e)!.totalBytes} downloaded`"
                    >
                      Downloading…
                    </button>
                    <button v-else class="dl-btn" @click="downloadAudioVae(e)">Download</button>
                  </template>
                  <button
                    class="set-default"
                    :class="{ active: defaultAudioVae === e.name }"
                    @click="setDefaultAudioVae(e.name)"
                  >
                    {{ defaultAudioVae === e.name ? 'Default' : 'Set default' }}
                  </button>
                </div>
                <DownloadProgress
                  v-if="audioVaeDlState(e)"
                  class="grow"
                  :downloaded-bytes="audioVaeDlState(e)!.downloadedBytes"
                  :total-bytes="audioVaeDlState(e)!.totalBytes"
                />
              </li>
              <li v-if="!audioVaeEntries.length" class="muted">No audio VAE entries for this diffusion type.</li>
            </ul>
          </section>
          <section v-if="section === 'latent_upscaler' && latentUpscalerHasEntries()">
            <div class="section-head">
              <h3>Latent Upscaler</h3>
              <button :disabled="appStore.catalogScanning" @click="refreshHub()">
                {{ appStore.catalogScanning ? 'Scanning…' : 'Refresh hub' }}
              </button>
            </div>
            <p v-if="appStore.catalogScanning" class="muted">{{ appStore.catalogMessage || 'Scanning model hub…' }}</p>
            <div v-if="appStore.catalogScanning" class="progress indeterminate">
              <div class="progress-fill"></div>
            </div>

            <p class="muted">
              The latent upscaler drives the highres fix second pass (LTX 2.5 spatial latent
              upscale — with Upscale ticked the output is 2× the selected resolution).
            </p>

            <label class="muted">Diffusion type</label>
            <select v-model="latentUpscalerType">
              <option v-for="t in diffusionTypes" :key="t" :value="t">{{ t }}</option>
            </select>

            <h4>Installed</h4>
            <ul class="file-list">
              <li v-for="f in latentUpscalerFiles" :key="rowKey(f)">
                <span class="mono">{{ f.name }}</span>
                <span class="faint">{{ fmtBytes(f.size) }}</span>
                <span v-if="rowContext(f)" class="faint">{{ rowContext(f) }}</span>
                <button class="icon danger" title="Delete" @click="removeLatentUpscaler(f)">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M3 6h18M8 6V4h8v2m-9 0 1 14h8l1-14" />
                  </svg>
                </button>
              </li>
              <li v-if="!latentUpscalerFiles.length" class="muted">No latent upscalers downloaded yet.</li>
            </ul>

            <h4>Available from hub</h4>
            <ul class="file-list">
              <li v-for="e in latentUpscalerEntries" :key="e.id" class="dl-item">
                <div class="dl-item-top">
                  <span class="mono">{{ e.name }}</span>
                  <span v-if="e.size" class="faint">{{ fmtBytes(e.size) }}</span>
                  <template v-if="latentUpscalerInstalledNames.has(baseName(e.name))">
                    <span class="ok-tag">installed</span>
                    <button
                      class="icon"
                      title="Force redownload"
                      :disabled="!!latentUpscalerDlState(e)"
                      @click="redownloadLatentUpscaler(e)"
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M21 2v6h-6M3 22v-6h6" />
                        <path d="M21 13A9 9 0 0 0 5.2 7.2M3 11a9 9 0 0 0 15.8 5.8" />
                      </svg>
                    </button>
                  </template>
                  <template v-else>
                    <button
                      v-if="latentUpscalerDlState(e)"
                      class="dl-btn"
                      disabled
                      :title="`${latentUpscalerDlState(e)!.downloadedBytes} / ${latentUpscalerDlState(e)!.totalBytes} downloaded`"
                    >
                      Downloading…
                    </button>
                    <button v-else class="dl-btn" @click="downloadLatentUpscaler(e)">Download</button>
                  </template>
                  <button
                    class="set-default"
                    :class="{ active: defaultLatentUpscaler === e.name }"
                    @click="setDefaultLatentUpscaler(e.name)"
                  >
                    {{ defaultLatentUpscaler === e.name ? 'Default' : 'Set default' }}
                  </button>
                </div>
                <DownloadProgress
                  v-if="latentUpscalerDlState(e)"
                  class="grow"
                  :downloaded-bytes="latentUpscalerDlState(e)!.downloadedBytes"
                  :total-bytes="latentUpscalerDlState(e)!.totalBytes"
                />
              </li>
              <li v-if="!latentUpscalerEntries.length" class="muted">No latent upscaler entries for this diffusion type.</li>
            </ul>
          </section>
          <section v-if="section === 'lora'">
            <LoraBrowser />
          </section>
          <section v-if="section === 'adetailer'">
            <div class="section-head">
              <h3>ADetailer</h3>
              <button :disabled="appStore.catalogScanning" @click="refreshHub()">
                {{ appStore.catalogScanning ? 'Scanning…' : 'Refresh hub' }}
              </button>
            </div>
            <p v-if="appStore.catalogScanning" class="muted">{{ appStore.catalogMessage || 'Scanning model hub…' }}</p>
            <div v-if="appStore.catalogScanning" class="progress indeterminate">
              <div class="progress-fill"></div>
            </div>

            <p class="muted">
              YOLOv8 object detector models for ADetailer — runs a detail pass on detected
              objects after image generation. The hub default downloads automatically on
              first launch.
            </p>

            <h4>Installed</h4>
            <ul class="file-list">
              <li v-for="f in adetailerFiles" :key="rowKey(f)">
                <span class="mono">{{ f.name }}</span>
                <span class="faint">{{ fmtBytes(f.size) }}</span>
                <span v-if="rowContext(f)" class="faint">{{ rowContext(f) }}</span>
                <button class="icon danger" title="Delete" @click="removeAdetailer(f)">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M3 6h18M8 6V4h8v2m-9 0 1 14h8l1-14" />
                  </svg>
                </button>
              </li>
              <li v-if="!adetailerFiles.length" class="muted">No ADetailer models downloaded yet.</li>
            </ul>

            <h4>Available from hub</h4>
            <ul class="file-list">
              <li v-for="e in adetailerEntries" :key="e.id" class="dl-item">
                <div class="dl-item-top">
                  <span class="mono">{{ e.name }}</span>
                  <span v-if="e.size" class="faint">{{ fmtBytes(e.size) }}</span>
                  <span v-if="e.isDefault" class="tag default-tag">Default</span>
                  <template v-if="adetailerInstalledNames.has(baseName(e.name))">
                    <span class="ok-tag">installed</span>
                    <button class="set-default" :class="{ active: defaultAdetailer === e.name }"
                            @click="setDefaultAdetailer(e.name)">
                      {{ defaultAdetailer === e.name ? 'Default' : 'Set default' }}
                    </button>
                    <button class="icon" title="Force redownload" :disabled="!!adetailerDlState(e)" @click="redownloadAdetailer(e)">
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M21 2v6h-6M3 22v-6h6" />
                        <path d="M21 13A9 9 0 0 0 5.2 7.2M3 11a9 9 0 0 0 15.8 5.8" />
                      </svg>
                    </button>
                  </template>
                  <template v-else>
                    <button v-if="adetailerDlState(e)" class="dl-btn" disabled>Downloading…</button>
                    <button v-else class="dl-btn" @click="downloadAdetailer(e)">Download</button>
                  </template>
                </div>
                <DownloadProgress
                  v-if="adetailerDlState(e)"
                  class="grow"
                  :downloaded-bytes="adetailerDlState(e)!.downloadedBytes"
                  :total-bytes="adetailerDlState(e)!.totalBytes"
                />
              </li>
              <li v-if="!adetailerEntries.length" class="muted">No ADetailer entries available.</li>
            </ul>
          </section>
          <section v-if="section === 'llm_models'">
            <div class="section-head">
              <h3>Language Models</h3>
              <button :disabled="appStore.catalogScanning" @click="refreshHub()">
                {{ appStore.catalogScanning ? 'Scanning…' : 'Refresh hub' }}
              </button>
            </div>
            <p v-if="appStore.catalogScanning" class="muted">{{ appStore.catalogMessage || 'Scanning model hub…' }}</p>
            <div v-if="appStore.catalogScanning" class="progress indeterminate">
              <div class="progress-fill"></div>
            </div>

            <h4>llama.cpp runtime</h4>
            <p class="muted">
              The Enhance button rewrites your prompt through a local language model. The runtime
              downloads once per machine{{ settingsStore.llmStatus?.platformKey ? ` (${settingsStore.llmStatus.platformKey})` : '' }}.
            </p>
            <div class="dl-item-top">
              <span class="mono">{{ settingsStore.llmStatus?.version ?? '—' }}</span>
              <span v-if="settingsStore.llmStatus?.installed" class="ok-tag">installed</span>
              <span v-else-if="!settingsStore.llmStatus?.platformKey" class="faint">no runtime for this platform</span>
              <span v-else class="faint">not installed</span>
              <button
                v-if="settingsStore.llmStatus?.platformKey"
                class="dl-btn"
                :disabled="llmInstalling"
                @click="installLlmRuntime()"
              >
                {{ llmInstalling ? 'Installing…' : settingsStore.llmStatus?.installed ? 'Re-install' : 'Install' }}
              </button>
            </div>
            <DownloadProgress
              v-if="llmInstalling && settingsStore.llmRuntimeProgress"
              class="grow"
              :downloaded-bytes="settingsStore.llmRuntimeProgress.downloadedBytes"
              :total-bytes="settingsStore.llmRuntimeProgress.totalBytes"
            />

            <label class="muted">Model type</label>
            <select v-model="llmType">
              <option v-for="t in llmTypes" :key="t.name" :value="t.name">{{ t.label }}</option>
            </select>

            <h4>Available from hub</h4>
            <ul class="file-list">
              <li v-for="e in llmEntries" :key="e.id" class="dl-item">
                <div class="dl-item-top">
                  <span class="mono">{{ e.name }}</span>
                  <span v-if="e.quant" class="quant-tag">{{ e.quant }}</span>
                  <span v-if="e.size" class="faint">{{ fmtBytes(e.size) }}</span>
                  <template v-if="llmInstalledNames.has(baseName(e.name))">
                    <span class="ok-tag">installed</span>
                    <button
                      class="icon"
                      title="Force redownload"
                      :disabled="!!llmDlState(e)"
                      @click="redownloadLlm(e)"
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M21 2v6h-6M3 22v-6h6" />
                        <path d="M21 13A9 9 0 0 0 5.2 7.2M3 11a9 9 0 0 0 15.8 5.8" />
                      </svg>
                    </button>
                  </template>
                  <template v-else>
                    <button
                      v-if="llmDlState(e)"
                      class="dl-btn"
                      disabled
                      :title="`${llmDlState(e)!.downloadedBytes} / ${llmDlState(e)!.totalBytes} downloaded`"
                    >
                      Downloading…
                    </button>
                    <button v-else class="dl-btn" @click="downloadLlm(e)">Download</button>
                  </template>
                  <button
                    class="set-default"
                    :class="{ active: isLlmDefault(e) }"
                    @click="setDefaultLlm(e)"
                  >
                    {{ isLlmDefault(e) ? 'Default' : 'Set default' }}
                  </button>
                </div>
                <DownloadProgress
                  v-if="llmDlState(e)"
                  class="grow"
                  :downloaded-bytes="llmDlState(e)!.downloadedBytes"
                  :total-bytes="llmDlState(e)!.totalBytes"
                />
              </li>
              <li v-if="!llmEntries.length" class="muted">No language model entries for this type.</li>
            </ul>

            <h4>Installed</h4>
            <ul class="file-list">
              <li v-for="f in llmFiles" :key="llmRowKey(f)">
                <span class="mono">{{ f.name }}</span>
                <span class="faint">{{ fmtBytes(f.size) }}</span>
                <span v-if="rowContext(f)" class="faint">{{ rowContext(f) }}</span>
                <DownloadProgress
                  v-if="installedDlState('llm', f.name)"
                  class="grow"
                  :downloaded-bytes="installedDlState('llm', f.name)!.downloadedBytes"
                  :total-bytes="installedDlState('llm', f.name)!.totalBytes"
                />
                <button class="icon danger" title="Delete" @click="removeLlm(f)">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M3 6h18M8 6V4h8v2m-9 0 1 14h8l1-14" />
                  </svg>
                </button>
              </li>
              <li v-if="!llmFiles.length" class="muted">No language models downloaded yet.</li>
            </ul>
          </section>
          <section v-if="section === 'llm_inference'">
            <h3>Language Inference</h3>
            <p class="muted">
              Overrides for the prompt enhancer's llama.cpp run. Empty fields inherit the hub default
              ({{ llmHubDefault ? `context ${llmHubDefault.context_size}, temp ${llmHubDefault.temp}` : 'see hub.json' }}).
            </p>

            <label class="muted">Default system prompt</label>
            <p class="muted">
              Used when no family prompt is present — applies to every family without its own prompt below.
            </p>
            <textarea
              v-model="llmSystemPrompt"
              rows="7"
              class="llm-system-prompt"
              :placeholder="llmHubSystemPrompt || 'System prompt for the enhancer'"
            ></textarea>
            <button class="dl-btn" @click="resetLlmSystemPrompt()">Reset to default</button>

            <label class="muted">Family system prompts</label>
            <select v-model="selectedLlmFamily" style="width: 280px" class="llm-family-select">
              <option value="" disabled>— select a family —</option>
              <option v-for="f in llmFamilyOptions" :key="f.name" :value="f.name">
                {{ f.label }}{{ llmFamilyOptionCustom(f.name) ? ' (custom)' : '' }}
              </option>
            </select>
            <template v-if="selectedLlmFamily">
              <label class="muted">Family system prompt</label>
              <textarea
                v-model="llmFamilyDraft(selectedLlmFamily).enhance"
                rows="7"
                class="llm-system-prompt"
                :placeholder="llmFamilyHubPrompt"
              ></textarea>
              <template v-if="showLlmLyricsPrompt">
                <label class="muted">Lyrics system prompt</label>
                <textarea
                  v-model="llmFamilyDraft(selectedLlmFamily).lyrics"
                  rows="7"
                  class="llm-system-prompt"
                  :placeholder="llmFamilyHubLyrics"
                ></textarea>
              </template>
              <p class="muted">
                {{ llmFamilyDraft(selectedLlmFamily).enhance.trim() || llmFamilyDraft(selectedLlmFamily).lyrics.trim()
                  ? 'Customized — this prompt overrides the hub entry for this family.'
                  : 'Inherited — the placeholder above shows the effective inherited prompt.' }}
              </p>
              <button class="dl-btn" @click="resetLlmFamilyPrompts()">Reset family prompt</button>
            </template>

            <table class="kv">
              <tbody>
                <tr>
                  <td>Flash attention</td>
                  <td>
                    <select v-model="llmFlash" style="width: 120px">
                      <option value="">(default)</option>
                      <option value="on">on</option>
                      <option value="off">off</option>
                    </select>
                  </td>
                </tr>
                <tr>
                  <td>K cache</td>
                  <td>
                    <select v-model="llmKCache" style="width: 120px">
                      <option value="">(default)</option>
                      <option v-for="t in LLM_CACHE_TYPES" :key="t" :value="t">{{ t }}</option>
                    </select>
                  </td>
                </tr>
                <tr>
                  <td>V cache</td>
                  <td>
                    <select v-model="llmVCache" style="width: 120px">
                      <option value="">(default)</option>
                      <option v-for="t in LLM_CACHE_TYPES" :key="t" :value="t">{{ t }}</option>
                    </select>
                  </td>
                </tr>
                <tr>
                  <td>Context size</td>
                  <td><input v-model="llmContextSize" type="number" min="256" :placeholder="llmHubDefault ? String(llmHubDefault.context_size) : ''" style="width: 110px" /></td>
                </tr>
                <tr>
                  <td>Eval batch size (-b)</td>
                  <td><input v-model="llmEvalBatch" type="number" min="1" :placeholder="llmHubDefault ? String(llmHubDefault.eval_batch_size) : ''" style="width: 110px" /></td>
                </tr>
                <tr>
                  <td>Chunk batch size (-ub)</td>
                  <td><input v-model="llmChunkBatch" type="number" min="1" :placeholder="llmHubDefault ? String(llmHubDefault.chunk_batch_size) : ''" style="width: 110px" /></td>
                </tr>
                <tr>
                  <td>Temperature</td>
                  <td><input v-model="llmTemp" type="number" step="0.05" min="0" :placeholder="llmHubDefault ? String(llmHubDefault.temp) : ''" style="width: 110px" /></td>
                </tr>
                <tr>
                  <td>Min P</td>
                  <td><input v-model="llmMinP" type="number" step="0.01" min="0" max="1" :placeholder="llmHubDefault ? String(llmHubDefault.min_p) : ''" style="width: 110px" /></td>
                </tr>
                <tr>
                  <td>Top P</td>
                  <td><input v-model="llmTopP" type="number" step="0.01" min="0" max="1" :placeholder="llmHubDefault ? String(llmHubDefault.top_p) : ''" style="width: 110px" /></td>
                </tr>
                <tr>
                  <td>Top K</td>
                  <td><input v-model="llmTopK" type="number" min="1" :placeholder="llmHubDefault ? String(llmHubDefault.top_k) : ''" style="width: 110px" /></td>
                </tr>
                <tr>
                  <td>Repeat penalty</td>
                  <td><input v-model="llmRepeatPenalty" type="number" step="0.01" min="1" :placeholder="llmHubDefault ? String(llmHubDefault.repeat_penalty) : ''" style="width: 110px" /></td>
                </tr>
              </tbody>
            </table>
            <button class="dl-btn" @click="saveLlmInference()">Save</button>
          </section>
          <section v-if="section === 'sampling'">
            <h3>Sampling</h3>
            <label class="muted">Diffusion type</label>
            <select v-model="samplingType">
              <option v-for="t in diffusionTypes" :key="t" :value="t">{{ t }}</option>
            </select>
            <p v-if="!samplingBase" class="muted">No sampling defaults configured for {{ samplingType }}.</p>
            <table v-else class="kv">
              <tbody>
                <tr>
                  <td>Steps</td>
                  <td><input v-model.number="samplingOverride.steps" type="number" min="1" max="100" style="width: 90px" /></td>
                </tr>
                <tr>
                  <td>CFG scale</td>
                  <td><input v-model.number="samplingOverride.cfg" type="number" step="0.1" min="0" style="width: 90px" /></td>
                </tr>
                <tr>
                  <td>Strength</td>
                  <td><input v-model.number="samplingOverride.strength" type="number" step="0.05" min="0" max="1" style="width: 90px" /></td>
                </tr>
                <tr>
                  <td>Sampler</td>
                  <td>
                    <select v-model="samplingOverride.sampler" style="width: 160px">
                      <option value="">(default)</option>
                      <option v-for="s in SAMPLER_METHODS" :key="s" :value="s">{{ s }}</option>
                    </select>
                  </td>
                </tr>
                <tr>
                  <td>Scheduler</td>
                  <td>
                    <select v-model="samplingOverride.scheduler" style="width: 160px">
                      <option value="">(model-specific)</option>
                      <option v-for="s in SCHEDULERS" :key="s" :value="s">{{ s }}</option>
                    </select>
                  </td>
                </tr>
                <tr>
                  <td>Flow shift</td>
                  <td>
                    <input v-model.number="samplingOverride.flow_shift" type="number" step="0.1" placeholder="(default)" style="width: 90px" />
                  </td>
                </tr>
                <tr>
                  <td>Upscale</td>
                  <td>
                    <input v-model="samplingOverride.upscale" type="checkbox" />
                    <span class="faint">Highres fix: second upscale+refine pass (output is 2× the selected resolution).</span>
                  </td>
                </tr>
                <tr>
                  <td>Upscaler steps</td>
                  <td>
                    <input v-model.number="samplingOverride.upscaler_steps" type="number" min="0" step="1" placeholder="(default)" style="width: 90px" />
                    <span class="faint">Second-pass steps; empty or 0 reuses the main steps count.</span>
                  </td>
                </tr>
                <tr>
                  <td>Width</td>
                  <td><input v-model.number="samplingOverride.width" type="number" min="1" style="width: 90px" /></td>
                </tr>
                <tr>
                  <td>Height</td>
                  <td><input v-model.number="samplingOverride.height" type="number" min="1" style="width: 90px" /></td>
                </tr>
                <tr>
                  <td>Negative</td>
                  <td>
                    <textarea v-model="samplingOverride.negative" rows="3" style="width: 320px; max-width: 100%; display: block" placeholder="(default)"></textarea>
                    <small class="faint">Applied to every generation for this diffusion type as --negative-prompt. Sessions can override this per chat.</small>
                  </td>
                </tr>
              </tbody>
            </table>
            <p class="faint">
              Defaults from sampling.json:
              <button
                class="faint-link"
                type="button"
                @click="toggleSamplingJson()"
              >
                {{ samplingJsonExpanded ? '▾' : '▸' }} {{ samplingBase ? 'show JSON' : '—' }}
              </button>
            </p>
            <pre v-if="samplingJsonExpanded && samplingBase" class="faint-json">{{ samplingPrettyJson }}</pre>
            <div class="row">
              <button class="primary" @click="saveSampling()">Save overrides</button>
              <button @click="resetSampling()">Reset to defaults</button>
            </div>
          </section> 
          <section v-if="section === 'performance'">
            <h3>Performance</h3>
            <p class="muted">
              Global inference flags applied to every generation. Values are written to the sd-cli
              command line; adjust them to trade off memory usage and speed for your hardware.
            </p>
            <table class="kv">
              <tbody>
                <tr>
                  <td>Enable</td>
                  <td>
                    <input v-model="perf.enabled" type="checkbox" />
                    <span class="faint">Apply performance configuration to every generation.</span>
                  </td>
                </tr>
                <tr>
                  <td>Backend</td>
                  <td>
                    <div class="row">
                      <select v-model="perf.backend" style="width: 140px">
                        <option value="off">Off</option>
                        <option value="cpu">CPU</option>
                        <option value="cuda0">CUDA 0</option>
                        <option value="rocm">ROCm</option>
                        <option value="hipblas">HIP BLAS</option>
                        <option value="sycl0">SYCL 0</option>
                        <option value="opencl0">OpenCL 0</option>
                        <option value="auto">Auto</option>
                        <option value="custom">Custom</option>
                      </select>
                      <input
                        v-if="perf.backend === 'custom'"
                        v-model="perf.backendCustom"
                        type="text"
                        placeholder="backend, e.g. cuda0 or te=cpu,vae=cuda0"
                        style="width: 220px"
                      />
                    </div>
                    <span class="faint">Runtime backend assignment; Off lets sd-cli choose.</span>
                  </td>
                </tr>
                <tr>
                  <td>Sage Attention</td>
                  <td>
                    <input v-model="perf.sageAttention" type="checkbox" />
                    <span class="faint">Native CUDA SageAttention with flash/default fallback (CUDA builds only).</span>
                  </td>
                </tr>
                <tr>
                  <td>Auto-fit</td>
                  <td>
                    <select v-model="perf.autoFit" style="width: 140px">
                      <option value="none">None</option>
                      <option value="on">On</option>
                      <option value="off">Off</option>
                    </select>
                    <span class="faint">Automatic placement of weights across GPU/RAM/disk. None lets sd-cli decide. A non-Off Param Backend overrides this setting.</span>
                  </td>
                </tr>
                <tr>
                  <td>Flash Attention</td>
                  <td>
                    <select v-model="perf.flashAttention">
                      <option value="none">None</option>
                      <option value="off">Off</option>
                      <option value="on">On</option>
                      <option value="auto">Auto</option>
                      <option value="custom">Custom</option>
                    </select>
                    <input
                      v-if="perf.flashAttention === 'custom'"
                      v-model="perf.flashAttentionCustom"
                      type="text"
                      placeholder="flash-attn value"
                      style="width: 160px"
                    />
                    <span class="faint">None omits the flag entirely; enabling flash attention may reduce memory usage depending on the architecture.</span>
                  </td>
                </tr>
                <tr>
                  <td>Max Vram</td>
                  <td>
                    <input
                      v-model="perf.maxVram"
                      type="text"
                      placeholder="e.g. 6, -1, or cuda0=6,vulkan0=2"
                      style="width: 220px"
                    />
                    <span class="faint">Per-device VRAM budget in GiB for segmented execution; empty = sd-cli default.</span>
                  </td>
                </tr>
                <tr>
                  <td>Direct Convolution</td>
                  <td>
                    <select v-model="perf.convDirect">
                      <option value="off">Off</option>
                      <option value="on">On</option>
                      <option value="auto">Auto</option>
                    </select>
                    <span class="faint">Depending on GPU, enabling can either improve or reduce speed.</span>
                  </td>
                </tr>
                <tr>
                  <td>VAE Tile Size</td>
                  <td>
                    <select v-model="perf.vaeTiling.tileSize">
                      <option value="off">Off</option>
                      <option value="256x256">256×256</option>
                      <option value="512x512">512×512</option>
                    </select>
                    <span class="faint">Reduce encode and decode memory usage.</span>
                  </td>
                </tr>
                <tr>
                  <td>VAE Tile Overlap</td>
                  <td>
                    <input v-model.number="perf.vaeTiling.overlap" type="number" step="0.05" min="0" max="1" style="width: 90px" />
                    <span v-if="perf.vaeTiling.tileSize !== 'off'" class="faint">Only applied when tile size is not Off.</span>
                  </td>
                </tr>
                <tr>
                  <td>Temporal Tiling</td>
                  <td>
                    <select v-model="perf.temporalTiling">
                      <option :value="false">Off</option>
                      <option :value="true">On</option>
                    </select>
                    <span class="faint">Temporal VAE decode tiling (e.g. Wan2.2 TI2V 5B long clips). Independent of VAE Tile Size — the guide pattern combines both.</span>
                  </td>
                </tr>
                <tr>
                  <td>Extra Tiling Args</td>
                  <td>
                    <input v-model="perf.extraTilingArgs" type="text" placeholder="temporal_tile_frames=4,temporal_decode_frames=2" style="width: 360px" />
                    <span class="faint">Raw --extra-tiling-args value; emitted whenever non-empty, even without Temporal Tiling. temporal_decode_frames is honored only by Wan2.2 TI2V 5B.</span>
                  </td>
                </tr>
                <tr>
                  <td>Force CPU Offload</td>
                  <td>
                    <select v-model="perf.offloadToCpu">
                      <option value="off">Off</option>
                      <option value="on">On</option>
                    </select>
                    <span class="faint">Force weights offload to CPU to save VRAM without reducing generation speed.</span>
                  </td>
                </tr>
                <tr>
                  <td>Param Backend</td>
                  <td>
                    <div class="row">
                      <select v-model="perf.paramBackend" style="width: 140px">
                        <option value="off">Off</option>
                        <option value="cpu">CPU</option>
                        <option value="gpu">GPU</option>
                        <option value="disk">Disk</option>
                        <option value="custom">Custom</option>
                      </select>
                      <input
                        v-if="perf.paramBackend === 'custom'"
                        v-model="perf.paramBackendCustom"
                        type="text"
                        placeholder="custom backend"
                        style="width: 160px"
                      />
                    </div>
                    <span class="faint">Choose where to load parameters to reduce VRAM/RAM usage.</span>
                  </td>
                </tr>
              </tbody>
            </table>
            <p class="faint">
              Changes are saved automatically once you stop editing, then applied to
              every generation.
            </p>
          </section> 
          <section v-if="section === 'runtime'">
            <div class="section-head">
              <h3>Runtime</h3>
              <div class="row">
                <button :disabled="runtimeChecking" @click="checkRuntimeUpdates()">
                  {{ runtimeChecking ? 'Checking…' : 'Check' }}
                </button>
                <button :disabled="runtimeResetting" @click="resetRuntimeConfig()">
                  {{ runtimeResetting ? 'Resetting…' : 'Reset' }}
                </button>
              </div>
            </div>
            <table class="kv">
              <tbody>
                <tr><td>Detected OS</td><td>{{ platform?.os ?? '—' }}</td></tr>
                <tr><td>Detected GPU</td><td>{{ platform?.gpu ?? '—' }}<template v-if="platform?.gpuDetail"> ({{ platform.gpuDetail }})</template></td></tr>
                <tr><td>Recommended runtime</td><td class="mono">{{ recommendedKey }}</td></tr>
              </tbody>
            </table> 

            <h4>Versions</h4>
            <ul class="file-list">
              <li
                v-for="v in settingsStore.runtimeVersions"
                :key="v.version"
                :class="{ 'dl-item': settingsStore.runtimeDownloading?.version === v.version }"
              >
                <template v-if="settingsStore.runtimeDownloading?.version === v.version">
                  <div class="dl-item-top">
                    <span class="mono">v{{ v.version }}</span>
                    <span v-if="v.installed" class="ok-tag">installed</span>
                    <span v-else class="faint">not installed</span>
                    <button
                      class="set-default"
                      :class="{ active: selectedVersion === v.version }"
                      :disabled="!v.installed"
                      @click="selectVersion(v.version)"
                    >
                      {{ selectedVersion === v.version ? 'Selected' : 'Select' }}
                    </button>
                  </div>
                  <DownloadProgress
                    class="grow"
                    :downloaded-bytes="settingsStore.runtimeDownloading!.downloadedBytes"
                    :total-bytes="settingsStore.runtimeDownloading!.totalBytes"
                    :phase="settingsStore.runtimeDownloading!.phase"
                  />
                </template>
                <template v-else>
                  <span class="mono">v{{ v.version }}</span>
                  <span v-if="v.installed" class="ok-tag">installed</span>
                  <span v-else class="faint">not installed</span>
                  <button
                    v-if="!v.installed"
                    class="dl-btn"
                    :disabled="settingsStore.downloadsPaused"
                    :title="settingsStore.downloadsPaused ? 'Downloads are paused' : undefined"
                    @click="downloadRuntime(v.version)"
                  >
                    Download
                  </button>
                  <button
                    class="set-default"
                    :class="{ active: selectedVersion === v.version }"
                    :disabled="!v.installed"
                    @click="selectVersion(v.version)"
                  >
                    {{ selectedVersion === v.version ? 'Selected' : 'Select' }}
                  </button>
                </template>
              </li>
            </ul>
            <p class="faint">
              The selected runtime is used for generation. Downloads are stored under
              <span class="mono">{{ 'data/runtime/<version>/' }}</span>.
            </p>
          </section>
          <section v-if="section === 'audio_runtime'">
            <div class="section-head">
              <h3>Audio Runtime</h3>
              <div class="row">
                <button :disabled="audioRuntimeChecking" @click="checkAudioRuntimeUpdates()">
                  {{ audioRuntimeChecking ? 'Checking…' : 'Check' }}
                </button>
                <button :disabled="audioRuntimeResetting" @click="resetAudioRuntimeConfig()">
                  {{ audioRuntimeResetting ? 'Resetting…' : 'Reset' }}
                </button>
              </div>
            </div>
            <table class="kv">
              <tbody>
                <tr><td>Detected OS</td><td>{{ platform?.os ?? '—' }}</td></tr>
                <tr><td>Detected GPU</td><td>{{ platform?.gpu ?? '—' }}<template v-if="platform?.gpuDetail"> ({{ platform.gpuDetail }})</template></td></tr>
                <tr><td>Recommended runtime</td><td class="mono">{{ audioRuntimeKey }}</td></tr>
                <tr><td>Install dir</td><td class="mono">{{ 'data/bin/audio/<version>/' }}</td></tr>
              </tbody>
            </table>

            <h4>Versions</h4>
            <ul class="file-list">
              <li
                v-for="v in settingsStore.audioRuntimeVersions"
                :key="v.version"
                :class="{ 'dl-item': settingsStore.audioRuntimeDownloading?.version === v.version }"
              >
                <template v-if="settingsStore.audioRuntimeDownloading?.version === v.version">
                  <div class="dl-item-top">
                    <span class="mono">v{{ v.version }}</span>
                    <span v-if="v.installed" class="ok-tag">installed</span>
                    <span v-else class="faint">not installed</span>
                    <button
                      class="set-default"
                      :class="{ active: selectedAudioVersion === v.version }"
                      :disabled="!v.installed"
                      @click="selectAudioVersion(v.version)"
                    >
                      {{ selectedAudioVersion === v.version ? 'Selected' : 'Select' }}
                    </button>
                    <button
                      class="dl-btn danger"
                      :disabled="settingsStore.audioRuntimeDownloading?.phase === 'extracting'"
                      :title="settingsStore.audioRuntimeDownloading?.phase === 'extracting' ? 'Extraction in progress' : 'Cancel audio runtime download'"
                      @click="cancelAudioRuntime()"
                    >
                      {{ settingsStore.audioRuntimeDownloading?.phase === 'extracting' ? 'Extracting…' : 'Cancel' }}
                    </button>
                  </div>
                  <DownloadProgress
                    class="grow"
                    :downloaded-bytes="settingsStore.audioRuntimeDownloading!.downloadedBytes"
                    :total-bytes="settingsStore.audioRuntimeDownloading!.totalBytes"
                    :phase="settingsStore.audioRuntimeDownloading!.phase"
                  />
                </template>
                <template v-else>
                  <span class="mono">v{{ v.version }}</span>
                  <span v-if="v.installed" class="ok-tag">installed</span>
                  <span v-else class="faint">not installed</span>
                  <button
                    v-if="!v.installed"
                    class="dl-btn"
                    :disabled="settingsStore.downloadsPaused || !audioRuntimeKey"
                    :title="settingsStore.downloadsPaused ? 'Downloads are paused' : !audioRuntimeKey ? 'No runtime for this platform' : undefined"
                    @click="downloadAudioRuntime(v.version)"
                  >
                    Download
                  </button>
                  <button
                    v-if="v.installed"
                    class="dl-btn"
                    :disabled="settingsStore.downloadsPaused || !audioRuntimeKey"
                    :title="settingsStore.downloadsPaused ? 'Downloads are paused' : !audioRuntimeKey ? 'No runtime for this platform' : 'Re-download this runtime version'"
                    @click="downloadAudioRuntime(v.version)"
                  >
                    Re-download
                  </button>
                  <button
                    class="set-default"
                    :class="{ active: selectedAudioVersion === v.version }"
                    :disabled="!v.installed"
                    @click="selectAudioVersion(v.version)"
                  >
                    {{ selectedAudioVersion === v.version ? 'Selected' : 'Select' }}
                  </button>
                </template>
              </li>
            </ul>
            <p class="faint">
              The selected audio runtime powers text-to-music generation. Downloads are
              stored under <span class="mono">{{ 'data/bin/audio/<version>/' }}</span>.
            </p>
          </section>
          <section v-if="section === 'downloads'">
            <div class="section-head">
              <h3>Downloads</h3>
              <button
                class="dl-btn"
                :class="{ active: settingsStore.downloadsPaused }"
                @click="togglePause()"
              >
                {{ settingsStore.downloadsPaused ? 'Resume all' : 'Pause all downloads' }}
              </button>
            </div>
            <p class="faint">
              Model downloads are staged in <span class="mono">{{ 'data/tmp/' }}</span> and moved into
              place after a full, size-verified fetch. Background retries resume on launch.
            </p>
            <template v-if="settingsStore.downloadsRuntime && settingsStore.downloadsRuntime.version">
              <ul class="file-list">
                <li class="dl-entry">
                  <div class="dl-item-top">
                    <span class="mono">Runtime</span>
                    <span class="mono small faint">v{{ settingsStore.downloadsRuntime.version }}</span>
                    <span v-if="settingsStore.downloadsRuntime.installed" class="ok-tag">installed</span>
                    <span v-else-if="settingsStore.downloadsRuntime.downloading" class="status-tag status-downloading">
                      {{ settingsStore.downloadsRuntime.phase === 'extracting' ? 'extracting' : 'downloading' }}
                    </span>
                  </div>
                  <DownloadProgress
                    v-if="settingsStore.runtimeDownloading?.version === settingsStore.downloadsRuntime.version"
                    class="grow"
                    :downloaded-bytes="settingsStore.runtimeDownloading!.downloadedBytes"
                    :total-bytes="settingsStore.runtimeDownloading!.totalBytes"
                    :phase="settingsStore.runtimeDownloading!.phase"
                  />
                  <button
                    v-if="settingsStore.downloadsRuntime.downloading && settingsStore.runtimeDownloading?.version === settingsStore.downloadsRuntime.version"
                    class="dl-btn danger"
                    :disabled="settingsStore.runtimeDownloading?.phase === 'extracting'"
                    :title="settingsStore.runtimeDownloading?.phase === 'extracting' ? 'Extraction in progress' : 'Cancel runtime download'"
                    @click="cancelRuntime()"
                  >
                    {{ settingsStore.runtimeDownloading?.phase === 'extracting' ? 'Extracting…' : 'Cancel' }}
                  </button>
                </li>
              </ul>
            </template>
            <template v-if="settingsStore.downloadsAudioRuntime && settingsStore.downloadsAudioRuntime.version">
              <ul class="file-list">
                <li class="dl-entry">
                  <div class="dl-item-top">
                    <span class="mono">audio {{ settingsStore.downloadsAudioRuntime.version }}</span>
                    <span v-if="settingsStore.downloadsAudioRuntime.installed" class="ok-tag">installed</span>
                    <span v-else-if="settingsStore.downloadsAudioRuntime.downloading" class="status-tag status-downloading">
                      {{ settingsStore.downloadsAudioRuntime.phase === 'extracting' ? 'extracting' : 'downloading' }}
                    </span>
                  </div>
                  <DownloadProgress
                    v-if="settingsStore.audioRuntimeDownloading?.version === settingsStore.downloadsAudioRuntime.version"
                    class="grow"
                    :downloaded-bytes="settingsStore.audioRuntimeDownloading!.downloadedBytes"
                    :total-bytes="settingsStore.audioRuntimeDownloading!.totalBytes"
                    :phase="settingsStore.audioRuntimeDownloading!.phase"
                  />
                  <button
                    v-if="settingsStore.downloadsAudioRuntime.downloading && settingsStore.audioRuntimeDownloading?.version === settingsStore.downloadsAudioRuntime.version"
                    class="dl-btn danger"
                    :disabled="settingsStore.audioRuntimeDownloading?.phase === 'extracting'"
                    :title="settingsStore.audioRuntimeDownloading?.phase === 'extracting' ? 'Extraction in progress' : 'Cancel audio runtime download'"
                    @click="cancelAudioRuntime()"
                  >
                    {{ settingsStore.audioRuntimeDownloading?.phase === 'extracting' ? 'Extracting…' : 'Cancel' }}
                  </button>
                </li>
              </ul>
            </template>

            <h4>Model downloads</h4>
            <ul class="file-list">
              <li v-for="e in settingsStore.pendingDownloads" :key="e.url" class="dl-entry">
                <div class="dl-item-top">
                  <span class="mono">{{ e.name }}</span>
                  <span class="faint mono small">({{ e.type }} · {{ e.provider }})</span>
                  <span class="status-tag" :class="'status-' + e.status">{{ e.status }}</span>
                </div>
                <DownloadProgress
                  v-if="e.status === 'downloading'"
                  class="grow"
                  :downloaded-bytes="entryProgress(e)?.downloadedBytes ?? 0"
                  :total-bytes="entryProgress(e)?.totalBytes ?? 0"
                />
                <span v-else-if="e.status === 'failed'" class="faint err">{{ e.error }}</span>
                <div class="row">
                  <button
                    v-if="e.status === 'downloading'"
                    class="dl-btn danger"
                    :disabled="!canCancelEntry(e)"
                    @click="cancelEntry(e)"
                  >
                    Cancel
                  </button>
                  <button
                    v-if="e.status === 'pending' || e.status === 'failed'"
                    class="dl-btn"
                    :disabled="settingsStore.downloadsPaused"
                    @click="retryEntry(e)"
                  >
                    {{ e.status === 'pending' ? 'Retry now' : 'Retry now' }}
                  </button>
                  <button class="dl-btn danger" @click="removeEntry(e)">Remove</button>
                </div>
              </li>
              <li v-if="!settingsStore.pendingDownloads.length" class="faint">
                No model downloads recorded.
              </li>
            </ul>
          </section>
          <section v-if="section === 'upscaler'">
            <div class="section-head">
              <h3>Upscaler</h3>
              <button :disabled="appStore.catalogScanning" @click="refreshHub()">
                {{ appStore.catalogScanning ? 'Scanning…' : 'Refresh hub' }}
              </button>
            </div>
            <p v-if="appStore.catalogScanning" class="muted">{{ appStore.catalogMessage || 'Scanning model hub…' }}</p>
            <div v-if="appStore.catalogScanning" class="progress indeterminate">
              <div class="progress-fill"></div>
            </div>

            <p class="muted">
              Pixel upscaler models (ESRGAN) for the image Upscale button — run through
              <span class="mono">sd-cli -M upscale</span>. The hub default downloads automatically on
              first launch.
            </p>

            <label v-if="upscalerGroups.length" class="muted">Group</label>
            <select v-if="upscalerGroups.length" v-model="upscalerGroup">
              <option v-for="g in upscalerGroups" :key="g" :value="g">{{ g }}</option>
            </select>

            <h4>Installed</h4>
            <ul class="file-list">
              <li v-for="f in upscalerFiles" :key="rowKey(f)">
                <span class="mono">{{ f.name }}</span>
                <span class="faint">{{ fmtBytes(f.size) }}</span>
                <span v-if="rowContext(f)" class="faint">{{ rowContext(f) }}</span>
                <button class="icon danger" title="Delete" @click="removeUpscaler(f)">
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M3 6h18M8 6V4h8v2m-9 0 1 14h8l1-14" />
                  </svg>
                </button>
              </li>
              <li v-if="!upscalerFiles.length" class="muted">No upscaler models downloaded yet.</li>
            </ul>

            <h4>Available from hub</h4>
            <ul class="file-list">
              <li v-for="e in upscalerEntries" :key="e.id" class="dl-item">
                <div class="dl-item-top">
                  <span class="mono">{{ e.name }}</span>
                  <span v-if="e.size" class="faint">{{ fmtBytes(e.size) }}</span>
                  <span v-if="e.isDefault" class="tag default-tag">Default</span>
                  <template v-if="upscalerInstalledNames.has(baseName(e.name))">
                    <span class="ok-tag">installed</span>
                  </template>
                  <template v-else>
                    <button
                      v-if="upscalerDlState(e)"
                      class="dl-btn"
                      disabled
                      :title="`${upscalerDlState(e)!.downloadedBytes} / ${upscalerDlState(e)!.totalBytes} downloaded`"
                    >
                      Downloading…
                    </button>
                    <button v-else class="dl-btn" @click="downloadUpscaler(e)">Download</button>
                  </template>
                </div>
                <DownloadProgress
                  v-if="upscalerDlState(e)"
                  class="grow"
                  :downloaded-bytes="upscalerDlState(e)!.downloadedBytes"
                  :total-bytes="upscalerDlState(e)!.totalBytes"
                />
              </li>
              <li v-if="!upscalerEntries.length" class="muted">No upscaler entries for this group.</li>
            </ul>
          </section>
          <section v-if="section === 'tokens'">
            <div class="section-head">
              <h3>Tokens</h3>
            </div>
            <p class="faint">
              Per-source auth tokens for private repos, stored in
              <span class="mono">data/hub-tokens.json</span> keyed
              <span class="mono">{{ '<source>:<repo>' }}</span>. A trailing
              <span class="mono">*</span> is a wildcard:
              <span class="mono">org/*</span> covers every repo of an org,
              <span class="mono">*</span> covers every repo of the source.
            </p>

            <h4>Token entries</h4>
            <ul class="file-list">
              <li v-for="e in tokenEntries" :key="e.key" class="token-entry">
                <div class="dl-item-top">
                  <span class="mono" :title="e.key">{{ e.key }}</span>
                  <span class="mono token-masked">{{ e.maskedToken }}</span>
                  <button class="dl-btn" @click="openEditToken(e)">Edit</button>
                  <button class="dl-btn danger" @click="deleteTokenEntry(e)">Delete</button>
                </div>
                <div class="token-sub faint">{{ tokenPatternCaption(e) }}</div>
              </li>
              <li v-if="!tokenEntries.length" class="faint">
                No token entries. Add one to authenticate private repo downloads.
              </li>
            </ul>

            <div class="row">
              <button class="dl-btn" @click="openAddToken()">+ Add Token Entry</button>
              <button class="dl-btn" @click="importTokensFromFile()">Import</button>
              <button class="dl-btn" @click="exportTokensToFile()">Export</button>
            </div>

            <TokenEntryDialog
              v-if="tokenDialogOpen"
              :entry="editingToken"
              @close="tokenDialogOpen = false"
              @saved="onTokenSaved"
            />
          </section>
          <section v-if="section === 'appearance'">
            <h3>Theme</h3>
            <table class="kv">
              <tbody>
                <tr>
                  <td>Theme</td>
                  <td>
                    <select v-model="settingsStore.theme" @change="onThemeChange">
                      <option v-for="t in listThemes()" :key="t.key" :value="t.key">{{ t.label }}</option>
                    </select>
                    <span class="faint">Apply a theme to the app appearance.</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </section>
          <section v-if="section === 'accessibility'">
            <h3>Accessibility</h3>
            <table class="kv">
              <tbody>
                <tr>
                  <td>Font Size</td>
                  <td>
                    <div class="slider-row">
                      <span class="faint">S</span>
                      <input
                        type="range"
                        min="0"
                        max="3"
                        step="1"
                        :value="fontSliderValue"
                        @change="onFontSliderChange"
                      />
                      <span class="faint">XL</span>
                    </div>
                    <div class="slider-labels">
                      <span>Small</span>
                      <span>Medium</span>
                      <span>Large</span>
                      <span>Extra-large</span>
                    </div>
                    <span class="faint">Adjust the base font size for readability.</span>
                  </td>
                </tr>
                <tr>
                  <td>Icon Size</td>
                  <td>
                    <select v-model="settingsStore.iconSize" @change="onAccessibilityChange">
                      <option value="small">Small (0.85x)</option>
                      <option value="medium">Medium (1x)</option>
                      <option value="large">Large (1.25x)</option>
                      <option value="extra-large">Extra-large (1.5x)</option>
                    </select>
                    <span class="faint">Scale icons and button glyphs.</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </section>
          <section v-if="section === 'application'">
            <h3>Application</h3>
            <table class="kv">
              <tbody>
                <tr>
                  <td>Debug</td>
                  <td>
                    <input v-model="debugEnabled" type="checkbox" @change="saveDebug()" />
                    <span class="faint">Enable/Disable debug message. Useful for diagnosing issues. When enabled, the full generated command line and parameters are logged for sd-cli generation and upscaling, ffmpeg, and llama-cli.</span>
                  </td>
                </tr>
              </tbody>
            </table>
          </section>
          <section v-if="section === 'logs'">
            <div class="section-head">
              <h3>Logs</h3>
              <button class="dl-btn" :disabled="logsLoading" @click="refreshLogs()">Refresh</button>
            </div>
            <p class="faint">
              <span class="mono">data/logs/latest.log</span> · {{ fmtBytes(logsSize) }} ·
              refreshed {{ logsRefreshedAt || '—' }}
            </p>
            <pre v-if="logsContent" ref="logsPre" class="logs-pre">{{ logsContent }}</pre>
            <p v-else class="faint">No log activity yet.</p>
          </section>
          </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.dialog-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.55);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1500;
}
.dialog {
  width: min(960px, 92vw);
  height: min(620px, 88vh);
  background: var(--bg-elevated);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  box-shadow: var(--shadow);
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.dialog-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border);
}
.dialog-header h2 {
  margin: 0;
  font-size: 16px;
}
.dialog-body {
  flex: 1;
  display: flex;
  min-height: 0;
}
.dialog-nav {
  width: 250px;
  flex-shrink: 0;
  border-right: 1px solid var(--border);
  padding: 10px 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  /* Scroll the section list when the dialog is too short to show every
     entry (stretched to .dialog-body's height, which is already clamped
     by .dialog's fixed height + overflow: hidden). */
  overflow-y: auto;
  min-height: 0;
}
.dialog-nav button {
  text-align: left;
  padding: 8px 12px;
  background: transparent;
  border: none;
  border-radius: var(--radius-sm);
  color: var(--text-dim);
}
.dialog-nav button:hover {
  background: var(--bg-hover);
  color: var(--text);
}
.dialog-nav button.active {
  background: var(--bg-panel);
  color: var(--text);
  box-shadow: inset 2px 0 0 var(--accent);
}
.dialog-content {
  flex: 1;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  padding: 18px 20px 12px;
}
.dialog-content h3 {
  margin-top: 0;
}
.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
/* Sidebar search input */
.sidebar-search-wrap {
  position: relative;
  margin-bottom: 8px;
}
.sidebar-search {
  width: 100%;
  padding: 6px 28px 6px 8px;
  background: var(--bg-panel);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  font: inherit;
}
.sidebar-search:focus {
  outline: none;
  border-color: var(--accent, var(--border));
}
.sidebar-search-clear {
  position: absolute;
  top: 50%;
  right: 4px;
  transform: translateY(-50%);
  width: 20px;
  height: 20px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: none;
  border-radius: var(--radius-sm);
  color: var(--text-dim);
  cursor: pointer;
  font-size: 14px;
  line-height: 1;
}
.sidebar-search-clear:hover {
  background: var(--bg-hover);
  color: var(--text);
}
.sidebar-search-clear:focus-visible {
  outline: 2px solid var(--accent, var(--border));
  outline-offset: -2px;
}
.sidebar-search-clear:active {
  transform: translateY(-50%) scale(0.92);
}
/* Models-section filter input. .dialog-content is a stretch flex column, so
   the input is already full-width — spacing only. */
.model-search {
  margin-bottom: 10px;
}
/* Language Inference system-prompt textarea — full-width, theme-styled. */
.llm-system-prompt {
  width: 100%;
  max-width: 100%;
  display: block;
  margin-bottom: 8px;
  resize: vertical;
  background: var(--bg-panel);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 8px;
  font: inherit;
}
.llm-system-prompt:focus {
  outline: none;
  border-color: var(--accent, var(--border));
}
/* Family system-prompt selector — block-level spacing to match the kv
   selects; the width itself is set inline at the use site. */
.llm-family-select {
  display: block;
  margin-bottom: 10px;
}
.provider-group h5 {
  margin: 10px 0 2px;
  font-size: 12px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--text-dim);
}
.quant-tag {
  font-size: 11px;
  color: var(--text-dim);
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 0 6px;
}
/* Custom family tag (hub.json model_families[].tags) — warm amber tone,
   distinct from the neutral quant tag and the accent-colored access badge. */
.family-tag {
  font-size: 11px;
  color: var(--family-tag);
  background: var(--bg-panel);
  border: 1px solid var(--family-tag);
  border-radius: var(--radius-sm);
  padding: 0 6px;
  white-space: nowrap;
}
/* Auth/access marker: same tag shape as .quant-tag but in the accent color
   so it draws the eye. Covers BOTH the CivitAI source badge and the hub.json
   `access` badge ('Auth' / 'Gated'). Hover for where to configure the token. */
.auth-tag {
  font-size: 11px;
  color: var(--accent);
  background: var(--bg-panel);
  border: 1px solid var(--accent);
  border-radius: var(--radius-sm);
  padding: 0 6px;
  white-space: nowrap;
}
.about-section {
  display: flex;
  justify-content: center;
  margin-bottom: 12px;
}
.about-logo {
  max-width: 260px;
  width: 100%;
  height: auto;
  object-fit: contain;
}
.about-section {
  display: flex;
  justify-content: center;
  margin-bottom: 12px;
}
.about-logo {
  max-width: 260px;
  width: 100%;
  height: auto;
  object-fit: contain;
}
.about-footer {
  margin-top: 16px;
  text-align: right;
  color: #736f6f;
  font-size: 12px;
}
.about-link {
  color: #4ec9b0;
  text-decoration: none;
}
.about-link:hover {
  color: #3ba994;
  text-decoration: underline;
}
.kv {
  width: 100%;
  border-collapse: collapse;
}
.kv td {
  padding: 6px 8px;
  border-bottom: 1px solid var(--border);
  vertical-align: top;
}
.kv td:first-child {
  color: var(--text-dim);
  width: 160px;
}
.kv td select,
.kv td input[type="text"] {
  margin-right: 8px;
}
.release-notes :deep(h2) {
  margin-top: 24px;
  font-size: 16px;
}
.release-notes :deep(h2:first-of-type) {
  margin-top: 0;
}
.release-notes :deep(h3) {
  margin-top: 16px;
  font-size: 14px;
}
.release-notes :deep(p) {
  margin: 8px 0;
}
.release-notes :deep(ul) {
  margin: 8px 0;
  padding-left: 20px;
}
.release-notes :deep(li) {
  margin: 6px 0;
}
.release-notes :deep(strong) {
  color: var(--text);
}
.release-notes :deep(code) {
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: 3px;
  padding: 1px 4px;
  font-family: 'Cascadia Code', 'Consolas', monospace;
  font-size: 12px;
}
.release-notes :deep(pre) {
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 8px 10px;
  overflow-x: auto;
  font-size: 12px;
}
.release-notes :deep(pre code) {
  background: none;
  border: none;
  padding: 0;
}
.release-notes :deep(a) {
  color: var(--accent);
}
.release-notes :deep(hr) {
  border: none;
  border-top: 1px solid var(--border);
  margin: 16px 0;
}
.tabs {
  display: flex;
  gap: 6px;
  margin-bottom: 12px;
}
.tabs button.active {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
}
.file-list {
  list-style: none;
  margin: 8px 0 16px;
  padding: 0;
}
.file-list li {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 4px;
  border-bottom: 1px solid var(--border);
  min-width: 0;
}
.dl-entry {
  flex-direction: column;
  align-items: stretch;
}
.file-list li.dl-item {
  align-items: flex-start;
  flex-direction: column;
  gap: 6px;
}
.dl-item-top {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
}
.dl-item-top .mono {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* Hub description line under the model name (Installed + Available lists). */
.dl-item-desc {
  width: 100%;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-dim);
  overflow-wrap: anywhere;
}
.file-list li .mono {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ok-tag {
  color: var(--ok);
  font-size: 12px;
}
/* Hub-configured default badge (Settings → Upscaler rows). */
.default-tag {
  color: var(--accent);
  font-size: 12px;
  border: 1px solid var(--accent);
  border-radius: 999px;
  padding: 0 8px;
}
.dl-btn {
  padding: 3px 10px;
  font-size: 12px;
}
.dl-btn.danger {
  color: var(--danger);
}
.dl-btn.danger:hover {
  background: var(--danger);
  border-color: var(--danger);
  color: #fff;
}
.status-tag {
  font-size: 11px;
  padding: 1px 8px;
  border-radius: var(--radius-sm);
  text-transform: capitalize;
  border: 1px solid var(--border);
  color: var(--text-dim);
  white-space: nowrap;
}
.status-tag.status-downloading {
  color: var(--accent);
  border-color: var(--accent);
}
.status-tag.status-failed {
  color: var(--danger);
  border-color: var(--danger);
}
.dl-entry .row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 4px;
}
.dl-entry .row button {
  flex-shrink: 0;
}
.dl-entry .faint.err {
  color: var(--danger);
}
.faint-link {
  border: none;
  background: none;
  color: var(--text-faint);
  cursor: pointer;
  padding: 0 4px;
  font: inherit;
  vertical-align: baseline;
}
.faint-link:hover {
  color: var(--accent);
}
.faint-json {
  margin: 4px 0 0;
  padding: 8px 10px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  overflow-x: auto;
  font-family: 'Cascadia Code', 'Consolas', monospace;
  font-size: 12px;
  white-space: pre;
}
.dl-progress.grow {
  flex: 1;
  min-width: 160px;
}
.set-default {
  padding: 3px 10px;
  font-size: 12px;
}
.set-default.active {
  background: var(--accent);
  border-color: var(--accent);
  color: #fff;
}
.row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
}
label {
  display: block;
  margin-bottom: 4px;
  font-size: 13px;
}
.dep-dl {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 2px 4px 0;
}
.logs-pre {
  max-height: 420px;
  overflow: auto;
  margin: 0;
  padding: 10px 12px;
  background: var(--bg-panel);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  font-family: Consolas, 'Courier New', monospace;
  font-size: 12px;
  line-height: 1.45;
  white-space: pre-wrap;
  word-break: break-word;
  user-select: text;
}

/* Tokens section */
.token-entry {
  flex-direction: column;
  align-items: stretch;
}
/* .dl-item-top .mono gives every mono span flex: 1; the masked token must
   stay compact (the key takes the remaining width, ellipsized). Same
   specificity as .dl-item-top .mono — later rule wins. */
.token-entry .token-masked {
  flex: 0 0 auto;
  color: var(--text-dim);
}
.token-sub {
  font-size: 12px;
}

/* Accessibility section */
.slider-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
}
.slider-row input[type="range"] {
  flex: 1;
  height: 6px;
  -webkit-appearance: none;
  appearance: none;
  background: transparent;
}
.slider-row input[type="range"]::-webkit-slider-runnable-track {
  height: 4px;
  border-radius: 2px;
  background:
    repeating-linear-gradient(
      to right,
      var(--accent) 0px,
      var(--accent) calc(25% - 2px),
      var(--border) calc(25% - 2px),
      var(--border) calc(25% + 1px),
      transparent calc(25% + 1px),
      transparent 100%
    ),
    var(--bg-panel);
}
.slider-row input[type="range"]::-webkit-slider-thumb {
  -webkit-appearance: none;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--accent);
  border: 2px solid var(--bg-elevated);
  margin-top: -6px;
  cursor: pointer;
}
.slider-row input[type="range"]::-moz-range-track {
  height: 4px;
  border-radius: 2px;
  background: var(--bg-panel);
}
.slider-row input[type="range"]::-moz-range-progress {
  height: 4px;
  border-radius: 2px;
  background: var(--accent);
}
.slider-row input[type="range"]::-moz-range-thumb {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--accent);
  border: 2px solid var(--bg-elevated);
  cursor: pointer;
}
.slider-labels {
  display: flex;
  justify-content: space-between;
  font-size: 11px;
  color: var(--text-faint);
  margin-top: 2px;
}
</style>
