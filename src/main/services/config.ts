/**
 * Myriad Frame — Electron + Vue 3 desktop front-end for sd-cli (stable-diffusion.cpp).
 * Author: Lemuel Raganas
 * License: Apache License 2.0 — permissive; allows use, modification, and distribution
 * (commercial or private) provided the license notice and copyright are preserved.
 */

import { app } from 'electron'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import type {
  AllConfigs,
  ApplicationConfig,
  AudioRuntimeConfig,
  FfmpegConfig,
  HubConfig,
  LlmRuntimeConfig,
  ResolutionConfig,
  ResolutionEntry,
  RuntimeConfig,
  SamplingConfig,
  SamplingFileConfig
} from '@shared/types'
import { dataRoot } from './data'

/**
 * The `configurations/` folder itself.
 * Dev: `<project root>/configurations`. Packaged: `resources/configurations`
 * (via electron-builder extraResources).
 */
export function getAppRoot(): string {
  const candidates = app.isPackaged
    ? [join(process.resourcesPath, 'configurations'), join(process.resourcesPath)]
    : [join(app.getAppPath(), 'configurations'), app.getAppPath()]
  for (const c of candidates) {
    if (existsSync(join(c, 'hub.json'))) return c
  }
  return candidates[0]
}

function readJson<T>(file: string): T {
  const raw = readFileSync(file, 'utf-8').replace(/^\uFEFF/, '')
  return JSON.parse(raw) as T
}

/**
 * App identity from the bundled `configurations/application.json`. App
 * identity ships with the app: no override, no remote check. Throws when
 * missing — same loud-failure contract as `loadHubConfig()` for a file that
 * must always exist in the bundle.
 */
export function loadApplicationConfig(): ApplicationConfig {
  return readJson<ApplicationConfig>(join(getAppRoot(), 'application.json'))
}

// ---------- hub.json override (data/hub.json) ----------

/**
 * Validate a parsed hub config's shape. Returns the first problem found,
 * or `undefined` when the config is valid. Rules:
 * - non-null, **non-array** object (explicit `Array.isArray` check —
 *   `typeof [] === 'object'`, same rationale as the runtime validator)
 * - `updatedOn` is a non-empty string
 * - `model_families` is a **non-empty** array; every entry is an object
 *   with non-empty string `name`, `label`, `type`, `mode`
 * - `providers` is an array (empty allowed — it only drives label
 *   resolution); every entry is an object with non-empty string
 *   `name` and `label`
 * - `repo` is an object containing `vae`, `encoder` (objects; empty records
 *   allowed) and `diffusion` (a **non-empty** array); `vision` is optional —
 *   absent is valid (no diffusion type currently needs a vision model
 *   upstream), present-must-be-valid (an object; empty records allowed)
 * - `repo.vae` values: either a string (legacy plain-URL form — must start
 *   with `https://`) or an object with non-empty string `url` (must start
 *   with `https://`) and non-empty string `default`; optional string
 *   `provider`
 * - `repo.encoder` values: objects with non-empty string `url` (`https://`)
 *   and **either** a non-empty string `default` (single-file encoder) **or**
 *   a non-empty `defaults` array of `{ file, use_as }` objects (multi-file
 *   encoder bundle). Each `defaults[]` item needs non-empty string `file`
 *   and `use_as` matching `^[A-Za-z0-9][A-Za-z0-9_-]*$` (no leading dash —
 *   it is interpolated into a `--<use_as>` CLI flag); duplicate `use_as`
 *   values and duplicate file basenames within one array are rejected (both
 *   would collide at spawn / on disk). Optional string `provider` / `label`;
 *   optional non-empty string `path` (repo-relative folder restricting the
 *   hub scan to that folder's direct files; '/' restricts it to the repo
 *   root's direct files)
 * - `repo.vision` values: objects with non-empty string `url` (`https://`)
 *   and non-empty string `default`; optional string `provider` / `label`
 * - `repo.diffusion` entries: objects with non-empty string `provider`,
 *   `name`, `label`, `inference_type`, `quant_type`, `family`,
 *   `url` (`https://`); optional string `description`; optional non-empty
 *   string `path` (repo-relative folder restricting the hub scan to that
 *   folder's direct files; '/' restricts it to the repo root's direct files);
 *   optional `model_version_ids` (CivitAI version filter — absent or null
 *   means no filter; otherwise a non-empty array of positive integers)
 * - `repo.lora` is optional — absent is valid (older overrides keep working);
 *   present must be an array (empty allowed) of objects with non-empty string
 *   `provider`, `label`, `url` (`https://`) and a non-empty array
 *   `families` of non-empty strings; optional string `description`; optional non-empty string
 *   `path`; optional `model_version_ids` (same rule as diffusion); optional
 *   string `source` / `domain`
 * - `default` is a repo-relative path *or* full URL in practice — only a
 *   non-empty string is required, never an `https://` prefix
 *
 * Deliberately lenient on unknown keys (same philosophy as
 * `validateRuntimeConfig`): a typo'd upstream key is ignored by consumers
 * rather than blocking every update.
 */
/**
 * Validate the split-file shape on a hub entry object (`vo`): when
 * `default_split_files` is present it must be a non-empty array of non-empty
 * strings, it MUST carry a non-empty `default_split_file_name`, and it MUST
 * NOT coexist with a `default` or a `defaults[]` bundle (the split-file entry
 * is the default — design decision #2). Returns an error message when invalid,
 * or undefined when the entry carries no split shape (unchanged).
 */
function validateSplitShape(vo: Record<string, unknown>, section: string): string | undefined {
  const splitRaw: unknown = vo['default_split_files']
  if (splitRaw === undefined) return undefined
  if (!Array.isArray(splitRaw)) {
    return `${section}.default_split_files must be an array when present`
  }
  const files = splitRaw as unknown[]
  if (files.length === 0) {
    return `${section}.default_split_files must be a non-empty array when present`
  }
  for (let i = 0; i < files.length; i++) {
    if (typeof files[i] !== 'string' || files[i] === '') {
      return `${section}.default_split_files[${i}] must be a non-empty string`
    }
  }
  const name = vo['default_split_file_name']
  if (typeof name !== 'string' || name === '') {
    return `${section}.default_split_file_name must be a non-empty string when default_split_files is present`
  }
  // Mutual exclusion with `default` (design decision #2).
  if (typeof vo['default'] === 'string' && vo['default'] !== '') {
    return `${section}.default_split_files must not coexist with a non-empty "default"`
  }
  // Mutual exclusion with the encoder `defaults[]` bundle: the split branch
  // `continue`s before bundle handling, so a combined entry would silently
  // drop the bundle files.
  if (vo['defaults'] !== undefined) {
    return `${section}.default_split_files must not coexist with a "defaults" bundle`
  }
  return undefined
}

export function validateHubConfig(cfg: unknown): string | undefined {
  if (cfg === null || typeof cfg !== 'object' || Array.isArray(cfg)) {
    return 'hub config must be a JSON object'
  }
  const obj = cfg as Record<string, unknown>

  if (typeof obj['updatedOn'] !== 'string' || obj['updatedOn'] === '') {
    return 'hub config "updatedOn" must be a non-empty string'
  }

  const dms = obj['model_families']
  if (!Array.isArray(dms) || dms.length === 0) {
    return 'hub config "model_families" must be a non-empty array'
  }
  for (let i = 0; i < dms.length; i++) {
    const dm = dms[i]
    if (dm === null || typeof dm !== 'object' || Array.isArray(dm)) {
      return `model_families[${i}] must be an object`
    }
    const d = dm as Record<string, unknown>
    for (const key of ['name', 'label', 'type'] as const) {
      const v = d[key]
      if (typeof v !== 'string' || v === '') {
        return `model_families[${i}].${key} must be a non-empty string`
      }
    }
    // `mode` is legacy-optional: the shipped hub.json no longer carries it,
    // but older overrides still may.
    if (d['mode'] !== undefined && typeof d['mode'] !== 'string') {
      return `model_families[${i}].mode must be a string when present`
    }
    // `access` is optional: 'auth' (token required) or 'gated' (token + ToS
    // acceptance on the model page); null/absent = freely downloadable.
    // Anything else is a typo that would silently no-op the badge — reject it.
    if (
      d['access'] !== undefined &&
      d['access'] !== null &&
      d['access'] !== 'auth' &&
      d['access'] !== 'gated'
    ) {
      return `model_families[${i}].access must be "auth" or "gated" (or null) when present`
    }
  }

  const providers = obj['providers']
  if (!Array.isArray(providers)) {
    return 'hub config "providers" must be an array'
  }
  for (let i = 0; i < providers.length; i++) {
    const p = providers[i]
    if (p === null || typeof p !== 'object' || Array.isArray(p)) {
      return `providers[${i}] must be an object`
    }
    const po = p as Record<string, unknown>
    for (const key of ['name', 'label'] as const) {
      const v = po[key]
      if (typeof v !== 'string' || v === '') {
        return `providers[${i}].${key} must be a non-empty string`
      }
    }
  }

  // inference_types — optional; present-must-be-valid (per-type
  // { text_input: boolean, accepts: string[] | null }).
  const inferenceTypes = obj['inference_types']
  if (inferenceTypes !== undefined) {
    if (inferenceTypes === null || typeof inferenceTypes !== 'object' || Array.isArray(inferenceTypes)) {
      return 'hub config "inference_types" must be an object when present'
    }
    for (const [key, v] of Object.entries(inferenceTypes as Record<string, unknown>)) {
      if (v === null || typeof v !== 'object' || Array.isArray(v)) {
        return `inference_types["${key}"] must be an object`
      }
      const io = v as Record<string, unknown>
      if (typeof io['text_input'] !== 'boolean') {
        return `inference_types["${key}"].text_input must be a boolean`
      }
      if (
        io['accepts'] !== null &&
        io['accepts'] !== undefined &&
        !Array.isArray(io['accepts'])
      ) {
        return `inference_types["${key}"].accepts must be an array or null`
      }
    }
  }

  const repo = obj['repo']
  if (repo === null || typeof repo !== 'object' || Array.isArray(repo)) {
    return 'hub config "repo" must be an object'
  }
  const repoObj = repo as Record<string, unknown>

  // Optional: absent is valid; present-must-be-valid (repo.gated â€” gate tags
  // for individual HuggingFace repos).
  const gated = repoObj['gated']
  if (gated !== undefined) {
    if (!Array.isArray(gated)) return 'repo.gated must be an array'
    for (let i = 0; i < gated.length; i++) {
      const g = gated[i]
      if (g === null || typeof g !== 'object' || Array.isArray(g)) {
        return `repo.gated[${i}] must be an object`
      }
      const go = g as Record<string, unknown>
      if (typeof go['url'] !== 'string' || go['url'] === '') {
        return `repo.gated[${i}].url must be a non-empty string`
      }
      if (!Array.isArray(go['type']) || go['type'].length === 0) {
        return `repo.gated[${i}].type must be a non-empty array`
      }
      for (const t of go['type'] as unknown[]) {
        if (t !== 'token:tos' && t !== 'token:auth') {
          return `repo.gated[${i}].type must contain only "token:tos" or "token:auth"`
        }
      }
    }
  }

  const vae = repoObj['vae']
  if (vae === null || typeof vae !== 'object' || Array.isArray(vae)) {
    return 'hub config "repo.vae" must be an object'
  }
  for (const [key, v] of Object.entries(vae as Record<string, unknown>)) {
    // Legacy plain-URL form (the `HubVaeEntry | string` union arm).
    if (typeof v === 'string') {
      if (!v.startsWith('https://')) {
        return `repo.vae["${key}"] url must start with https://`
      }
      continue
    }
    if (v === null || typeof v !== 'object' || Array.isArray(v)) {
      return `repo.vae["${key}"] must be a url string or an object`
    }
    const vo = v as Record<string, unknown>
    if (
      typeof vo['url'] !== 'string' ||
      vo['url'] === '' ||
      !vo['url'].startsWith('https://')
    ) {
      return `repo.vae["${key}"].url must be a non-empty string starting with https://`
    }
    // Split-file shape: `default_split_files` + `default_split_file_name`
    // replaces the single `default` (mutually exclusive — see the shared
    // validator).
    const splitErr = validateSplitShape(vo, `repo.vae["${key}"]`)
    if (splitErr) return splitErr
    if (vo['default_split_files'] === undefined && (typeof vo['default'] !== 'string' || vo['default'] === '')) {
      return `repo.vae["${key}"].default must be a non-empty string (or carry a default_split_files split shape)`
    }
    if (vo['provider'] !== undefined && typeof vo['provider'] !== 'string') {
      return `repo.vae["${key}"].provider must be a string when present`
    }
    if (vo['path'] !== undefined && typeof vo['path'] !== 'string') {
      return `repo.vae["${key}"].path must be a string when present`
    }
  }

  const encoder = repoObj['encoder']
  if (encoder === null || typeof encoder !== 'object' || Array.isArray(encoder)) {
    return 'hub config "repo.encoder" must be an object'
  }
  for (const [key, v] of Object.entries(encoder as Record<string, unknown>)) {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) {
      return `repo.encoder["${key}"] must be an object`
    }
    const eo = v as Record<string, unknown>
    if (
      typeof eo['url'] !== 'string' ||
      eo['url'] === '' ||
      !eo['url'].startsWith('https://')
    ) {
      return `repo.encoder["${key}"].url must be a non-empty string starting with https://`
    }
    // Split-file shape: `default_split_files` + `default_split_file_name`
    // replaces the single `default` (mutually exclusive with `default` and
    // with the `defaults[]` bundle — see the shared validator).
    const splitErr = validateSplitShape(eo, `repo.encoder["${key}"]`)
    if (splitErr) return splitErr
    // Single-file (`default`) or bundle (`defaults`) — exactly one of the two
    // shapes is required; both may coexist (the catalog then emits entries for
    // both), but neither may be malformed. When the split shape is present the
    // `default`/`defaults` requirement is waived (the split entry is default).
    const defaultOk = typeof eo['default'] === 'string' && eo['default'] !== ''
    const defaultsRaw: unknown = eo['defaults']
    const defaultsOk = Array.isArray(defaultsRaw) && defaultsRaw.length > 0
    if (!defaultOk && !defaultsOk && eo['default_split_files'] === undefined) {
      return `repo.encoder["${key}"] must carry a non-empty "default" string, a non-empty "defaults" array, or a default_split_files split shape`
    }
    // Validate the bundle whenever the key is present — even alongside a
    // valid `default` — so a malformed bundle is never silently half-consumed.
    if (defaultsRaw !== undefined) {
      if (!defaultsOk) {
        return `repo.encoder["${key}"].defaults must be a non-empty array when present`
      }
      const seenUseAs = new Set<string>()
      const seenBase = new Set<string>()
      for (let j = 0; j < (defaultsRaw as unknown[]).length; j++) {
        const item = (defaultsRaw as unknown[])[j]
        if (item === null || typeof item !== 'object' || Array.isArray(item)) {
          return `repo.encoder["${key}"].defaults[${j}] must be an object`
        }
        const io = item as Record<string, unknown>
        if (typeof io['file'] !== 'string' || io['file'] === '') {
          return `repo.encoder["${key}"].defaults[${j}].file must be a non-empty string`
        }
        const ua = io['use_as']
        if (typeof ua !== 'string' || ua === '' || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(ua)) {
          return `repo.encoder["${key}"].defaults[${j}].use_as must be a non-empty string matching ^[A-Za-z0-9][A-Za-z0-9_-]*$`
        }
        if (seenUseAs.has(ua)) {
          return `repo.encoder["${key}"].defaults[${j}].use_as "${ua}" is duplicated`
        }
        seenUseAs.add(ua)
        // Duplicate basenames would collide in both the catalog id
        // (`encoder:<dt>:<basename>`) and the on-disk file name (`downloadModel`
        // derives it from the URL basename), so the second file could never be
        // resolved by `pathFor()`. Case-insensitive: Windows FS is case-folded.
        const base = (io['file'] as string).split('/').pop() ?? ''
        if (base !== '') {
          const low = base.toLowerCase()
          if (seenBase.has(low)) {
            return `repo.encoder["${key}"].defaults[${j}] duplicates basename "${base}"`
          }
          seenBase.add(low)
        }
      }
    }
    if (eo['provider'] !== undefined && typeof eo['provider'] !== 'string') {
      return `repo.encoder["${key}"].provider must be a string when present`
    }
    if (eo['label'] !== undefined && typeof eo['label'] !== 'string') {
      return `repo.encoder["${key}"].label must be a string when present`
    }
    if (eo['path'] !== undefined && typeof eo['path'] !== 'string') {
      return `repo.encoder["${key}"].path must be a string when present`
    }
    // Entry-level `use_as` — the CLI flag for the SINGLE-file (`default`)
    // shape (e.g. `t5xxl` for the wan umt5-xxl encoder). Same flag-safe
    // grammar as `defaults[].use_as`.
    const ua = eo['use_as']
    if (ua !== undefined && (typeof ua !== 'string' || ua === '' || !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(ua))) {
      return `repo.encoder["${key}"].use_as must be a non-empty string matching ^[A-Za-z0-9][A-Za-z0-9_-]*$`
    }
  }

  // Optional: absent is valid; present-must-be-valid.
  const vision = repoObj['vision']
  if (vision !== undefined) {
    if (vision === null || typeof vision !== 'object' || Array.isArray(vision)) {
      return 'hub config "repo.vision" must be an object when present'
    }
    for (const [key, v] of Object.entries(vision as Record<string, unknown>)) {
      if (v === null || typeof v !== 'object' || Array.isArray(v)) {
        return `repo.vision["${key}"] must be an object`
      }
      const vo = v as Record<string, unknown>
      if (
        typeof vo['url'] !== 'string' ||
        vo['url'] === '' ||
        !vo['url'].startsWith('https://')
      ) {
        return `repo.vision["${key}"].url must be a non-empty string starting with https://`
      }
      // Split-file shape: `default_split_files` + `default_split_file_name`
      // replaces the single `default` (mutually exclusive — see the shared
      // validator).
      const splitErr = validateSplitShape(vo, `repo.vision["${key}"]`)
      if (splitErr) return splitErr
      if (vo['default_split_files'] === undefined && (typeof vo['default'] !== 'string' || vo['default'] === '')) {
        return `repo.vision["${key}"].default must be a non-empty string (or carry a default_split_files split shape)`
      }
      if (vo['provider'] !== undefined && typeof vo['provider'] !== 'string') {
        return `repo.vision["${key}"].provider must be a string when present`
      }
      if (vo['label'] !== undefined && typeof vo['label'] !== 'string') {
        return `repo.vision["${key}"].label must be a string when present`
      }
    }
  }

  // Optional: absent is valid; present-must-be-valid.
  const tokenizer = repoObj['tokenizer']
  if (tokenizer !== undefined) {
    if (tokenizer === null || typeof tokenizer !== 'object' || Array.isArray(tokenizer)) {
      return 'hub config "repo.tokenizer" must be an object when present'
    }
    for (const [key, t] of Object.entries(tokenizer as Record<string, unknown>)) {
      if (t === null || typeof t !== 'object' || Array.isArray(t)) {
        return `repo.tokenizer["${key}"] must be an object`
      }
      const to = t as Record<string, unknown>
      if (
        typeof to['url'] !== 'string' ||
        to['url'] === '' ||
        !to['url'].startsWith('https://')
      ) {
        return `repo.tokenizer["${key}"].url must be a non-empty string starting with https://`
      }
      if (typeof to['default'] !== 'string' || to['default'] === '') {
        return `repo.tokenizer["${key}"].default must be a non-empty string`
      }
      if (to['provider'] !== undefined && typeof to['provider'] !== 'string') {
        return `repo.tokenizer["${key}"].provider must be a string when present`
      }
      if (to['label'] !== undefined && typeof to['label'] !== 'string') {
        return `repo.tokenizer["${key}"].label must be a string when present`
      }
    }
  }

  // Optional: absent is valid; present-must-be-valid (wav2vec2 audio encoder
  // for Wan2.2 S2V — same rules as repo.tokenizer).
  const audioEncoder = repoObj['audio_encoder']
  if (audioEncoder !== undefined) {
    if (audioEncoder === null || typeof audioEncoder !== 'object' || Array.isArray(audioEncoder)) {
      return 'hub config "repo.audio_encoder" must be an object when present'
    }
    for (const [key, v] of Object.entries(audioEncoder as Record<string, unknown>)) {
      if (v === null || typeof v !== 'object' || Array.isArray(v)) {
        return `repo.audio_encoder["${key}"] must be an object`
      }
      const vo = v as Record<string, unknown>
      if (
        typeof vo['url'] !== 'string' ||
        vo['url'] === '' ||
        !vo['url'].startsWith('https://')
      ) {
        return `repo.audio_encoder["${key}"].url must be a non-empty string starting with https://`
      }
      // Split-file shape: `default_split_files` + `default_split_file_name`
      // replaces the single `default` (mutually exclusive — see the shared
      // validator).
      const splitErr = validateSplitShape(vo, `repo.audio_encoder["${key}"]`)
      if (splitErr) return splitErr
      if (vo['default_split_files'] === undefined && (typeof vo['default'] !== 'string' || vo['default'] === '')) {
        return `repo.audio_encoder["${key}"].default must be a non-empty string (or carry a default_split_files split shape)`
      }
      if (vo['provider'] !== undefined && typeof vo['provider'] !== 'string') {
        return `repo.audio_encoder["${key}"].provider must be a string when present`
      }
      if (vo['label'] !== undefined && typeof vo['label'] !== 'string') {
        return `repo.audio_encoder["${key}"].label must be a string when present`
      }
    }
  }

  // Optional: absent is valid; present-must-be-valid (LTX 2.5 audio VAE —
  // same rules as repo.audio_encoder, plus the optional source/domain
  // overrides the other repo sections accept).
  const audioVae = repoObj['audio_vae']
  if (audioVae !== undefined) {
    if (audioVae === null || typeof audioVae !== 'object' || Array.isArray(audioVae)) {
      return 'hub config "repo.audio_vae" must be an object when present'
    }
    for (const [key, v] of Object.entries(audioVae as Record<string, unknown>)) {
      if (v === null || typeof v !== 'object' || Array.isArray(v)) {
        return `repo.audio_vae["${key}"] must be an object`
      }
      const vo = v as Record<string, unknown>
      if (
        typeof vo['url'] !== 'string' ||
        vo['url'] === '' ||
        !vo['url'].startsWith('https://')
      ) {
        return `repo.audio_vae["${key}"].url must be a non-empty string starting with https://`
      }
      // Split-file shape: `default_split_files` + `default_split_file_name`
      // replaces the single `default` (mutually exclusive — see the shared
      // validator).
      const splitErr = validateSplitShape(vo, `repo.audio_vae["${key}"]`)
      if (splitErr) return splitErr
      if (vo['default_split_files'] === undefined && (typeof vo['default'] !== 'string' || vo['default'] === '')) {
        return `repo.audio_vae["${key}"].default must be a non-empty string (or carry a default_split_files split shape)`
      }
      if (vo['provider'] !== undefined && typeof vo['provider'] !== 'string') {
        return `repo.audio_vae["${key}"].provider must be a string when present`
      }
      if (vo['label'] !== undefined && typeof vo['label'] !== 'string') {
        return `repo.audio_vae["${key}"].label must be a string when present`
      }
      if (vo['source'] !== undefined && typeof vo['source'] !== 'string') {
        return `repo.audio_vae["${key}"].source must be a string when present`
      }
      if (vo['domain'] !== undefined && typeof vo['domain'] !== 'string') {
        return `repo.audio_vae["${key}"].domain must be a string when present`
      }
    }
  }

  // Optional: absent is valid; present-must-be-valid (LTX 2.5 spatial latent
  // upscaler — same rules as repo.audio_encoder, plus the optional
  // source/domain overrides the other repo sections accept).
  const latentUpscaler = repoObj['latent_upscaler']
  if (latentUpscaler !== undefined) {
    if (latentUpscaler === null || typeof latentUpscaler !== 'object' || Array.isArray(latentUpscaler)) {
      return 'hub config "repo.latent_upscaler" must be an object when present'
    }
    for (const [key, v] of Object.entries(latentUpscaler as Record<string, unknown>)) {
      if (v === null || typeof v !== 'object' || Array.isArray(v)) {
        return `repo.latent_upscaler["${key}"] must be an object`
      }
      const vo = v as Record<string, unknown>
      if (
        typeof vo['url'] !== 'string' ||
        vo['url'] === '' ||
        !vo['url'].startsWith('https://')
      ) {
        return `repo.latent_upscaler["${key}"].url must be a non-empty string starting with https://`
      }
      if (typeof vo['default'] !== 'string' || vo['default'] === '') {
        return `repo.latent_upscaler["${key}"].default must be a non-empty string`
      }
      if (vo['provider'] !== undefined && typeof vo['provider'] !== 'string') {
        return `repo.latent_upscaler["${key}"].provider must be a string when present`
      }
      if (vo['label'] !== undefined && typeof vo['label'] !== 'string') {
        return `repo.latent_upscaler["${key}"].label must be a string when present`
      }
      if (vo['source'] !== undefined && typeof vo['source'] !== 'string') {
        return `repo.latent_upscaler["${key}"].source must be a string when present`
      }
      if (vo['domain'] !== undefined && typeof vo['domain'] !== 'string') {
        return `repo.latent_upscaler["${key}"].domain must be a string when present`
      }
    }
  }

  // Optional: absent is valid; present-must-be-valid (ACE-Step embedding —
  // same rules as repo.audio_vae: url/provider/label/source/domain +
  // default-or-split-shape). Keyed by the `requires.from` value (e.g.
  // 'qwen3_embedding_0_6b') — the same resolution-key contract every other
  // repo section follows.
  const embedding = repoObj['embedding']
  if (embedding !== undefined) {
    if (embedding === null || typeof embedding !== 'object' || Array.isArray(embedding)) {
      return 'hub config "repo.embedding" must be an object when present'
    }
    for (const [key, v] of Object.entries(embedding as Record<string, unknown>)) {
      if (v === null || typeof v !== 'object' || Array.isArray(v)) {
        return `repo.embedding["${key}"] must be an object`
      }
      const vo = v as Record<string, unknown>
      if (
        typeof vo['url'] !== 'string' ||
        vo['url'] === '' ||
        !vo['url'].startsWith('https://')
      ) {
        return `repo.embedding["${key}"].url must be a non-empty string starting with https://`
      }
      // Split-file shape: `default_split_files` + `default_split_file_name`
      // replaces the single `default` (mutually exclusive — see the shared
      // validator).
      const splitErr = validateSplitShape(vo, `repo.embedding["${key}"]`)
      if (splitErr) return splitErr
      if (vo['default_split_files'] === undefined && (typeof vo['default'] !== 'string' || vo['default'] === '')) {
        return `repo.embedding["${key}"].default must be a non-empty string (or carry a default_split_files split shape)`
      }
      if (vo['provider'] !== undefined && typeof vo['provider'] !== 'string') {
        return `repo.embedding["${key}"].provider must be a string when present`
      }
      if (vo['label'] !== undefined && typeof vo['label'] !== 'string') {
        return `repo.embedding["${key}"].label must be a string when present`
      }
      if (vo['source'] !== undefined && typeof vo['source'] !== 'string') {
        return `repo.embedding["${key}"].source must be a string when present`
      }
      if (vo['domain'] !== undefined && typeof vo['domain'] !== 'string') {
        return `repo.embedding["${key}"].domain must be a string when present`
      }
    }
  }

  // Optional: absent is valid; present-must-be-valid (pixel upscaler —
  // ESRGAN models for `sd-cli -M upscale`). DIFFERENT from the other repo
  // sections: a GROUP → ARRAY map (group key = the catalog family, e.g.
  // 'esregan'), each member an entry with a required `default` file.
  const pixelUpscaler = repoObj['pixel_upscaler']
  if (pixelUpscaler !== undefined) {
    if (pixelUpscaler === null || typeof pixelUpscaler !== 'object' || Array.isArray(pixelUpscaler)) {
      return 'hub config "repo.pixel_upscaler" must be an object when present'
    }
    for (const [key, arr] of Object.entries(pixelUpscaler as Record<string, unknown>)) {
      if (!Array.isArray(arr)) {
        return `repo.pixel_upscaler["${key}"] must be an array`
      }
      for (let i = 0; i < arr.length; i++) {
        const v = arr[i]
        if (v === null || typeof v !== 'object' || Array.isArray(v)) {
          return `repo.pixel_upscaler["${key}"][${i}] must be an object`
        }
        const vo = v as Record<string, unknown>
        if (
          typeof vo['url'] !== 'string' ||
          vo['url'] === '' ||
          !vo['url'].startsWith('https://')
        ) {
          return `repo.pixel_upscaler["${key}"][${i}].url must be a non-empty string starting with https://`
        }
        if (typeof vo['default'] !== 'string' || vo['default'] === '') {
          return `repo.pixel_upscaler["${key}"][${i}].default must be a non-empty string`
        }
        if (vo['provider'] !== undefined && typeof vo['provider'] !== 'string') {
          return `repo.pixel_upscaler["${key}"][${i}].provider must be a string when present`
        }
        if (vo['label'] !== undefined && typeof vo['label'] !== 'string') {
          return `repo.pixel_upscaler["${key}"][${i}].label must be a string when present`
        }
        if (vo['description'] !== undefined && typeof vo['description'] !== 'string') {
          return `repo.pixel_upscaler["${key}"][${i}].description must be a string when present`
        }
        if (vo['path'] !== undefined) {
          const p = vo['path']
          if (typeof p !== 'string' || p.trim() === '') {
            return `repo.pixel_upscaler["${key}"][${i}].path must be a non-empty string when present`
          }
        }
        if (vo['source'] !== undefined && typeof vo['source'] !== 'string') {
          return `repo.pixel_upscaler["${key}"][${i}].source must be a string when present`
        }
        if (vo['domain'] !== undefined && typeof vo['domain'] !== 'string') {
          return `repo.pixel_upscaler["${key}"][${i}].domain must be a string when present`
        }
      }
    }
  }

  const diffusion = repoObj['diffusion']
  if (!Array.isArray(diffusion) || diffusion.length === 0) {
    return 'hub config "repo.diffusion" must be a non-empty array'
  }
  for (let i = 0; i < diffusion.length; i++) {
    const d = diffusion[i]
    if (d === null || typeof d !== 'object' || Array.isArray(d)) {
      return `repo.diffusion[${i}] must be an object`
    }
    const dobj = d as Record<string, unknown>
    for (const key of [
      'provider',
      'name',
      'label',
      'inference_type',
      'quant_type',
      'family'
    ] as const) {
      const v = dobj[key]
      if (typeof v !== 'string' || v === '') {
        return `repo.diffusion[${i}].${key} must be a non-empty string`
      }
    }
    const url = dobj['url']
    if (typeof url !== 'string' || url === '' || !url.startsWith('https://')) {
      return `repo.diffusion[${i}].url must be a non-empty string starting with https://`
    }
    if (dobj['description'] !== undefined && typeof dobj['description'] !== 'string') {
      return `repo.diffusion[${i}].description must be a string when present`
    }
    if (dobj['path'] !== undefined) {
      const p = dobj['path']
      if (typeof p !== 'string' || p.trim() === '') {
        return `repo.diffusion[${i}].path must be a non-empty string when present`
      }
    }
    // Optional CivitAI version filter: absent or null = no filter; present =
    // a non-empty array of positive-integer version ids.
    const mvid = dobj['model_version_ids']
    if (mvid !== undefined && mvid !== null) {
      if (!Array.isArray(mvid) || mvid.length === 0) {
        return `repo.diffusion[${i}].model_version_ids must be a non-empty array when present`
      }
      for (let j = 0; j < mvid.length; j++) {
        const v = mvid[j]
        if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0) {
          return `repo.diffusion[${i}].model_version_ids[${j}] must be a positive integer`
        }
      }
    }
    // Optional pagination cap (HuggingFace entries): absent or null = default
    // 1-page scan; present = a positive integer.
    const mp = dobj['max_page']
    if (mp !== undefined && mp !== null) {
      if (typeof mp !== 'number' || !Number.isInteger(mp) || mp <= 0) {
        return `repo.diffusion[${i}].max_page must be a positive integer when present`
      }
    }
    // Optional static multi-file catalog (WAN MoE pairs): one item = one
    // selectable quant = the files of that quant and the CLI slot each is
    // passed under. `use_as` is validated against the CLOSED set of slots
    // buildArgs maps to real flags.
    const cat = dobj['catalog']
    if (cat !== undefined && cat !== null) {
      if (!Array.isArray(cat) || cat.length === 0) {
        return `repo.diffusion[${i}].catalog must be a non-empty array when present`
      }
      for (let j = 0; j < cat.length; j++) {
        const item = cat[j]
        if (item === null || typeof item !== 'object' || Array.isArray(item)) {
          return `repo.diffusion[${i}].catalog[${j}] must be an object`
        }
        const io = item as Record<string, unknown>
        for (const key of ['name', 'label'] as const) {
          const v = io[key]
          if (typeof v !== 'string' || v === '') {
            return `repo.diffusion[${i}].catalog[${j}].${key} must be a non-empty string`
          }
        }
        const items = io['items']
        if (!Array.isArray(items) || items.length === 0) {
          return `repo.diffusion[${i}].catalog[${j}].items must be a non-empty array`
        }
        const seenBase = new Set<string>()
        for (let k = 0; k < items.length; k++) {
          const f = items[k]
          if (f === null || typeof f !== 'object' || Array.isArray(f)) {
            return `repo.diffusion[${i}].catalog[${j}].items[${k}] must be an object`
          }
          const fo = f as Record<string, unknown>
          if (typeof fo['file'] !== 'string' || fo['file'] === '') {
            return `repo.diffusion[${i}].catalog[${j}].items[${k}].file must be a non-empty string`
          }
          // Optional: absent/null degrades to the primary slot at consumption
          // time (hub.ts stamps 'diffusion-model'); when present it must be a
          // member of the closed set buildArgs maps to real flags.
          const ua = fo['use_as']
          if (
            ua !== undefined &&
            ua !== null &&
            (typeof ua !== 'string' ||
              !(['diffusion-model', 'high_noise_diffusion_model'] as string[]).includes(ua))
          ) {
            return `repo.diffusion[${i}].catalog[${j}].items[${k}].use_as must be "diffusion-model" or "high_noise_diffusion_model"`
          }
          // Duplicate basenames within one item would collide on disk
          // (case-insensitive: Windows FS is case-folded).
          const base = (fo['file'] as string).split('/').pop() ?? ''
          if (base !== '') {
            const low = base.toLowerCase()
            if (seenBase.has(low)) {
              return `repo.diffusion[${i}].catalog[${j}].items[${k}] duplicates basename "${base}"`
            }
            seenBase.add(low)
          }
        }
      }
    }
    // Optional requires block: the diffusion family each companion model
    // resolves from (e.g. wan2_2_t2v requires the wan2_1 VAE + encoder).
    // EVERY kind accepts the scalar { from } form OR an array of
    // { from, use_as } pairs — one companion file per item (each from a
    // possibly different family, emitted as its own --<use_as> flag at spawn).
    const req = dobj['requires']
    if (req !== undefined && req !== null) {
      if (req === null || typeof req !== 'object' || Array.isArray(req)) {
        return `repo.diffusion[${i}].requires must be an object when present`
      }
      for (const [kind, v] of Object.entries(req as Record<string, unknown>)) {
        if (
          ![
            'vae',
            'encoder',
            'audio_encoder',
            'vision',
            'tokenizer',
            'audio_vae',
            'latent_upscaler',
            'embedding'
          ].includes(kind)
        ) {
          return `repo.diffusion[${i}].requires.${kind} is not a known companion kind`
        }
        // Unified scalar-or-array for ALL kinds: scalar { from } OR an array
        // of { from, use_as } objects — both allowed.
        const entries = Array.isArray(v) ? v : [v]
        for (let j = 0; j < entries.length; j++) {
          const item = entries[j]
          if (item === null || typeof item !== 'object' || Array.isArray(item)) {
            return `repo.diffusion[${i}].requires.${kind} must be an object or an array of objects`
          }
          const io = item as Record<string, unknown>
          if (typeof io['from'] !== 'string' || io['from'] === '') {
            return `repo.diffusion[${i}].requires.${kind}[${j}].from must be a non-empty string`
          }
          if (io['use_as'] !== undefined) {
            if (typeof io['use_as'] !== 'string' || io['use_as'] === '') {
              return `repo.diffusion[${i}].requires.${kind}[${j}].use_as must be a non-empty string when present`
            }
          }
        }
      }
    }
    // Optional entry-level dependencies block (yue2): companion files that
    // live in the SAME repo and must land BESIDE the quant GGUFs. `vae` is a
    // catalog-shaped VAE list (url required; catalog[] items follow the
    // repo.diffusion[].catalog[] rules); `others[]` are direct sidecar URLs
    // fanned out at download time (url + dirname required).
    const deps = dobj['dependencies']
    if (deps !== undefined && deps !== null) {
      if (typeof deps !== 'object' || Array.isArray(deps)) {
        return `repo.diffusion[${i}].dependencies must be an object when present`
      }
      const drow = deps as Record<string, unknown>
      const dv = drow['vae']
      if (dv !== undefined && dv !== null) {
        if (typeof dv !== 'object' || Array.isArray(dv)) {
          return `repo.diffusion[${i}].dependencies.vae must be an object when present`
        }
        const dvo = dv as Record<string, unknown>
        if (typeof dvo['url'] !== 'string' || dvo['url'] === '') {
          return `repo.diffusion[${i}].dependencies.vae.url must be a non-empty string`
        }
        if (dvo['path'] !== undefined && (typeof dvo['path'] !== 'string' || dvo['path'].trim() === '')) {
          return `repo.diffusion[${i}].dependencies.vae.path must be a non-empty string when present`
        }
        if (dvo['default'] !== undefined && (typeof dvo['default'] !== 'string' || dvo['default'] === '')) {
          return `repo.diffusion[${i}].dependencies.vae.default must be a non-empty string when present`
        }
        const vcat = dvo['catalog']
        if (!Array.isArray(vcat) || vcat.length === 0) {
          return `repo.diffusion[${i}].dependencies.vae.catalog must be a non-empty array`
        }
        for (let j = 0; j < vcat.length; j++) {
          const item = vcat[j]
          if (item === null || typeof item !== 'object' || Array.isArray(item)) {
            return `repo.diffusion[${i}].dependencies.vae.catalog[${j}] must be an object`
          }
          const io = item as Record<string, unknown>
          for (const key of ['name', 'label']) {
            const v = io[key]
            if (typeof v !== 'string' || v === '') {
              return `repo.diffusion[${i}].dependencies.vae.catalog[${j}].${key} must be a non-empty string`
            }
          }
          const items = io['items']
          if (!Array.isArray(items) || items.length === 0) {
            return `repo.diffusion[${i}].dependencies.vae.catalog[${j}].items must be a non-empty array`
          }
          for (let k = 0; k < items.length; k++) {
            const fo = items[k]
            if (fo === null || typeof fo !== 'object' || Array.isArray(fo)) {
              return `repo.diffusion[${i}].dependencies.vae.catalog[${j}].items[${k}] must be an object`
            }
            if (typeof (fo as Record<string, unknown>)['file'] !== 'string' || (fo as Record<string, unknown>)['file'] === '') {
              return `repo.diffusion[${i}].dependencies.vae.catalog[${j}].items[${k}].file must be a non-empty string`
            }
          }
        }
      }
      const others = drow['others']
      if (others !== undefined && others !== null) {
        if (!Array.isArray(others)) {
          return `repo.diffusion[${i}].dependencies.others must be an array when present`
        }
        for (let j = 0; j < others.length; j++) {
          const o = others[j]
          if (o === null || typeof o !== 'object' || Array.isArray(o)) {
            return `repo.diffusion[${i}].dependencies.others[${j}] must be an object`
          }
          const oo = o as Record<string, unknown>
          if (typeof oo['url'] !== 'string' || oo['url'] === '') {
            return `repo.diffusion[${i}].dependencies.others[${j}].url must be a non-empty string`
          }
          if (typeof oo['dirname'] !== 'string' || oo['dirname'] === '') {
            return `repo.diffusion[${i}].dependencies.others[${j}].dirname must be a non-empty string`
          }
        }
      }
    }
  }

  // repo.lora — optional (older overrides without it stay valid); present must
  // be an array (empty allowed) of well-formed LoRA entries.
  const lora = repoObj['lora']
  if (lora !== undefined && lora !== null) {
    if (!Array.isArray(lora)) {
      return 'hub config "repo.lora" must be an array when present'
    }
    for (let i = 0; i < lora.length; i++) {
      const l = lora[i]
      if (l === null || typeof l !== 'object' || Array.isArray(l)) {
        return `repo.lora[${i}] must be an object`
      }
      const lobj = l as Record<string, unknown>
      for (const key of ['provider', 'label'] as const) {
        const v = lobj[key]
        if (typeof v !== 'string' || v === '') {
          return `repo.lora[${i}].${key} must be a non-empty string`
        }
      }
      const lurl = lobj['url']
      if (typeof lurl !== 'string' || lurl === '' || !lurl.startsWith('https://')) {
        return `repo.lora[${i}].url must be a non-empty string starting with https://`
      }
      const dts = lobj['families']
      if (!Array.isArray(dts) || dts.length === 0) {
        return `repo.lora[${i}].families must be a non-empty array`
      }
      for (let j = 0; j < dts.length; j++) {
        const v = dts[j]
        if (typeof v !== 'string' || v === '') {
          return `repo.lora[${i}].families[${j}] must be a non-empty string`
        }
      }
      if (lobj['description'] !== undefined && typeof lobj['description'] !== 'string') {
        return `repo.lora[${i}].description must be a string when present`
      }
      if (lobj['path'] !== undefined) {
        const p = lobj['path']
        if (typeof p !== 'string' || p.trim() === '') {
          return `repo.lora[${i}].path must be a non-empty string when present`
        }
      }
      // Optional CivitAI version filter — same rule as the diffusion branch.
      const mvid = lobj['model_version_ids']
      if (mvid !== undefined && mvid !== null) {
        if (!Array.isArray(mvid) || mvid.length === 0) {
          return `repo.lora[${i}].model_version_ids must be a non-empty array when present`
        }
        for (let j = 0; j < mvid.length; j++) {
          const v = mvid[j]
          if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0) {
            return `repo.lora[${i}].model_version_ids[${j}] must be a positive integer`
          }
        }
      }
      // Optional pagination cap — same rule as the diffusion branch.
      const mp = lobj['max_page']
      if (mp !== undefined && mp !== null) {
        if (typeof mp !== 'number' || !Number.isInteger(mp) || mp <= 0) {
          return `repo.lora[${i}].max_page must be a positive integer when present`
        }
      }
      if (lobj['source'] !== undefined && typeof lobj['source'] !== 'string') {
        return `repo.lora[${i}].source must be a string when present`
      }
      if (lobj['domain'] !== undefined && typeof lobj['domain'] !== 'string') {
        return `repo.lora[${i}].domain must be a string when present`
      }
    }
  }

  // llm_models — optional (the LLM prompt enhancer); present must be an array
  // (empty allowed) of { name, label } objects.
  const llmModels = obj['llm_models']
  if (llmModels !== undefined && llmModels !== null) {
    if (!Array.isArray(llmModels)) {
      return 'hub config "llm_models" must be an array when present'
    }
    for (let i = 0; i < llmModels.length; i++) {
      const m = llmModels[i]
      if (m === null || typeof m !== 'object' || Array.isArray(m)) {
        return `llm_models[${i}] must be an object`
      }
      const mo = m as Record<string, unknown>
      for (const key of ['name', 'label'] as const) {
        const v = mo[key]
        if (typeof v !== 'string' || v === '') {
          return `llm_models[${i}].${key} must be a non-empty string`
        }
      }
    }
  }

  // repo.llm — optional (the LLM prompt enhancer); present-must-be-valid.
  const llm = repoObj['llm']
  if (llm !== undefined && llm !== null) {
    if (typeof llm !== 'object' || Array.isArray(llm)) {
      return 'hub config "repo.llm" must be an object when present'
    }
    const llobj = llm as Record<string, unknown>
    // system_prompts — an array of { family, role, for? } entries (empty allowed).
    const prompts = llobj['system_prompts']
    if (prompts !== undefined && prompts !== null) {
      if (!Array.isArray(prompts)) {
        return 'hub config "repo.llm.system_prompts" must be an array when present'
      }
      for (let i = 0; i < prompts.length; i++) {
        const p = prompts[i]
        if (p === null || typeof p !== 'object' || Array.isArray(p)) {
          return `repo.llm.system_prompts[${i}] must be an object`
        }
        const po = p as Record<string, unknown>
        // family — a non-empty string OR a non-empty array of non-empty strings.
        const fam = po['family']
        if (typeof fam === 'string') {
          if (fam === '') return `repo.llm.system_prompts[${i}].family must be a non-empty string`
        } else if (Array.isArray(fam)) {
          if (fam.length === 0) {
            return `repo.llm.system_prompts[${i}].family must be a non-empty string or a non-empty array of non-empty strings`
          }
          for (let j = 0; j < fam.length; j++) {
            const f = fam[j]
            if (typeof f !== 'string' || f === '') {
              return `repo.llm.system_prompts[${i}].family must be a non-empty string or a non-empty array of non-empty strings`
            }
          }
        } else {
          return `repo.llm.system_prompts[${i}].family must be a non-empty string or a non-empty array of non-empty strings`
        }
        // role — a non-empty string.
        const role = po['role']
        if (typeof role !== 'string' || role === '') {
          return `repo.llm.system_prompts[${i}].role must be a non-empty string`
        }
        // for — optional non-empty string.
        if (po['for'] !== undefined) {
          const f = po['for']
          if (typeof f !== 'string' || f === '') {
            return `repo.llm.system_prompts[${i}].for must be a non-empty string when present`
          }
        }
      }
    }
    // models — provider-keyed explicit-catalog entries.
    const models = llobj['models']
    if (models !== undefined && models !== null) {
      if (typeof models !== 'object' || Array.isArray(models)) {
        return 'hub config "repo.llm.models" must be an object when present'
      }
      for (const [prov, v] of Object.entries(models as Record<string, unknown>)) {
        if (v === null || typeof v !== 'object' || Array.isArray(v)) {
          return `repo.llm.models["${prov}"] must be an object`
        }
        const mo = v as Record<string, unknown>
        for (const key of ['llm_type', 'quant_type'] as const) {
          const val = mo[key]
          if (typeof val !== 'string' || val === '') {
            return `repo.llm.models["${prov}"].${key} must be a non-empty string`
          }
        }
        const murl = mo['url']
        if (typeof murl !== 'string' || murl === '' || !murl.startsWith('https://')) {
          return `repo.llm.models["${prov}"].url must be a non-empty string starting with https://`
        }
        if (mo['path'] !== undefined) {
          const p = mo['path']
          if (typeof p !== 'string' || p.trim() === '') {
            return `repo.llm.models["${prov}"].path must be a non-empty string when present`
          }
        }
        const cat = mo['catalog']
        if (!Array.isArray(cat) || cat.length === 0) {
          return `repo.llm.models["${prov}"].catalog must be a non-empty array`
        }
        // Duplicate basenames within one provider would collide on disk
        // (case-insensitive: Windows FS is case-folded).
        const seenBase = new Set<string>()
        for (let j = 0; j < cat.length; j++) {
          const item = cat[j]
          if (item === null || typeof item !== 'object' || Array.isArray(item)) {
            return `repo.llm.models["${prov}"].catalog[${j}] must be an object`
          }
          const io = item as Record<string, unknown>
          for (const key of ['name', 'label'] as const) {
            const val = io[key]
            if (typeof val !== 'string' || val === '') {
              return `repo.llm.models["${prov}"].catalog[${j}].${key} must be a non-empty string`
            }
          }
          const items = io['items']
          if (!Array.isArray(items) || items.length === 0) {
            return `repo.llm.models["${prov}"].catalog[${j}].items must be a non-empty array`
          }
          for (let k = 0; k < items.length; k++) {
            const f = items[k]
            if (f === null || typeof f !== 'object' || Array.isArray(f)) {
              return `repo.llm.models["${prov}"].catalog[${j}].items[${k}] must be an object`
            }
            const fo = f as Record<string, unknown>
            if (typeof fo['file'] !== 'string' || fo['file'] === '') {
              return `repo.llm.models["${prov}"].catalog[${j}].items[${k}].file must be a non-empty string`
            }
            const base = (fo['file'] as string).split('/').pop() ?? ''
            if (base !== '') {
              const low = base.toLowerCase()
              if (seenBase.has(low)) {
                return `repo.llm.models["${prov}"].catalog[${j}].items[${k}] duplicates basename "${base}"`
              }
              seenBase.add(low)
            }
          }
        }
      }
    }
    // default — non-empty strings + finite numbers.
    const def = llobj['default']
    if (def !== undefined && def !== null) {
      if (typeof def !== 'object' || Array.isArray(def)) {
        return 'hub config "repo.llm.default" must be an object when present'
      }
      const dobj = def as Record<string, unknown>
      for (const key of [
        'llm_type',
        'provider',
        'model',
        'flash_attention',
        'k_cache',
        'v_cache'
      ] as const) {
        const v = dobj[key]
        if (typeof v !== 'string' || v === '') {
          return `repo.llm.default.${key} must be a non-empty string`
        }
      }
      if (dobj['flash_attention'] !== 'on' && dobj['flash_attention'] !== 'off') {
        return 'repo.llm.default.flash_attention must be "on" or "off"'
      }
      for (const key of [
        'context_size',
        'eval_batch_size',
        'chunk_batch_size',
        'temp',
        'min_p',
        'top_p',
        'top_k',
        'repeat_penalty'
      ] as const) {
        const v = dobj[key]
        if (typeof v !== 'number' || !Number.isFinite(v)) {
          return `repo.llm.default.${key} must be a finite number`
        }
      }
    }
  }

  // repo.adetailer — optional (older overrides without it stay valid); present
  // must be an object with an optional `default` and an optional `models` array.
  const adetailer = repoObj['adetailer']
  if (adetailer !== undefined && adetailer !== null) {
    if (typeof adetailer !== 'object' || Array.isArray(adetailer)) {
      return 'hub config "repo.adetailer" must be an object when present'
    }
    const adeobj = adetailer as Record<string, unknown>
    // default — non-empty strings.
    const adDef = adeobj['default']
    if (adDef !== undefined && adDef !== null) {
      if (typeof adDef !== 'object' || Array.isArray(adDef)) {
        return 'hub config "repo.adetailer.default" must be an object when present'
      }
      const adObj = adDef as Record<string, unknown>
      for (const key of ['provider', 'file'] as const) {
        const v = adObj[key]
        if (typeof v !== 'string' || v === '') {
          return `repo.adetailer.default.${key} must be a non-empty string`
        }
      }
    }
    // models — array of adetailer entries.
    const models = adeobj['models']
    if (models !== undefined && models !== null) {
      if (!Array.isArray(models)) {
        return 'hub config "repo.adetailer.models" must be an array when present'
      }
      for (let i = 0; i < models.length; i++) {
        const m = models[i]
        if (m === null || typeof m !== 'object' || Array.isArray(m)) {
          return `repo.adetailer.models[${i}] must be an object`
        }
        const mobj = m as Record<string, unknown>
        for (const key of ['provider', 'name', 'label', 'url'] as const) {
          const v = mobj[key]
          if (typeof v !== 'string' || v === '') {
            return `repo.adetailer.models[${i}].${key} must be a non-empty string`
          }
        }
        const murl = mobj['url']
        if (typeof murl !== 'string' || murl === '' || !murl.startsWith('https://')) {
          return `repo.adetailer.models[${i}].url must be a non-empty string starting with https://`
        }
        if (mobj['path'] !== undefined) {
          const p = mobj['path']
          if (typeof p !== 'string' || p.trim() === '') {
            return `repo.adetailer.models[${i}].path must be a non-empty string when present`
          }
        }
        if (mobj['source'] !== undefined && typeof mobj['source'] !== 'string') {
          return `repo.adetailer.models[${i}].source must be a string when present`
        }
        if (mobj['domain'] !== undefined && typeof mobj['domain'] !== 'string') {
          return `repo.adetailer.models[${i}].domain must be a string when present`
        }
      }
    }
  }

  return undefined
}

/** Absolute path of the writable hub config override. */
function hubOverridePath(): string {
  return join(dataRoot(), 'hub.json')
}

export type HubOverrideRead =
  | { status: 'absent' }
  | { status: 'ok'; cfg: HubConfig }
  | { status: 'corrupt'; reason: string }

/**
 * Read + parse + shape-validate the hub config override in one place, so
 * `loadHubConfig()` and the update-check handler can never diverge:
 * - no file → `absent`
 * - parse or shape failure → `corrupt` (with the reason)
 * - otherwise → `ok`
 */
export function readHubOverride(): HubOverrideRead {
  const p = hubOverridePath()
  if (!existsSync(p)) return { status: 'absent' }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(p, 'utf-8'))
  } catch (e) {
    return { status: 'corrupt', reason: (e as Error).message }
  }
  const problem = validateHubConfig(parsed)
  if (problem) return { status: 'corrupt', reason: problem }
  return { status: 'ok', cfg: parsed as HubConfig }
}

/**
 * The active hub config: the writable override at `data/hub.json` when it
 * exists and is valid, otherwise the bundled `configurations/hub.json`. A
 * corrupt override (torn write or bad shape) is non-fatal: it logs a
 * warning and falls back to the bundled config, so `app:configs`, the
 * catalog build, `gen:start`, and the init pipeline all keep working. The
 * warning fires on every call while the corrupt file sits on disk —
 * expected, mirrors `loadRuntimeConfig()`.
 */
export function loadHubConfig(): HubConfig {
  const read = readHubOverride()
  if (read.status === 'ok') return read.cfg
  if (read.status === 'corrupt') {
    console.warn(
      `[config] hub.json override corrupted (${read.reason}); using the bundled config`
    )
  }
  return readJson<HubConfig>(join(getAppRoot(), 'hub.json'))
}

/**
 * Write `cfg` to the override path `data/hub.json` — **always** the
 * override path (the same constant `hubOverridePath()` resolves), never the
 * bundled file, which is read-only in packaged builds. Before overwriting an
 * existing override, the old file is copied to a timestamped
 * `hub.json.<YYYYMMDD-HHMMSS>.bak` backup (local time; `-1`, `-2`, …
 * inserted before the `.bak` extension on same-second collisions; backups
 * accumulate, no pruning). The write itself is atomic: temp file + explicit
 * remove + rename (Windows `renameSync` does not overwrite an existing
 * destination), so `data/hub.json` never holds partial content.
 */
export function saveHubConfig(cfg: HubConfig): void {
  const p = hubOverridePath()
  if (existsSync(p)) {
    const now = new Date()
    const pad = (n: number): string => String(n).padStart(2, '0')
    const stamp =
      `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
      `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
    let bak = `${p}.${stamp}.bak`
    for (let i = 1; existsSync(bak); i++) {
      bak = `${p}.${stamp}-${i}.bak`
    }
    copyFileSync(p, bak)
  }
  const tmp = p + '.tmp'
  mkdirSync(dirname(p), { recursive: true })
  // Hygiene: clear a leftover temp file from a crash mid-write (it is never read).
  rmSync(tmp, { force: true })
  writeFileSync(tmp, JSON.stringify(cfg, null, 2))
  // The old override is already backed up, so it can be removed outright;
  // Windows renameSync does not overwrite an existing destination.
  rmSync(p, { force: true })
  renameSync(tmp, p)
}

/**
 * Delete the hub config override so the bundled `configurations/hub.json`
 * becomes active again. No-op when no override exists. Never touches the
 * `.bak` backups (they remain the manual recovery path).
 */
export function resetHubConfig(): void {
  const p = hubOverridePath()
  if (existsSync(p)) rmSync(p, { force: true })
}

export function loadSamplingConfig(): SamplingConfig {
  const file = readJson<SamplingFileConfig>(join(getAppRoot(), 'sampling.json'))
  return file.sampling
}

/**
 * Resolution presets per diffusion family. The authoring schema wraps the
 * families under a top-level `presets` object and describes each entry with
 * rich metadata (`label` / `aspect` / `orientation`); the runtime shape stays
 * the flat family → entries record the renderer has always consumed, with
 * `name` derived from `label` when absent so preset matching, the selector
 * dialog, and session persistence keep working unchanged.
 */
export function loadResolutionConfig(): ResolutionConfig {
  const raw = readJson<Record<string, unknown>>(join(getAppRoot(), 'resolution.json'))
  const presets = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw['presets'] : undefined
  const families =
    presets && typeof presets === 'object' && !Array.isArray(presets)
      ? (presets as Record<string, unknown>)
      : raw
  const out: ResolutionConfig = {}
  for (const [family, value] of Object.entries(families)) {
    if (!Array.isArray(value)) continue
    const entries: ResolutionEntry[] = []
    for (const item of value) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue
      const rec = item as Record<string, unknown>
      const width = Number(rec.width)
      const height = Number(rec.height)
      if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) continue
      const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label : undefined
      const name =
        typeof rec.name === 'string' && rec.name.trim() ? rec.name : (label ?? `${width}×${height}`)
      entries.push({
        name,
        width,
        height,
        ...(label !== undefined ? { label } : {}),
        ...(typeof rec.aspect === 'string' && rec.aspect ? { aspect: rec.aspect } : {}),
        ...(rec.orientation === 'landscape' || rec.orientation === 'portrait' || rec.orientation === 'none'
          ? { orientation: rec.orientation }
          : {})
      })
    }
    out[family] = entries
  }
  return out
}

// ---------- runtime.json override (data/runtime.json) ----------

/**
 * Validate one `releases` version map (version key -> runtime key -> url).
 * Rules:
 * - **non-empty** (an empty `{}` would break `gen:start`'s
 *   `Object.keys(...)[0]` fallback)
 * - every key is a numeric string (`runtime.ts` sorts versions with
 *   `Number(b) - Number(a)`, so a non-numeric key would poison the sort)
 * - every value is a non-empty, non-array object of string → string (url)
 * - every url starts with `https://` (this config drives *binary* download
 *   URLs — a plain `http://` url is a downgrade vector)
 */
function validateRuntimeReleases(releases: Record<string, unknown>): string | undefined {
  const versions = Object.keys(releases)
  if (versions.length === 0) return 'runtime config must not be empty'
  for (const version of versions) {
    if (!/^\d+$/.test(version)) return `version key "${version}" is not numeric`
    const entry = releases[version]
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      return `version ${version} must be an object`
    }
    const entryObj = entry as Record<string, unknown>
    const keys = Object.keys(entryObj)
    if (keys.length === 0) return `version ${version} must not be empty`
    for (const key of keys) {
      const url = entryObj[key]
      if (typeof url !== 'string') {
        return `version ${version} key "${key}" must map to a url string`
      }
      if (!url.startsWith('https://')) {
        return `version ${version} key "${key}" url must start with https://`
      }
    }
  }
  return undefined
}

/**
 * Validate a parsed runtime config's shape. Returns the first problem found,
 * or `undefined` when the config is valid. Two shapes are accepted:
 *
 * - the authoring shape `{ updatedOn, releases }` — a non-null, **non-array**
 *   object whose `updatedOn` is a non-empty string and whose `releases` is a
 *   valid version map (the bundled `configurations/runtime.json` and every
 *   freshly written override)
 * - the LEGACY flat version map (version keys at the top level) — overrides
 *   written by older builds keep working; `normalizeRuntimeConfig()` wraps
 *   them into the authoring shape at load time
 *
 * Shape detection: presence of either marker key (`updatedOn` / `releases`)
 * selects the authoring shape — a legacy version map can never carry them,
 * because its keys are numeric strings.
 *
 * Deliberately lenient on per-version keys: unknown keys are safe to ignore
 * (`requiredUrls()` filters against the known `RuntimeKey` list), so a typo'd
 * key in an upstream config is simply never used.
 */
export function validateRuntimeConfig(cfg: unknown): string | undefined {
  if (cfg === null || typeof cfg !== 'object' || Array.isArray(cfg)) {
    return 'runtime config must be a JSON object'
  }
  const obj = cfg as Record<string, unknown>
  if (obj['updatedOn'] !== undefined || obj['releases'] !== undefined) {
    if (typeof obj['updatedOn'] !== 'string' || obj['updatedOn'] === '') {
      return 'runtime config "updatedOn" must be a non-empty string'
    }
    const releases = obj['releases']
    if (releases === null || typeof releases !== 'object' || Array.isArray(releases)) {
      return 'runtime config "releases" must be an object'
    }
    return validateRuntimeReleases(releases as Record<string, unknown>)
  }
  // Legacy flat shape: the top level IS the version map.
  return validateRuntimeReleases(obj)
}

/**
 * Normalize a parsed runtime config into the authoring shape
 * (`{ updatedOn, releases }`): a legacy flat version map is wrapped under
 * `releases` with an empty `updatedOn` marker (unknown for legacy files —
 * the next Check rewrites the override in the full authoring shape). Call
 * AFTER `validateRuntimeConfig()`: the normalized legacy shape would not
 * re-validate (its `updatedOn` is empty by design).
 */
export function normalizeRuntimeConfig(parsed: unknown): RuntimeConfig {
  const obj = (parsed ?? {}) as Record<string, unknown>
  if (obj['updatedOn'] !== undefined || obj['releases'] !== undefined) {
    return parsed as RuntimeConfig
  }
  return { updatedOn: '', releases: obj as RuntimeConfig['releases'] }
}

/** Absolute path of the writable runtime config override. */
function overridePath(): string {
  return join(dataRoot(), 'runtime.json')
}

export type RuntimeOverrideRead =
  | { status: 'absent' }
  | { status: 'ok'; cfg: RuntimeConfig }
  | { status: 'corrupt'; reason: string }

/**
 * Read + parse + shape-validate the runtime config override in one place, so
 * `loadRuntimeConfig()` and the update-check handler can never diverge:
 * - no file → `absent`
 * - parse or shape failure → `corrupt` (with the reason)
 * - otherwise → `ok`, normalized into the authoring shape (a legacy flat
 *   override is wrapped under `releases`)
 */
export function readRuntimeOverride(): RuntimeOverrideRead {
  const p = overridePath()
  if (!existsSync(p)) return { status: 'absent' }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(p, 'utf-8'))
  } catch (e) {
    return { status: 'corrupt', reason: (e as Error).message }
  }
  const problem = validateRuntimeConfig(parsed)
  if (problem) return { status: 'corrupt', reason: problem }
  return { status: 'ok', cfg: normalizeRuntimeConfig(parsed) }
}

/**
 * The active runtime config: the writable override at `data/runtime.json`
 * when it exists and is valid, otherwise the bundled
 * `configurations/runtime.json`. A corrupt override (torn write or bad
 * shape) is non-fatal: it logs a warning and falls back to the bundled
 * config, so `runtime:versions`, `downloads:list`, `gen:start`, and the
 * init pipeline all keep working. The warning fires on every call while the
 * corrupt file sits on disk — expected, not a bug. The returned config is
 * always the authoring shape (`{ updatedOn, releases }`): a legacy flat
 * source (old override or old bundled file) is normalized on the way out.
 */
export function loadRuntimeConfig(): RuntimeConfig {
  const read = readRuntimeOverride()
  if (read.status === 'ok') return read.cfg
  if (read.status === 'corrupt') {
    console.warn(
      `[config] runtime.json override corrupted (${read.reason}); using the bundled config`
    )
  }
  return normalizeRuntimeConfig(readJson<unknown>(join(getAppRoot(), 'runtime.json')))
}

/**
 * Write `cfg` to the override path `data/runtime.json` — **always** the
 * override path (the same constant `overridePath()` resolves), never the
 * bundled file, which is read-only in packaged builds. Before overwriting an
 * existing override, the old file is copied to a timestamped
 * `runtime.json.<YYYYMMDD-HHMMSS>.bak` backup (local time; `-1`, `-2`, …
 * inserted before the `.bak` extension on same-second collisions; backups
 * accumulate, no pruning). The write itself is atomic: temp file + explicit
 * remove + rename (Windows `renameSync` does not overwrite an existing
 * destination), so `data/runtime.json` never holds partial content.
 */
export function saveRuntimeConfig(cfg: RuntimeConfig): void {
  const p = overridePath()
  if (existsSync(p)) {
    const now = new Date()
    const pad = (n: number): string => String(n).padStart(2, '0')
    const stamp =
      `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
      `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
    let bak = `${p}.${stamp}.bak`
    for (let i = 1; existsSync(bak); i++) {
      bak = `${p}.${stamp}-${i}.bak`
    }
    copyFileSync(p, bak)
  }
  const tmp = p + '.tmp'
  mkdirSync(dirname(p), { recursive: true })
  // Hygiene: clear a leftover temp file from a crash mid-write (it is never read).
  rmSync(tmp, { force: true })
  writeFileSync(tmp, JSON.stringify(cfg, null, 2))
  // The old override is already backed up, so it can be removed outright;
  // Windows renameSync does not overwrite an existing destination.
  rmSync(p, { force: true })
  renameSync(tmp, p)
}

/**
 * Delete the runtime config override so the bundled
 * `configurations/runtime.json` becomes active again. No-op when no
 * override exists. Never touches the `.bak` backups (they remain the manual
 * recovery path).
 */
export function resetRuntimeConfig(): void {
  const p = overridePath()
  if (existsSync(p)) rmSync(p, { force: true })
}

/**
 * The bundled `configurations/ffmpeg.json`: per-platform download URLs for
 * static ffmpeg builds. Bundled file only — no override / Check / Reset UI
 * for v1 (the runtime/hub override machinery can be added later if the
 * third-party mirror URLs drift). Throws when missing — same loud-failure
 * contract as `loadApplicationConfig()` for a file that must always exist
 * in the bundle.
 */
export function loadFfmpegConfig(): FfmpegConfig {
  return readJson<FfmpegConfig>(join(getAppRoot(), 'ffmpeg.json'))
}

/**
 * The bundled `configurations/llm_runtime.json`: llama.cpp release archives
 * per platform (the LLM prompt enhancer runtime). Bundled file only — no
 * override / Check / Reset UI for v1 (the ffmpeg.json contract). Throws when
 * missing — same loud-failure contract as `loadApplicationConfig()` for a
 * file that must always exist in the bundle.
 */
export function loadLlmRuntimeConfig(): LlmRuntimeConfig {
  return readJson<LlmRuntimeConfig>(join(getAppRoot(), 'llm_runtime.json'))
}

// ---------- audio_runtime.json override (data/audio_runtime.json) ----------

/**
 * Validate one audio `releases` version map (version key -> platform key ->
 * url). Rules (mirrors `validateRuntimeReleases` with one difference — audio
 * version keys are semver-ish strings like '0.9.8' / '0.9.8-mr3-acemusic',
 * NOT numeric, so the `/^\d+$/` check does not apply):
 * - **non-empty** (an empty `{}` would break the version-list fallbacks)
 * - every value is a non-empty, non-array object of string → string (url)
 * - every url starts with `https://` (this config drives *binary* download
 *   URLs — a plain `http://` url is a downgrade vector)
 */
function validateAudioRuntimeReleases(releases: Record<string, unknown>): string | undefined {
  const versions = Object.keys(releases)
  if (versions.length === 0) return 'audio runtime config must not be empty'
  for (const version of versions) {
    const entry = releases[version]
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      return `version ${version} must be an object`
    }
    const entryObj = entry as Record<string, unknown>
    const keys = Object.keys(entryObj)
    if (keys.length === 0) return `version ${version} must not be empty`
    for (const key of keys) {
      const url = entryObj[key]
      if (typeof url !== 'string') {
        return `version ${version} key "${key}" must map to a url string`
      }
      if (!url.startsWith('https://')) {
        return `version ${version} key "${key}" url must start with https://`
      }
    }
  }
  return undefined
}

/**
 * Validate a parsed audio runtime config's shape. Returns the first problem
 * found, or `undefined` when the config is valid. Only the authoring shape
 * `{ updatedOn, releases }` is accepted — audio has no legacy flat shape to
 * migrate (the file is new), so there is deliberately no normalize step.
 */
export function validateAudioRuntimeConfig(cfg: unknown): string | undefined {
  if (cfg === null || typeof cfg !== 'object' || Array.isArray(cfg)) {
    return 'audio runtime config must be a JSON object'
  }
  const obj = cfg as Record<string, unknown>
  if (typeof obj['updatedOn'] !== 'string' || obj['updatedOn'] === '') {
    return 'audio runtime config "updatedOn" must be a non-empty string'
  }
  const releases = obj['releases']
  if (releases === null || typeof releases !== 'object' || Array.isArray(releases)) {
    return 'audio runtime config "releases" must be an object'
  }
  return validateAudioRuntimeReleases(releases as Record<string, unknown>)
}

/** Absolute path of the writable audio runtime config override. */
function audioOverridePath(): string {
  return join(dataRoot(), 'audio_runtime.json')
}

export type AudioRuntimeOverrideRead =
  | { status: 'absent' }
  | { status: 'ok'; cfg: AudioRuntimeConfig }
  | { status: 'corrupt'; reason: string }

/**
 * Read + parse + shape-validate the audio runtime config override in one
 * place, so `loadAudioRuntimeConfig()` and the update-check handler can never
 * diverge:
 * - no file → `absent`
 * - parse or shape failure → `corrupt` (with the reason)
 * - otherwise → `ok`
 */
export function readAudioRuntimeOverride(): AudioRuntimeOverrideRead {
  const p = audioOverridePath()
  if (!existsSync(p)) return { status: 'absent' }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(p, 'utf-8'))
  } catch (e) {
    return { status: 'corrupt', reason: (e as Error).message }
  }
  const problem = validateAudioRuntimeConfig(parsed)
  if (problem) return { status: 'corrupt', reason: problem }
  return { status: 'ok', cfg: parsed as AudioRuntimeConfig }
}

/**
 * The active audio runtime config: the writable override at
 * `data/audio_runtime.json` when it exists and is valid, otherwise the
 * bundled `configurations/audio_runtime.json`. A corrupt override (torn write
 * or bad shape) is non-fatal: it logs a warning and falls back to the bundled
 * config — same loud-failure→fallback contract as `loadRuntimeConfig()`.
 */
export function loadAudioRuntimeConfig(): AudioRuntimeConfig {
  const read = readAudioRuntimeOverride()
  if (read.status === 'ok') return read.cfg
  if (read.status === 'corrupt') {
    console.warn(
      `[config] audio_runtime.json override corrupted (${read.reason}); using the bundled config`
    )
  }
  return readJson<AudioRuntimeConfig>(join(getAppRoot(), 'audio_runtime.json'))
}

/**
 * Write `cfg` to the audio override path `data/audio_runtime.json` — the same
 * backup (timestamped `.bak`, collisions get `-1`, `-2`, …) + atomic
 * temp-file-rename write as `saveRuntimeConfig()`.
 */
export function saveAudioRuntimeConfig(cfg: AudioRuntimeConfig): void {
  const p = audioOverridePath()
  if (existsSync(p)) {
    const now = new Date()
    const pad = (n: number): string => String(n).padStart(2, '0')
    const stamp =
      `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
      `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
    let bak = `${p}.${stamp}.bak`
    for (let i = 1; existsSync(bak); i++) {
      bak = `${p}.${stamp}-${i}.bak`
    }
    copyFileSync(p, bak)
  }
  const tmp = p + '.tmp'
  mkdirSync(dirname(p), { recursive: true })
  // Hygiene: clear a leftover temp file from a crash mid-write (it is never read).
  rmSync(tmp, { force: true })
  writeFileSync(tmp, JSON.stringify(cfg, null, 2))
  // The old override is already backed up, so it can be removed outright;
  // Windows renameSync does not overwrite an existing destination.
  rmSync(p, { force: true })
  renameSync(tmp, p)
}

/**
 * Delete the audio runtime config override so the bundled
 * `configurations/audio_runtime.json` becomes active again. No-op when no
 * override exists. Never touches the `.bak` backups.
 */
export function resetAudioRuntimeConfig(): void {
  const p = audioOverridePath()
  if (existsSync(p)) rmSync(p, { force: true })
}

export function loadAllConfigs(): AllConfigs {
  return {
    hub: loadHubConfig(),
    sampling: loadSamplingConfig(),
    resolution: loadResolutionConfig(),
    runtime: loadRuntimeConfig(),
    application: loadApplicationConfig()
  }
}
