/**
 * Myriad Frame — Electron + Vue 3 desktop front-end for sd-cli (stable-diffusion.cpp).
 * Author: Lemuel Raganas
 * License: Apache License 2.0 — permissive; allows use, modification, and distribution
 * (commercial or private) provided the license notice and copyright are preserved.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { CatalogEntry, CompanionKind, HubCatalog, HubExcludeFilterRule, ModelType } from '@shared/types'
import { COMPANION_USE_AS_DEFAULTS } from '@shared/types'
import { loadApplicationConfig, loadHubConfig } from './config'
import { headSize } from './download'
// Importing './sources' runs sources/index.ts's module-scope registerSources()
// BEFORE the first buildCatalog() call (P2.3) — hub.ts and the sources/ dir
// are siblings under src/main/services/. Without it the registry stays empty
// and every entry would be "unknown" (warn + skip → an empty catalog).
import { getSourceForEntry } from './sources'
import type { ModelSource, RepoFile } from './sources/model-source'
import { dataRoot } from './data'

function catalogPath(): string {
  return join(dataRoot(), 'cache', 'hub-catalog.json')
}

/** The companion kinds a diffusion `requires` block may declare, in stamp order. */
const COMPANION_KINDS: CompanionKind[] = [
  'vae',
  'encoder',
  'audio_encoder',
  'vision',
  'tokenizer',
  'audio_vae',
  'latent_upscaler',
  'embedding'
]

/**
 * Extract the resolved `requires` from-family names off a hub diffusion
 * entry (defensively shape-checked — the bundled config is loaded without
 * validation). Undefined when the entry carries no usable requires block.
 *
 * EVERY kind accepts BOTH the scalar `{ from }` form (one companion file
 * under the kind's default CLI flag) and the array `{ from, use_as }[]` form
 * (one companion file per item, each from a possibly different family, each
 * emitted under its own `--<use_as>` flag). Stamping: a single item whose
 * `use_as` is absent or the kind default collapses to the plain `string`
 * scalar (tidy caches, backward compatible); custom-`use_as` single items and
 * all multi-item arrays stamp as `{ from, useAs }[]` so a custom flag can
 * never be lost.
 */
function requiresFrom(d: {
  requires?: {
    vae?:             { from: string } | { from: string; use_as: string }[]
    encoder?:         { from: string } | { from: string; use_as: string }[]
    audio_encoder?:   { from: string } | { from: string; use_as: string }[]
    vision?:          { from: string } | { from: string; use_as: string }[]
    tokenizer?:       { from: string } | { from: string; use_as: string }[]
    audio_vae?:       { from: string } | { from: string; use_as: string }[]
    latent_upscaler?: { from: string } | { from: string; use_as: string }[]
    embedding?:       { from: string } | { from: string; use_as: string }[]
  }
}): CatalogEntry['requires'] {
  const r = d.requires
  const out: NonNullable<CatalogEntry['requires']> = {}
  if (r && typeof r === 'object') {
    for (const kind of COMPANION_KINDS) {
      const raw = r[kind]
      if (!raw) continue
      const items = (Array.isArray(raw) ? raw : [raw]) as {
        from?: unknown
        use_as?: unknown
      }[]
      const resolved: { from: string; useAs: string }[] = []
      for (const it of items) {
        if (it && typeof it === 'object' && typeof it.from === 'string' && it.from !== '') {
          resolved.push({
            from: it.from,
            useAs:
              typeof it.use_as === 'string' && it.use_as !== ''
                ? it.use_as
                : COMPANION_USE_AS_DEFAULTS[kind]
          })
        }
      }
      if (resolved.length === 0) continue
      if (resolved.length === 1 && resolved[0].useAs === COMPANION_USE_AS_DEFAULTS[kind]) {
        out[kind] = resolved[0].from
      } else {
        out[kind] = resolved
      }
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function quantFromName(name: string): string | undefined {
  const m = name.match(/(Q\d+[_A-Z0-9]*|FP8|FP16|BF16|F16|Q8_0|Q4_0|Q5_0|Q5_1|Q6_K|Q8_K|Q4_K_M|Q4_K_S|Q5_K_M|Q5_K_S|Q6_K|Q8_K|F16|BF16|FP16)/i)
  return m ? m[1] : undefined
}

/** The closed set of exclude_filter constraint values (hub.json). */
const EXCLUDE_CONSTRAINTS = ['startswith', 'contains', 'endswith', 'equals'] as const

/**
 * Runtime shape-check for a hub entry's `exclude_filter` (the bundled config
 * loads unvalidated — same defensive convention as the `versionIds`/`max_page`
 * reads above): non-array → []; per item require a non-empty string `pattern`
 * and a `constraint` in the closed set; `case_sensitive` coerced to boolean
 * (absent → false). Malformed items are dropped silently — a malformed or
 * absent exclude_filter degrades to "no filtering", never a crash and never
 * an empty scan. Pure and total (never throws).
 */
function normalizeExcludeFilter(raw: unknown): HubExcludeFilterRule[] {
  if (!Array.isArray(raw)) return []
  const out: HubExcludeFilterRule[] = []
  for (const item of raw) {
    if (item === null || typeof item !== 'object') continue
    const it = item as { pattern?: unknown; constraint?: unknown; case_sensitive?: unknown }
    if (typeof it.pattern !== 'string' || it.pattern === '') continue
    if (typeof it.constraint !== 'string') continue
    if (!(EXCLUDE_CONSTRAINTS as readonly string[]).includes(it.constraint)) continue
    out.push({
      pattern: it.pattern,
      constraint: it.constraint as HubExcludeFilterRule['constraint'],
      case_sensitive: it.case_sensitive === true
    })
  }
  return out
}

/**
 * True when the file's BASENAME matches ANY rule under its constraint (OR
 * composition — a file is excluded if one rule hits it). `name` may be any
 * repo-relative path; folder structure and path prefixes are ignored
 * (basename-only, the strictest predictable rule set for both HF and CivitAI
 * paths). `case_sensitive` false (default) lowercases both sides. Pure and
 * total (never throws).
 */
function matchesExcludeFilter(name: string, rules: HubExcludeFilterRule[]): boolean {
  const basename = name.split('/').pop() ?? name
  for (const rule of rules) {
    const sensitive = rule.case_sensitive === true
    const hay = sensitive ? basename : basename.toLowerCase()
    const needle = sensitive ? rule.pattern : rule.pattern.toLowerCase()
    let hit = false
    switch (rule.constraint) {
      case 'startswith':
        hit = hay.startsWith(needle)
        break
      case 'contains':
        hit = hay.includes(needle)
        break
      case 'endswith':
        hit = hay.endsWith(needle)
        break
      case 'equals':
        hit = hay === needle
        break
    }
    if (hit) return true
  }
  return false
}

/**
 * The hub-entry fields the split emitter reads. Members are `unknown` on
 * purpose: the bundled config loads unvalidated, so every read inside the
 * helper is runtime shape-checked — the `use_as` read IS typeof-checked; the
 * truthy spread preserves the current stamping semantics for any truthy value
 * (a malformed non-string stamps nothing or a junk value exactly as today).
 * Local to hub.ts (no shared/types.ts change).
 */
interface SplitHubEntry {
  provider?: unknown
  use_as?: unknown
}

/**
 * Emit ONE synthetic split-file catalog entry for a hub section that carries
 * `default_split_files` (the split shape replaces the single `default` — see
 * plans/split-file-download.md design decision #2). Shared by all 5 emission
 * sites (encoder / vision / audio_encoder / audio_vae / vae) so the entry
 * shape, the `split:` URL grammar, and the HEAD-size aggregation can never
 * drift between copies.
 *
 * `idPrefix` is the catalog id prefix (`encoder` / `vision` / …); `useAs` is
 * stamped only for encoder entries (the entry-level `use_as`); `provider` is
 * stamped when the hub entry carries one. Sizes: one HEAD per source file for
 * the display total — headSize never rejects (resolves 0 on failure), so a
 * failed/offline HEAD degrades the displayed size, never the scan.
 */
async function pushSplitEntry(
  entries: CatalogEntry[],
  opts: {
    type: ModelType
    idPrefix: string
    diffusionType: string
    repo: string
    source: ModelSource
    hubEntry: SplitHubEntry
    splitFiles: string[]
    splitName: string
    withUseAs?: boolean
  }
): Promise<void> {
  const splitUrl = `split:${opts.repo}/${opts.splitName}`
  let totalSize = 0
  for (const f of opts.splitFiles) {
    const p = opts.source.normalizeFilePath?.(f) ?? f
    // headSize never rejects (resolves 0 on any failure) — a failed/offline
    // HEAD degrades the displayed size, never the scan.
    totalSize += await headSize(opts.source.resolveUrl(opts.repo, p))
  }
  const useAs =
    opts.withUseAs && typeof opts.hubEntry.use_as === 'string' && opts.hubEntry.use_as.trim() !== ''
      ? opts.hubEntry.use_as.trim()
      : undefined
  entries.push({
    id: `${opts.idPrefix}:${opts.diffusionType}:${opts.splitName}`,
    type: opts.type,
    diffusionType: opts.diffusionType,
    name: opts.splitName,
    label: opts.splitName,
    url: splitUrl,
    size: totalSize,
    quant: quantFromName(opts.splitName),
    repo: opts.repo,
    source: opts.source.name,
    splitFiles: opts.splitFiles,
    splitFileName: opts.splitName,
    // Truthy spread, NOT a typeof check — matches the current call sites
    // exactly (hub.ts:397 `...(enc.provider ? ... : {})`). A truthy non-string
    // (malformed override) keeps stamping nothing or a junk value exactly as
    // today, so modelDestDir's `provider || 'default'` resolution is
    // unchanged. See design decision #5.
    ...(opts.hubEntry.provider ? { provider: opts.hubEntry.provider as string } : {}),
    ...(useAs ? { useAs } : {}),
    isDefault: true
  })
}

/**
 * Scan the hub repos from hub.json and build the catalog:
 * - diffusion: repo tree (gguf/safetensors files)
 * - encoder: repo tree (gguf files) + the configured default file (single-file
 *   `default`) or the configured `defaults[]` bundle files (SD3.5-style
 *   multi-encoder; bundle entries carry the `use_as` flag name as `useAs`)
 * - lora: repo tree (gguf/safetensors files), one entry per `families`
 *   member (a LoRA may serve several diffusion types); no `default` concept
 * - vae: direct file URL from hub.json
 * - vision: repo tree (.gguf files) + the configured default file
 * - tokenizer: ONLY the configured default file (no repo tree scan — tokenizer
 *   repos are full weights repos; a tokenizer is a single small file)
 * - audio_encoder: ONLY the configured default file (wav2vec2 for Wan2.2 S2V;
 *   same default-file-only shape as tokenizer)
 * - audio_vae: ONLY the configured default file (LTX 2.5 audio track; same
 *   default-file-only shape as tokenizer)
 * - latent_upscaler: ONLY the configured default file (LTX 2.5 hires fix;
 *   same default-file-only shape as tokenizer)
* - pixel_upscaler: GROUP → ARRAY map (group key = the catalog family) —
*   every scanned .gguf file of each repo entry is a row, with the
*   configured `default` file stamped isDefault (ESRGAN models for
*   `sd-cli -M upscale`); a failing scan still emits the default-only entry
* - ip_adapter: repo tree (safetensors files), one entry per `families`
*   member (same shape/lenience as the lora loop — adapter weights may
*   serve several diffusion types from one URL)
* - clip_vision: repo tree (safetensors files), one entry per `families`
*   member (same shape/lenience as the lora loop)
*
* The twelve loops own the catalog SHAPE (entry fields, name/label policy,
 * default synthesis); the model SOURCE owns the TRANSPORT (repo listing API,
 * URL grammar — see `sources/`). Dispatch happens before each loop's scan
 * try/catch: an unknown source is a dispatch miss → warn + skip (uniformly
 * lenient), while a KNOWN source's scan failure keeps the per-loop semantics
 * (diffusion folder-scans warn + contribute no rows; whole-repo diffusion
 * re-throws; encoder/vae/vision scans and the vae/tokenizer default resolution
 * fail the whole build; lora scans are ALWAYS lenient — warn + contribute no
 * rows, never failing the build).
 */
export async function buildCatalog(onProgress?: (msg: string) => void): Promise<HubCatalog> {
  const hub = loadHubConfig()
  const entries: CatalogEntry[] = []
  // P2.3 tripwire counters: entries pushed through a source dispatch, and
  // loop iterations eligible for a dispatch (every repo entry except the
  // legacy plain-URL VAE strings, which bypass the source by design). A
  // build that dispatches ZERO entries while eligible entries exist means
  // the source registry was never populated (an import-wiring regression) —
  // the lenient unknown-source policy would otherwise turn that into a
  // silent empty catalog. Logged LOUDLY, once per build.
  let dispatchedEntries = 0
  let eligibleEntries = 0

  // diffusion models
  for (const d of hub.repo.diffusion) {
    // normalize the optional path restriction:
    // - "/TURBO" -> "TURBO", "./x/" -> "x" — scan that folder's direct children
    // - "/", "./" (or a bare ".") -> root-only scan — direct children of the
    //   repo root, no recursion (subfolder files are NOT listed)
    // - absent/empty -> whole-repo recursive scan (legacy behavior)
    const raw = typeof d.path === 'string' ? d.path.trim() : ''
    const normalized = raw.replace(/^(?:\.\/|\/)+/, '').replace(/\/+$/, '')
    // NOTE: `folder` may be nested ("a/b"); the tree call encodes it
    // per-segment and the direct-children filter inside the source's
    // listFiles handles nesting correctly (no further slash after "a/b/").
    // Root-only is expressed as folder '' (see HuggingFaceSource.listFiles).
    const rootOnly = raw !== '' && (normalized === '' || normalized === '.')
    const folder = rootOnly ? '' : normalized || undefined
    // Optional CivitAI version filter (hub.json `model_version_ids`): when
    // present and non-empty, only those model versions are listed. Threaded
    // as a scan option — sources that don't support it (HF) ignore it.
    // Defensively shape-checked here because the bundled config is loaded
    // without validation: a malformed value degrades to "no filter" instead
    // of crashing or emptying the scan.
    const versionIds = Array.isArray(d.model_version_ids)
      ? d.model_version_ids.filter((n) => typeof n === 'number' && Number.isFinite(n))
      : []
    // Optional pagination cap (hub.json `max_page`, HF entries) — the same
    // defensive shape-check as versionIds: a malformed value degrades to the
    // default 1-page scan instead of crashing.
    const maxPage =
      typeof d.max_page === 'number' && Number.isFinite(d.max_page) && d.max_page >= 1
        ? Math.floor(d.max_page)
        : undefined
    const versionWhere =
      versionIds.length > 0
        ? ` [${versionIds.length} version${versionIds.length === 1 ? '' : 's'}]`
        : ''
    const where =
      (rootOnly ? ' (root folder only)' : folder ? ` (folder: /${folder})` : '') + versionWhere
    onProgress?.(`Scanning ${d.url}${where}`)
    eligibleEntries++
    // Dispatch happens BEFORE the scan try/catch: an unknown source never
    // reaches listFiles, so the per-loop catch semantics are moot for this
    // failure class.
    const source = getSourceForEntry(d.url, d.source ?? d.domain)
    if (!source) {
      console.warn(`[hub] diffusion entry "${d.name}" (${d.url}): no model source for this URL's host — skipping`)
      continue
    }
    // One derivation, owned by the source (P2.5): repoFromUrl is the inverse
    // of resolveUrl, byte-identical to the old huggingface.co host-strip for
    // the bundled two-segment HF repo URLs — so CatalogEntry.repo (and the
    // future auth token key) can never diverge from the download-time slug.
    const repo = source.repoFromUrl(d.url)
    const requires = requiresFrom(d)
    // Static multi-file catalog (WAN MoE pairs): when the hub entry carries a
    // `catalog[]`, the repo scan is skipped entirely and one catalog row per
    // item file is emitted — each stamped with its `use_as` CLI slot and the
    // item's `name` as the shared `groupId` (the picker groups by it and
    // gen:start derives the high-noise companion from it). No headSize: the
    // per-file sizes would cost one HEAD per row for display sugar only.
    const catalogItems = Array.isArray(d.catalog) ? d.catalog : []
    if (catalogItems.length > 0) {
      // Entry-level `dependencies` block (yue2): VAE companion rows + sidecar
      // fan-out. Detection stamp on the main rows so the download-time fan-out
      // can detect it even from a stale-cached catalog row; the FRESH hub
      // config remains the source of truth for the target pass.
      const deps = d.dependencies
      const hasDeps = Boolean(deps && (deps.vae || (Array.isArray(deps.others) && deps.others.length > 0)))
      if (hasDeps && deps?.vae) {
        // Resolve dependencies.vae into extra `audio_vae` rows (same shape as
        // the repo.audio_vae loop below) — but with a DEST OVERRIDE so the
        // file lands in the family dir beside the quant GGUFs (the CLI
        // resolves component paths relative to --model; absolute paths are
        // rejected). Every existence probe of these rows must target the
        // override dest, never pathFor's `data/models/audio_vae/…` location.
        const dv = deps.vae
        const depRepo = dv.url === d.url ? repo : source.repoFromUrl(dv.url)
        const depSource = dv.url === d.url ? source : (getSourceForEntry(dv.url) ?? source)
        const rawDepPath = typeof dv.path === 'string' ? dv.path.trim() : ''
        const depRootOnly = rawDepPath !== ''
        for (const item of Array.isArray(dv.catalog) ? dv.catalog : []) {
          if (item === null || typeof item !== 'object') continue
          for (const f of Array.isArray(item.items) ? item.items : []) {
            if (f === null || typeof f !== 'object' || typeof f.file !== 'string' || f.file === '') continue
            const depPath = depSource.normalizeFilePath?.(f.file) ?? f.file
            const depName = depPath.split('/').pop() ?? depPath
            const depUrl = depSource.resolveUrl(depRepo, depPath)
            const size = depRootOnly ? 0 : await headSize(depUrl)
            entries.push({
              id: `audio_vae:${d.family}:${depName}`,
              type: 'audio_vae' as ModelType,
              diffusionType: d.family,
              name: depName,
              label: item.label ? item.label : depName,
              url: depUrl,
              size,
              quant: quantFromName(depName),
              repo: depRepo,
              provider: d.provider,
              hubName: d.name,
              source: depSource.name,
              isDefault: typeof dv.default === 'string' && dv.default === item.name,
              dependencies: true,
              // D5: the family dir beside the quant GGUFs, NOT pathFor's
              // per-type audio_vae location (relative to the models root).
              destOverride: `diffusion/${d.family}/${d.provider}/${depName}`
            })
            dispatchedEntries++
          }
        }
      }
      for (const item of catalogItems) {
        if (item === null || typeof item !== 'object') continue
        const items = Array.isArray(item.items) ? item.items : []
        for (const f of items) {
          if (f === null || typeof f !== 'object' || typeof f.file !== 'string' || f.file === '') {
            continue
          }
          const path = source.normalizeFilePath?.(f.file) ?? f.file
          const name = path.split('/').pop() ?? path
          // Defensive: the validator enforces the closed set, but the bundled
          // config is loaded without it — anything unknown degrades to the
          // primary slot.
          const useAs = f.use_as === 'high_noise_diffusion_model' ? 'high_noise_diffusion_model' : 'diffusion-model'
          entries.push({
            id: `diffusion:${d.family}:${name}`,
            type: 'diffusion' as ModelType,
            diffusionType: d.family,
            name,
            label: item.label ? `${item.label} (${useAs === 'high_noise_diffusion_model' ? 'high noise' : 'low noise'})` : name,
            url: source.resolveUrl(repo, path),
            quant: quantFromName(name),
            repo,
            provider: d.provider,
            // The hub entry's own `name` (e.g. comfy_org_boogu_image) — the
            // key a session saves as `diffusionName` so the entry's hub
            // configuration (requires block…) is lookup-precise.
            hubName: d.name,
            source: source.name,
            useAs,
            groupId: item.name,
            ...(requires ? { requires } : {}),
            ...(hasDeps ? { dependencies: true } : {}),
            ...(d.description ? { description: d.description } : {})
          })
          dispatchedEntries++
        }
      }
      continue
    }
    // A missing folder (typo, renamed/removed upstream) can answer HTTP 404;
    // an unhandled rejection here would fail the whole catalog scan. Catch,
    // warn, and contribute no rows — consistent with the zero-result policy.
    let scanned: RepoFile[]
    try {
      scanned = await source.listFiles(
        repo,
        folder,
        versionIds.length > 0 || maxPage !== undefined ? { versionIds, maxPage } : undefined
      )
    } catch (e) {
      if (folder === undefined) throw e // whole-repo scans keep their fail-loud behavior
      console.warn(
        `[hub] diffusion entry "${d.name}" ${rootOnly ? 'root' : `path "/${folder}"`} scan failed (${(e as Error).message}); contributing no rows`
      )
      onProgress?.(`Scan failed for ${rootOnly ? 'repo root' : `/${folder}`} in ${d.url} — skipping`)
      continue
    }
    // listFiles already applied the direct-children filter when a
    // folder (or the root-only '') was passed — nothing further to filter here.
    // Apply the optional exclude_filter (basename-only, OR-composed) to the
    // scanned rows; the basename rule keeps the folder-restricted basename
    // logic below intact.
    const exclude = normalizeExcludeFilter(d.exclude_filter)
    const files = exclude.length > 0 ? scanned.filter((f) => !matchesExcludeFilter(f.path, exclude)) : scanned
    if ((folder !== undefined || versionIds.length > 0) && files.length === 0) {
      // listFiles additionally logs a shape-mismatch diagnostic when the
      // raw response had model files but the direct-children filter dropped
      // them all (repo-root-relative vs folder-relative path shapes).
      const scope = rootOnly ? 'repo root' : folder !== undefined ? `path "/${folder}"` : 'repo'
      const versionsNote = versionIds.length > 0 ? ` (version filter: ${versionIds.join(', ')})` : ''
      const excludedNote = exclude.length > 0 ? ` (exclude_filter dropped ${scanned.length - files.length})` : ''
      console.warn(`[hub] diffusion entry "${d.name}" ${scope}${versionsNote}${excludedNote} matched no files`)
      onProgress?.(
        `No files ${rootOnly ? 'at repo root' : folder !== undefined ? `under /${folder}` : 'in repo'} in ${d.url}${versionsNote}${excludedNote}`
      )
    }
    for (const f of files) {
      const ext = f.path.toLowerCase()
      if (ext.endsWith('.gguf') || ext.endsWith('.safetensors')) {
        // path-restricted entries surface the basename: downloads store
        // basename(url), gen:start resolves by name, and installed-tag
        // matching compares on-disk basenames — a slash-name breaks all three.
        // Root-only files carry no slash, so the basename equals f.path there.
        const name = folder !== undefined ? (f.path.split('/').pop() ?? f.path) : f.path
        entries.push({
          id: `diffusion:${d.family}:${f.path}`,
          type: 'diffusion' as ModelType,
          diffusionType: d.family,
          name,
          label: name,
          url: source.resolveUrl(repo, f.path),
          size: f.size,
          quant: quantFromName(f.path),
          repo: repo,
          provider: d.provider,
          // The hub entry's own `name` (e.g. comfy_org_boogu_image) — the key
          // a session saves as `diffusionName`.
          hubName: d.name,
          // download-time routing key + provenance (see CatalogEntry.source)
          source: source.name,
          // requires from-families (WAN VAE/encoder/audio-encoder routing)
          ...(requires ? { requires } : {}),
          // Optional per-repo description from hub.json — conditional spread,
          // the same pattern the encoder / vision / vae loops use for their
          // optional fields.
          ...(d.description ? { description: d.description } : {})
        })
        dispatchedEntries++
      }
    }
  }

  // encoders
  for (const [diffusionType, enc] of Object.entries(hub.repo.encoder)) {
    // A usable repo URL is required (tree scan + resolve URLs). A malformed
    // entry is skipped with a warning instead of crashing the whole scan —
    // the same lenient-to-consumers philosophy as the config validator. Note
    // the bundled config is loaded without validation, so this guard is the
    // safety net for a bad bundled shape too.
    if (typeof enc.url !== 'string' || enc.url === '') {
      console.warn(`[hub] encoder entry "${diffusionType}" has no url; skipping`)
      continue
    }
    eligibleEntries++
    const source = getSourceForEntry(enc.url, enc.source ?? enc.domain)
    if (!source) {
      console.warn(`[hub] encoder entry "${diffusionType}" (${enc.url}): no model source for this URL's host — skipping`)
      continue
    }
    const repo = source.repoFromUrl(enc.url)
    // Bundle shape (`defaults[]`, SD3.5-style multi-encoder) vs single-file
    // shape (`default`). The normalization below dereferences `enc.default` /
    // `item.file`, so it must stay inside the branch that guarantees the
    // field exists — a bundle-only entry has no `default`, and an unguarded
    // `enc.default.replace(...)` here would crash the whole scan.
    const bundle =
      Array.isArray(enc.defaults) && enc.defaults.length > 0 ? enc.defaults : undefined
    // path -> use_as for the bundle files; `file` is normalized through the
    // source (its URL grammar) the same way `default` is — a full-URL form is
    // stripped to a repo-relative path, repo-relative values pass through.
    const bundleMap = new Map<string, string>()
    for (const item of bundle ?? []) {
      if (typeof item.file !== 'string' || item.file === '') continue
      const p = source.normalizeFilePath?.(item.file) ?? item.file
      bundleMap.set(p, item.use_as)
    }
    // `default` may be a full URL or a repo-relative path — normalize through
    // the source to repo-relative. Guarded: bundle-only entries carry no
    // `default`.
    const defaultPath =
      typeof enc.default === 'string' && enc.default !== ''
        ? (source.normalizeFilePath?.(enc.default) ?? enc.default)
        : undefined
    // Entry-level `use_as` — the CLI flag for the SINGLE-file shape (e.g.
    // `t5xxl` for the wan umt5-xxl encoder); stamped on the default entry in
    // both branches below so gen:start emits `--<use_as> <path>` instead of
    // the legacy `--llm`.
    const entryUseAs =
      typeof enc.use_as === 'string' && enc.use_as.trim() !== '' ? enc.use_as.trim() : undefined
    // Split-file shape: `default_split_files` replaces the single `default`
    // (enforced by the config validator for validated configs; the bundled
    // config loads unvalidated, so the guarded `default` read below and the
    // split branch's early `continue` are what keep the scan safe). A split
    // entry has no `default`; the split branch `continue`s before the tree
    // scan (no scan needed — the files are explicitly listed), so the
    // bundle/default handling never sees this entry.
    const splitFiles = Array.isArray(enc.default_split_files)
      ? enc.default_split_files.filter((s) => typeof s === 'string' && s !== '')
      : []
    if (splitFiles.length > 0) {
      const splitName = typeof enc.default_split_file_name === 'string' && enc.default_split_file_name !== ''
        ? enc.default_split_file_name
        : 'model.safetensors'
      await pushSplitEntry(entries, {
        type: 'encoder' as ModelType,
        idPrefix: 'encoder',
        diffusionType,
        repo,
        source,
        hubEntry: enc,
        splitFiles,
        splitName,
        withUseAs: true
      })
      dispatchedEntries++
      continue // skip the repo tree scan
    }
    // Optional `path` scan restriction: when set, enumerate the folder's
    // direct children and expose every .gguf in it as a selectable row so the
    // user can download / re-download / set-default any of them (not just the
    // configured default). Same grammar as the diffusion / vae `path` keys:
    //   "/x" -> "x"  → scan that folder's direct children
    //   "/" (or "./", or a bare ".") -> '' → repo root's direct children
    //   absent/empty -> undefined → the configured default is synthesized
    //   alone (legacy behavior)
    const rawPath = typeof enc.path === 'string' ? enc.path.trim() : ''
    const normalizedPath = rawPath.replace(/^(?:\.\/|\/)+/, '').replace(/\/+$/, '')
    const rootOnly = rawPath !== '' && (normalizedPath === '' || normalizedPath === '.')
    const folder = rootOnly ? '' : (normalizedPath || undefined)
    let scanned: RepoFile[] = []
    try {
      scanned = await source.listFiles(repo, folder)
    } catch (e) {
      // A failing folder scan still leaves the configured default available,
      // so degrade gracefully (warn + keep scanning only the default) rather
      // than drop the entry entirely.
      console.warn(
        `[hub] encoder entry "${diffusionType}" (${enc.url}) folder "${folder || '/'}' scan failed (${(e as Error).message}); contributing only the configured default`
      )
      onProgress?.(`Scan failed for /${folder || ''} in ${enc.url} — using configured default only`)
    }
    // Optional exclude_filter (basename-only, OR-composed) — applied to the
    // SCAN result only; the configured `default`/`defaults[]` files are NOT
    // subject to it. The bundleMap membership check runs INSIDE the filtered
    // loop below — a rule matching a bundle file's basename silently drops
    // the bundle row; warn once per build when a dropped scanned path matches
    // the defaultPath or a bundleMap key.
    const exclude = normalizeExcludeFilter(enc.exclude_filter)
    if (exclude.length > 0) {
      const kept: RepoFile[] = []
      for (const f of scanned) {
        if (!matchesExcludeFilter(f.path, exclude)) {
          kept.push(f)
          continue
        }
        if (f.path === defaultPath || bundleMap.has(f.path)) {
          console.warn(
            `[hub] encoder entry "${diffusionType}" (${enc.url}): exclude_filter dropped the configured file "${f.path}" from the scan`
          )
        }
      }
      scanned = kept
    }
    const seen = new Set<string>()
    for (const f of scanned) {
      if (!f.path.toLowerCase().endsWith('.gguf')) continue
      seen.add(f.path)
      // A slash-name breaks the name↔disk contract (downloads store
      // basename(url), installed-tag matching compares basenames), so the
      // row name is the basename while the id/url keep the full path. Root-only
      // files carry no slash, so the basename equals f.path there.
      const name = folder !== undefined ? (f.path.split('/').pop() ?? f.path) : f.path
      const bundleUseAs = bundleMap.get(f.path)
      entries.push({
        id: `encoder:${diffusionType}:${f.path}`,
        type: 'encoder' as ModelType,
        diffusionType,
        name,
        label: name,
        url: source.resolveUrl(repo, f.path),
        size: f.size,
        quant: quantFromName(name),
        repo,
        source: source.name,
        // the configured default file(s) may already be in the repo tree —
        // flag them so consumers can resolve them without a separate entry.
        // Bundle files additionally carry the `use_as` CLI flag name.
        ...(f.path === defaultPath ? { isDefault: true, ...(entryUseAs ? { useAs: entryUseAs } : {}) } : {}),
        ...(bundleUseAs !== undefined ? { isDefault: true, useAs: bundleUseAs } : {}),
        ...(enc.provider ? { provider: enc.provider } : {})
      })
      dispatchedEntries++
    }
    // ensure the configured default is present (single-file shape)
    if (defaultPath !== undefined && !bundle && !seen.has(defaultPath)) {
      const name = defaultPath.split('/').pop() ?? defaultPath
      const url = source.resolveUrl(repo, defaultPath)
      const size = await headSize(url)
      entries.push({
        id: `encoder:${diffusionType}:${name}`,
        type: 'encoder' as ModelType,
        diffusionType,
        name,
        label: name,
        url,
        size,
        quant: quantFromName(name),
        source: source.name,
        // provider selects the per-provider download subdirectory
        ...(enc.provider ? { provider: enc.provider } : {}),
        ...(entryUseAs ? { useAs: entryUseAs } : {}),
        isDefault: true
      })
      dispatchedEntries++
    }
    // ensure every bundle file is present (the tree scan keeps only .gguf, so
    // .safetensors bundle files always come from this synthesis branch)
    for (const [p, useAs] of bundleMap) {
      if (seen.has(p)) continue
      const name = p.split('/').pop() ?? p
      const url = source.resolveUrl(repo, p)
      const size = await headSize(url)
      entries.push({
        id: `encoder:${diffusionType}:${name}`,
        type: 'encoder' as ModelType,
        diffusionType,
        name,
        label: name,
        url,
        size,
        quant: quantFromName(name),
        source: source.name,
        // provider selects the per-provider download subdirectory
        ...(enc.provider ? { provider: enc.provider } : {}),
        isDefault: true,
        useAs
      })
      dispatchedEntries++
    }
  }

  // vision (mmproj / projection model) — repo tree (.gguf) + the configured default file
  // `vision` is optional in HubConfig (absent when no diffusion type needs one).
  for (const [diffusionType, vis] of Object.entries(hub.repo.vision ?? {})) {
    onProgress?.(`Scanning ${vis.url}`)
    eligibleEntries++
    const source = getSourceForEntry(vis.url, vis.source ?? vis.domain)
    if (!source) {
      console.warn(`[hub] vision entry "${diffusionType}" (${vis.url}): no model source for this URL's host — skipping`)
      continue
    }
    const repo = source.repoFromUrl(vis.url)
    // Split-file shape: `default_split_files` replaces the single `default`.
    // Inserted BEFORE the `.default` dereference below — a split entry has no
    // `default`, and `normalizeFilePath(undefined)` throws a TypeError that the
    // loop's try/catch does not wrap (it only covers `listFiles`), which would
    // crash the ENTIRE catalog build.
    const splitFiles = Array.isArray(vis.default_split_files)
      ? vis.default_split_files.filter((s) => typeof s === 'string' && s !== '')
      : []
    if (splitFiles.length > 0) {
      const splitName = typeof vis.default_split_file_name === 'string' && vis.default_split_file_name !== ''
        ? vis.default_split_file_name
        : 'model.safetensors'
      await pushSplitEntry(entries, {
        type: 'vision' as ModelType,
        idPrefix: 'vision',
        diffusionType,
        repo,
        source,
        hubEntry: vis,
        splitFiles,
        splitName
      })
      dispatchedEntries++
      continue // skip the repo tree scan
    }
    // `default` may be a full URL or a repo-relative path — normalize through the source.
    // Guarded: a split-file entry already `continue`d above, so `default` is present here.
    const defaultPath =
      typeof vis.default === 'string' ? (source.normalizeFilePath?.(vis.default) ?? vis.default) : ''
    const defaultName = defaultPath.split('/').pop() ?? defaultPath
    const defaultUrl = source.resolveUrl(repo, defaultPath)
    let files = await source.listFiles(repo)
    // Optional exclude_filter (basename-only, OR-composed) — applied to the
    // SCAN result only; the configured `default` is NOT subject to it (the
    // default-presence check below emits it regardless). Warn once per build
    // when a dropped scanned path matches the configured default.
    const exclude = normalizeExcludeFilter(vis.exclude_filter)
    if (exclude.length > 0) {
      const kept: RepoFile[] = []
      for (const f of files) {
        if (!matchesExcludeFilter(f.path, exclude)) {
          kept.push(f)
          continue
        }
        if (f.path === defaultPath) {
          console.warn(
            `[hub] vision entry "${diffusionType}" (${vis.url}): exclude_filter dropped the configured file "${f.path}" from the scan`
          )
        }
      }
      files = kept
    }
    const seen = new Set<string>()
    for (const f of files) {
      if (!f.path.toLowerCase().endsWith('.gguf')) continue
      seen.add(f.path)
      entries.push({
        id: `vision:${diffusionType}:${f.path}`,
        type: 'vision' as ModelType,
        diffusionType,
        name: f.path,
        label: f.path,
        url: source.resolveUrl(repo, f.path),
        size: f.size,
        quant: quantFromName(f.path),
        repo,
        source: source.name,
        // the configured default file may already be in the repo tree —
        // flag it so consumers can resolve them without a separate entry
        ...(f.path === defaultPath ? { isDefault: true } : {}),
        ...(vis.provider ? { provider: vis.provider } : {})
      })
      dispatchedEntries++
    }
    // ensure the configured default is present
    if (!seen.has(defaultPath)) {
      const size = await headSize(defaultUrl)
      entries.push({
        id: `vision:${diffusionType}:${defaultName}`,
        type: 'vision' as ModelType,
        diffusionType,
        name: defaultName,
        label: vis.label ?? defaultName,
        url: defaultUrl,
        size,
        quant: quantFromName(defaultName),
        source: source.name,
        // provider selects the per-provider download subdirectory
        ...(vis.provider ? { provider: vis.provider } : {}),
        isDefault: true
      })
      dispatchedEntries++
    }
  }

  // tokenizer (optional map; one catalog entry per diffusion type) — like the
  // VAE loop, ONLY the configured default file is emitted (no repo tree scan):
  // tokenizer repos are full weights repos and a scan would flood the catalog
  // with irrelevant safetensors, while a tokenizer is a single small file
  // (e.g. tokenizer.json). A known source's headSize failure fails the whole
  // build, same as the vae/vision default-resolution paths.
  for (const [diffusionType, tok] of Object.entries(hub.repo.tokenizer ?? {})) {
    onProgress?.(`Scanning ${tok.url}`)
    eligibleEntries++
    const source = getSourceForEntry(tok.url, tok.source ?? tok.domain)
    if (!source) {
      console.warn(`[hub] tokenizer entry "${diffusionType}" (${tok.url}): no model source for this URL's host — skipping`)
      continue
    }
    const repo = source.repoFromUrl(tok.url)
    // `default` may be a full URL or a repo-relative path — normalize through the source
    const defaultPath = source.normalizeFilePath?.(tok.default) ?? tok.default
    const defaultName = defaultPath.split('/').pop() ?? defaultPath
    const defaultUrl = source.resolveUrl(repo, defaultPath)
    const size = await headSize(defaultUrl)
    entries.push({
      id: `tokenizer:${diffusionType}:${defaultName}`,
      type: 'tokenizer' as ModelType,
      diffusionType,
      name: defaultName,
      label: tok.label ?? defaultName,
      url: defaultUrl,
      size,
      quant: quantFromName(defaultName),
      source: source.name,
      // provider selects the per-provider download subdirectory
      ...(tok.provider ? { provider: tok.provider } : {}),
      isDefault: true
    })
    dispatchedEntries++
  }

  // audio_encoder (optional map; Wan2.2 S2V's wav2vec2) — the same
  // default-file-only shape as the tokenizer loop (audio-encoder repos are
  // full weights repos; a scan would flood the catalog).
  for (const [diffusionType, aud] of Object.entries(hub.repo.audio_encoder ?? {})) {
    onProgress?.(`Scanning ${aud.url}`)
    eligibleEntries++
    const source = getSourceForEntry(aud.url, aud.source ?? aud.domain)
    if (!source) {
      console.warn(`[hub] audio_encoder entry "${diffusionType}" (${aud.url}): no model source for this URL's host — skipping`)
      continue
    }
    const repo = source.repoFromUrl(aud.url)
    // Split-file shape: `default_split_files` replaces the single `default`.
    // Inserted BEFORE the `.default` dereference below — a split entry has no
    // `default`, and `normalizeFilePath(undefined)` throws a TypeError that the
    // loop's try/catch does not wrap (it only covers `listFiles`), which would
    // crash the ENTIRE catalog build.
    const splitFiles = Array.isArray(aud.default_split_files)
      ? aud.default_split_files.filter((s) => typeof s === 'string' && s !== '')
      : []
    if (splitFiles.length > 0) {
      const splitName = typeof aud.default_split_file_name === 'string' && aud.default_split_file_name !== ''
        ? aud.default_split_file_name
        : 'model.safetensors'
      await pushSplitEntry(entries, {
        type: 'audio_encoder' as ModelType,
        idPrefix: 'audio_encoder',
        diffusionType,
        repo,
        source,
        hubEntry: aud,
        splitFiles,
        splitName
      })
      dispatchedEntries++
      continue // skip the repo tree scan
    }
    // Guarded: a split-file entry already `continue`d above, so `default` is present here.
    const defaultPath =
      typeof aud.default === 'string' ? (source.normalizeFilePath?.(aud.default) ?? aud.default) : ''
    const defaultName = defaultPath.split('/').pop() ?? defaultPath
    const defaultUrl = source.resolveUrl(repo, defaultPath)
    const size = await headSize(defaultUrl)
    entries.push({
      id: `audio_encoder:${diffusionType}:${defaultName}`,
      type: 'audio_encoder' as ModelType,
      diffusionType,
      name: defaultName,
      label: aud.label ?? defaultName,
      url: defaultUrl,
      size,
      quant: quantFromName(defaultName),
      source: source.name,
      // provider selects the per-provider download subdirectory
      ...(aud.provider ? { provider: aud.provider } : {}),
      isDefault: true
    })
    dispatchedEntries++
  }

  // audio_vae (optional map; LTX 2.5's audio-track VAE) — the same
  // default-file-only shape as the tokenizer loop (audio-VAE repos are
  // full weights repos; a scan would flood the catalog).
  for (const [diffusionType, av] of Object.entries(hub.repo.audio_vae ?? {})) {
    onProgress?.(`Scanning ${av.url}`)
    eligibleEntries++
    const source = getSourceForEntry(av.url, av.source ?? av.domain)
    if (!source) {
      console.warn(`[hub] audio_vae entry "${diffusionType}" (${av.url}): no model source for this URL's host — skipping`)
      continue
    }
    const repo = source.repoFromUrl(av.url)
    // Split-file shape: `default_split_files` replaces the single `default`.
    // Inserted BEFORE the `.default` dereference below — a split entry has no
    // `default`, and `normalizeFilePath(undefined)` throws a TypeError that the
    // loop's try/catch does not wrap (it only covers `listFiles`), which would
    // crash the ENTIRE catalog build.
    const splitFiles = Array.isArray(av.default_split_files)
      ? av.default_split_files.filter((s) => typeof s === 'string' && s !== '')
      : []
    if (splitFiles.length > 0) {
      const splitName = typeof av.default_split_file_name === 'string' && av.default_split_file_name !== ''
        ? av.default_split_file_name
        : 'model.safetensors'
      await pushSplitEntry(entries, {
        type: 'audio_vae' as ModelType,
        idPrefix: 'audio_vae',
        diffusionType,
        repo,
        source,
        hubEntry: av,
        splitFiles,
        splitName
      })
      dispatchedEntries++
      continue // skip the repo tree scan
    }
    // Guarded: a split-file entry already `continue`d above, so `default` is present here.
    const defaultPath =
      typeof av.default === 'string' ? (source.normalizeFilePath?.(av.default) ?? av.default) : ''
    const defaultName = defaultPath.split('/').pop() ?? defaultPath
    const defaultUrl = source.resolveUrl(repo, defaultPath)
    const size = await headSize(defaultUrl)
    entries.push({
      id: `audio_vae:${diffusionType}:${defaultName}`,
      type: 'audio_vae' as ModelType,
      diffusionType,
      name: defaultName,
      label: defaultName,
      url: defaultUrl,
      size,
      quant: quantFromName(defaultName),
      source: source.name,
      // provider selects the per-provider download subdirectory
      ...(av.provider ? { provider: av.provider } : {}),
      isDefault: true
    })
    dispatchedEntries++
  }

  // latent_upscaler (optional map; LTX 2.5's spatial latent upscaler for the
  // hires fix) — the same default-file-only shape as the tokenizer loop
  // (upscaler repos are full weights repos; a scan would flood the catalog).
  for (const [diffusionType, lu] of Object.entries(hub.repo.latent_upscaler ?? {})) {
    onProgress?.(`Scanning ${lu.url}`)
    eligibleEntries++
    const source = getSourceForEntry(lu.url, lu.source ?? lu.domain)
    if (!source) {
      console.warn(`[hub] latent_upscaler entry "${diffusionType}" (${lu.url}): no model source for this URL's host — skipping`)
      continue
    }
    const repo = source.repoFromUrl(lu.url)
    const defaultPath =
      typeof lu.default === 'string' ? (source.normalizeFilePath?.(lu.default) ?? lu.default) : ''
    const defaultName = defaultPath.split('/').pop() ?? defaultPath
    const defaultUrl = source.resolveUrl(repo, defaultPath)
    const size = await headSize(defaultUrl)
    entries.push({
      id: `latent_upscaler:${diffusionType}:${defaultName}`,
      type: 'latent_upscaler' as ModelType,
      diffusionType,
      name: defaultName,
      label: defaultName,
      url: defaultUrl,
      size,
      quant: quantFromName(defaultName),
      source: source.name,
      // provider selects the per-provider download subdirectory
      ...(lu.provider ? { provider: lu.provider } : {}),
      isDefault: true
    })
    dispatchedEntries++
  }

  // embedding (optional map; ACE-Step 1.5's Qwen3 text-embedding companion) —
  // the same default-file-only shape as the tokenizer/audio_vae loops (an
  // embedding repo is a full weights repo; a scan would flood the catalog).
  // The catalog `diffusionType` (the family key for the download dir) is the
  // requires-`from` NAME of the section (e.g. 'qwen3_embedding_0_6b'), so the
  // companion lands at data/models/embedding/<from>/<provider>/ — the same
  // key companionTargetsFor()/requiresCompanionTargets() resolve through.
  for (const [diffusionType, emb] of Object.entries(hub.repo.embedding ?? {})) {
    onProgress?.(`Scanning ${emb.url}`)
    eligibleEntries++
    const source = getSourceForEntry(emb.url, emb.source ?? emb.domain)
    if (!source) {
      console.warn(`[hub] embedding entry "${diffusionType}" (${emb.url}): no model source for this URL's host — skipping`)
      continue
    }
    const repo = source.repoFromUrl(emb.url)
    const defaultPath =
      typeof emb.default === 'string' ? (source.normalizeFilePath?.(emb.default) ?? emb.default) : ''
    const defaultName = defaultPath.split('/').pop() ?? defaultPath
    const defaultUrl = source.resolveUrl(repo, defaultPath)
    const size = await headSize(defaultUrl)
    entries.push({
      id: `embedding:${diffusionType}:${defaultName}`,
      type: 'embedding' as ModelType,
      diffusionType,
      name: defaultName,
      label: defaultName,
      url: defaultUrl,
      size,
      quant: quantFromName(defaultName),
      source: source.name,
      // provider selects the per-provider download subdirectory
      ...(emb.provider ? { provider: emb.provider } : {}),
      isDefault: true
    })
    dispatchedEntries++
  }

  // pixel_upscaler (optional map of GROUP → ARRAY; ESRGAN models for
  // `sd-cli -M upscale`) — UNLIKE audio_vae/latent_upscaler, EVERY scanned
  // .gguf file of each repo entry is a catalog row (the Settings → Upscaler
  // browser offers the repo's other upscalers too). The group key (e.g.
  // 'esregan') is the catalog family (diffusionType) — the family-scoped
  // destination dir. `default` names the file that MUST be present on first
  // launch (the background ensure in index.ts) — stamped isDefault on the
  // matching row. Lenient by design: a failing scan warns + still emits the
  // DEFAULT-ONLY entry (best-effort headSize) so the first-launch
  // auto-download can always resolve its target; a group whose every entry
  // fails contributes nothing and never fails the build.
  for (const [group, ups] of Object.entries(hub.repo.pixel_upscaler ?? {})) {
    if (!Array.isArray(ups)) continue
    for (const up of ups) {
      if (up === null || typeof up !== 'object') continue
      // Same path normalization as the diffusion loop:
      // - "/TURBO" -> "TURBO" — that folder's direct children
      // - "/", "./" (or a bare ".") -> root-only scan — direct children of
      //   the repo root, no recursion
      // - absent/empty -> whole-repo recursive scan
      const raw = typeof up.path === 'string' ? up.path.trim() : ''
      const normalized = raw.replace(/^(?:\.\/|\/)+/, '').replace(/\/+$/, '')
      const rootOnly = raw !== '' && (normalized === '' || normalized === '.')
      const folder = rootOnly ? '' : normalized || undefined
      onProgress?.(`Scanning ${up.url}`)
      eligibleEntries++
      const source = getSourceForEntry(up.url, up.source ?? up.domain)
      if (!source) {
        console.warn(`[hub] pixel_upscaler entry "${group}" (${up.url}): no model source for this URL's host — skipping`)
        continue
      }
      const repo = source.repoFromUrl(up.url)
      // `default` may be a full URL or a repo-relative path — normalize through the source
      const defaultPath = source.normalizeFilePath?.(up.default) ?? up.default
      const defaultName = defaultPath.split('/').pop() ?? defaultPath
      const defaultUrl = source.resolveUrl(repo, defaultPath)
      const fallbackEntry = (size: number): CatalogEntry => ({
        id: `pixel_upscaler:${group}:${defaultName}`,
        type: 'pixel_upscaler' as ModelType,
        diffusionType: group,
        name: defaultName,
        label: up.label ?? defaultName,
        url: defaultUrl,
        size,
        quant: quantFromName(defaultName),
        repo,
        source: source.name,
        // provider selects the per-provider download subdirectory
        ...(up.provider ? { provider: up.provider } : {}),
        ...(up.description ? { description: up.description } : {}),
        isDefault: true
      })
      try {
        const filesRaw = await source.listFiles(repo, folder)
        // Optional exclude_filter (basename-only, OR-composed) — applied to
        // the SCAN result only; the synthesized fallback below emits the
        // configured `default` regardless of the filter.
        const exclude = normalizeExcludeFilter(up.exclude_filter)
        const files = exclude.length > 0 ? filesRaw.filter((f) => !matchesExcludeFilter(f.path, exclude)) : filesRaw
        const seen = new Set<string>()
        for (const f of files) {
          if (!f.path.toLowerCase().endsWith('.gguf')) continue
          seen.add(f.path)
          // The on-disk name is ALWAYS a single basename (the single-segment
          // storage rule — downloads.ts basename-normalizes anyway); the id
          // keeps the full repo path so a whole-repo scan with same-basename
          // files in different folders stays collision-free.
          const name = f.path.split('/').pop() ?? f.path
          entries.push({
            id: `pixel_upscaler:${group}:${f.path}`,
            type: 'pixel_upscaler' as ModelType,
            diffusionType: group,
            name,
            label: name,
            url: source.resolveUrl(repo, f.path),
            size: f.size,
            quant: quantFromName(f.path),
            repo,
            source: source.name,
            // the configured default file may already be in the repo tree —
            // flag it so consumers can resolve it without a separate entry
            ...(f.path === defaultPath ? { isDefault: true } : {}),
            ...(up.provider ? { provider: up.provider } : {}),
            ...(up.description ? { description: up.description } : {})
          })
          dispatchedEntries++
        }
        // ensure the configured default is present
        if (!seen.has(defaultPath)) {
          const size = await headSize(defaultUrl)
          entries.push(fallbackEntry(size))
          dispatchedEntries++
        }
      } catch (e) {
        // Lenient by design (see the loop comment): a failing scan warns +
        // still emits the DEFAULT-ONLY entry (best-effort headSize — a HEAD
        // failure degrades the size to 0, never failing the build).
        console.warn(
          `[hub] pixel_upscaler entry "${group}" (${up.url}) scan failed (${(e as Error).message}); emitting the default file only`
        )
        onProgress?.(`Scan failed for ${up.url} — emitting the default file only`)
        const size = await headSize(defaultUrl).catch(() => 0)
        entries.push(fallbackEntry(size))
        dispatchedEntries++
      }
    }
  }

  // lora (optional array; each entry may serve MULTIPLE diffusion types — one
  // catalog entry per `families` member, so the per-type LoRA lists in
  // the renderer are exact while the download manager's dedupe-by-URL keeps a
  // shared file to a single fetch). Scan semantics are ALWAYS lenient: a
  // failing LoRA repo warns and contributes no rows, it never fails the whole
  // build (LoRAs are optional add-ons, unlike the weights the other loops
  // resolve).
  for (const l of hub.repo.lora ?? []) {
    // Same path normalization as the diffusion loop:
    // - "/TURBO" -> "TURBO", "./x/" -> "x" — that folder's direct children
    // - "/", "./" (or a bare ".") -> root-only scan — direct children of the
    //   repo root, no recursion
    // - absent/empty -> whole-repo recursive scan
    const raw = typeof l.path === 'string' ? l.path.trim() : ''
    const normalized = raw.replace(/^(?:\.\/|\/)+/, '').replace(/\/+$/, '')
    const rootOnly = raw !== '' && (normalized === '' || normalized === '.')
    const folder = rootOnly ? '' : normalized || undefined
    // Optional CivitAI version filter (hub.json `model_version_ids`) — the
    // same defensive shape-check as the diffusion loop (the bundled config is
    // loaded without validation; a malformed value degrades to "no filter").
    const versionIds = Array.isArray(l.model_version_ids)
      ? l.model_version_ids.filter((n) => typeof n === 'number' && Number.isFinite(n))
      : []
    // Optional pagination cap (hub.json `max_page`, HF entries) — the same
    // defensive shape-check as the diffusion loop.
    const maxPage =
      typeof l.max_page === 'number' && Number.isFinite(l.max_page) && l.max_page >= 1
        ? Math.floor(l.max_page)
        : undefined
    // `families` drives the per-type expansion — defensively
    // shape-checked for the same unvalidated-bundled-config reason.
    const types = Array.isArray(l.families)
      ? l.families.filter((t) => typeof t === 'string' && t !== '')
      : []
    if (types.length === 0) {
      console.warn(`[hub] lora entry "${l.label ?? l.url}" has no usable families; skipping`)
      continue
    }
    onProgress?.(`Scanning ${l.url}`)
    eligibleEntries++
    const source = getSourceForEntry(l.url, l.source ?? l.domain)
    if (!source) {
      console.warn(`[hub] lora entry "${l.label}" (${l.url}): no model source for this URL's host — skipping`)
      continue
    }
    const repo = source.repoFromUrl(l.url)
    let scanned: RepoFile[]
    try {
      scanned = await source.listFiles(
        repo,
        folder,
        versionIds.length > 0 || maxPage !== undefined ? { versionIds, maxPage } : undefined
      )
    } catch (e) {
      // Lenient by design (see the loop comment): a LoRA repo failing to scan
      // never fails the catalog build.
      console.warn(
        `[hub] lora entry "${l.label}" (${l.url}) scan failed (${(e as Error).message}); contributing no rows`
      )
      onProgress?.(`Scan failed for ${l.url} — skipping`)
      continue
    }
    // Optional exclude_filter (basename-only, OR-composed) applied to the
    // scanned rows; a LoRA entry has no configured default file.
    const exclude = normalizeExcludeFilter(l.exclude_filter)
    let droppedByFilter = 0
    if (exclude.length > 0) {
      const before = scanned.length
      scanned = scanned.filter((f) => !matchesExcludeFilter(f.path, exclude))
      droppedByFilter = before - scanned.length
    }
    if ((folder !== undefined || versionIds.length > 0) && scanned.length === 0) {
      const scope = rootOnly ? 'repo root' : folder !== undefined ? `path "/${folder}"` : 'repo'
      const versionsNote = versionIds.length > 0 ? ` (version filter: ${versionIds.join(', ')})` : ''
      const excludedNote = droppedByFilter > 0 ? ` (exclude_filter dropped ${droppedByFilter})` : ''
      console.warn(`[hub] lora entry "${l.label}" ${scope}${versionsNote}${excludedNote} matched no files`)
      onProgress?.(`No files in ${l.url}${versionsNote}${excludedNote}`)
    }
    for (const f of scanned) {
      const ext = f.path.toLowerCase()
      if (!ext.endsWith('.gguf') && !ext.endsWith('.safetensors')) continue
      // LoRA storage nests per provider under models/lora/, but the app never
      // resolves a LoRA path at spawn (sd-cli scans --lora-model-dir itself),
      // and installed-state matching compares catalog names against the
      // basenames `models.list('lora')` returns — so the name is ALWAYS the
      // basename, even for whole-repo scans whose paths carry slashes.
      const name = f.path.split('/').pop() ?? f.path
      for (const dt of types) {
        entries.push({
          id: `lora:${dt}:${f.path}`,
          type: 'lora' as ModelType,
          diffusionType: dt,
          // The hub entry's human label ("ENI Pattern") beats the file
          // basename; the ?? guards an unvalidated bundled config.
          name,
          label: l.label ?? name,
          url: source.resolveUrl(repo, f.path),
          size: f.size,
          quant: quantFromName(f.path),
          repo,
          provider: l.provider,
          // download-time routing key + provenance (see CatalogEntry.source)
          source: source.name,
          ...(l.description ? { description: l.description } : {})
        })
        dispatchedEntries++
      }
    }
  }

  // ip_adapter (optional array; same shape/lenience as the lora loop — one
  // adapter weight URL may serve several diffusion types; family-scoped
  // destination is exempted in the download pipeline so one fetch writes a
  // single file resolvable from any family).
  for (const e of hub.repo.ip_adapter ?? []) {
    const raw = typeof e.path === 'string' ? e.path.trim() : ''
    const normalized = raw.replace(/^(?:\.\/|\/)+/, '').replace(/\/+$/, '')
    const rootOnly = raw !== '' && (normalized === '' || normalized === '.')
    const folder = rootOnly ? '' : normalized || undefined
    const versionIds = Array.isArray(e.model_version_ids)
      ? e.model_version_ids.filter((n) => typeof n === 'number' && Number.isFinite(n))
      : []
    const maxPage =
      typeof e.max_page === 'number' && Number.isFinite(e.max_page) && e.max_page >= 1
        ? Math.floor(e.max_page)
        : undefined
    const families = Array.isArray(e.families)
      ? e.families.filter((t) => typeof t === 'string' && t !== '')
      : []
    if (families.length === 0) {
      console.warn(`[hub] ip_adapter entry "${e.label ?? e.url}" has no usable families; skipping`)
      continue
    }
    onProgress?.(`Scanning ${e.url}`)
    eligibleEntries++
    const source = getSourceForEntry(e.url, e.source ?? e.domain)
    if (!source) {
      console.warn(`[hub] ip_adapter entry "${e.label}" (${e.url}): no model source for this URL's host — skipping`)
      continue
    }
    const repo = source.repoFromUrl(e.url)
    let scanned: RepoFile[]
    try {
      scanned = await source.listFiles(
        repo,
        folder,
        versionIds.length > 0 || maxPage !== undefined ? { versionIds, maxPage } : undefined
      )
    } catch (scanErr) {
      console.warn(
        `[hub] ip_adapter entry "${e.label}" (${e.url}) scan failed (${(scanErr as Error).message}); contributing no rows`
      )
      onProgress?.(`Scan failed for ${e.url} — skipping`)
      continue
    }
    // Optional exclude_filter (basename-only, OR-composed) applied to the
    // scanned rows (ip_adapter entries have no configured default file).
    const exclude = normalizeExcludeFilter(e.exclude_filter)
    let droppedByFilter = 0
    if (exclude.length > 0) {
      const before = scanned.length
      scanned = scanned.filter((f) => !matchesExcludeFilter(f.path, exclude))
      droppedByFilter = before - scanned.length
    }
    if ((folder !== undefined || versionIds.length > 0) && scanned.length === 0) {
      const scope = rootOnly ? 'repo root' : folder !== undefined ? `path "/${folder}"` : 'repo'
      const versionsNote = versionIds.length > 0 ? ` (version filter: ${versionIds.join(', ')})` : ''
      const excludedNote = droppedByFilter > 0 ? ` (exclude_filter dropped ${droppedByFilter})` : ''
      console.warn(`[hub] ip_adapter entry "${e.label}" ${scope}${versionsNote}${excludedNote} matched no files`)
      onProgress?.(`No files in ${e.url}${versionsNote}${excludedNote}`)
    }
    for (const f of scanned) {
      const ext = f.path.toLowerCase()
      if (!ext.endsWith('.gguf') && !ext.endsWith('.safetensors')) continue
      const name = f.path.split('/').pop() ?? f.path
      for (const family of families) {
        entries.push({
          id: `ip_adapter:${family}:${f.path}`,
          type: 'ip_adapter' as ModelType,
          diffusionType: family,
          name,
          label: e.label ?? name,
          url: source.resolveUrl(repo, f.path),
          size: f.size,
          quant: quantFromName(f.path),
          repo,
          provider: e.provider,
          source: source.name,
          ...(e.description ? { description: e.description } : {})
        })
        dispatchedEntries++
      }
    }
  }

  // clip_vision (optional array; same shape/lenience as the lora loop — one
  // CLIP-Vision URL may serve several diffusion types; family-scoped
  // destination is exempted in the download pipeline).
  for (const e of hub.repo.clip_vision ?? []) {
    const raw = typeof e.path === 'string' ? e.path.trim() : ''
    const normalized = raw.replace(/^(?:\.\/|\/)+/, '').replace(/\/+$/, '')
    const rootOnly = raw !== '' && (normalized === '' || normalized === '.')
    const folder = rootOnly ? '' : normalized || undefined
    const versionIds = Array.isArray(e.model_version_ids)
      ? e.model_version_ids.filter((n) => typeof n === 'number' && Number.isFinite(n))
      : []
    const maxPage =
      typeof e.max_page === 'number' && Number.isFinite(e.max_page) && e.max_page >= 1
        ? Math.floor(e.max_page)
        : undefined
    const families = Array.isArray(e.families)
      ? e.families.filter((t) => typeof t === 'string' && t !== '')
      : []
    if (families.length === 0) {
      console.warn(`[hub] clip_vision entry "${e.label ?? e.url}" has no usable families; skipping`)
      continue
    }
    onProgress?.(`Scanning ${e.url}`)
    eligibleEntries++
    const source = getSourceForEntry(e.url, e.source ?? e.domain)
    if (!source) {
      console.warn(`[hub] clip_vision entry "${e.label}" (${e.url}): no model source for this URL's host — skipping`)
      continue
    }
    const repo = source.repoFromUrl(e.url)
    let scanned: RepoFile[]
    try {
      scanned = await source.listFiles(
        repo,
        folder,
        versionIds.length > 0 || maxPage !== undefined ? { versionIds, maxPage } : undefined
      )
    } catch (scanErr) {
      console.warn(
        `[hub] clip_vision entry "${e.label}" (${e.url}) scan failed (${(scanErr as Error).message}); contributing no rows`
      )
      onProgress?.(`Scan failed for ${e.url} — skipping`)
      continue
    }
    // Optional exclude_filter (basename-only, OR-composed) applied to the
    // scanned rows (clip_vision entries have no configured default file).
    const exclude = normalizeExcludeFilter(e.exclude_filter)
    let droppedByFilter = 0
    if (exclude.length > 0) {
      const before = scanned.length
      scanned = scanned.filter((f) => !matchesExcludeFilter(f.path, exclude))
      droppedByFilter = before - scanned.length
    }
    if ((folder !== undefined || versionIds.length > 0) && scanned.length === 0) {
      const scope = rootOnly ? 'repo root' : folder !== undefined ? `path "/${folder}"` : 'repo'
      const versionsNote = versionIds.length > 0 ? ` (version filter: ${versionIds.join(', ')})` : ''
      const excludedNote = droppedByFilter > 0 ? ` (exclude_filter dropped ${droppedByFilter})` : ''
      console.warn(`[hub] clip_vision entry "${e.label}" ${scope}${versionsNote}${excludedNote} matched no files`)
      onProgress?.(`No files in ${e.url}${versionsNote}${excludedNote}`)
    }
    for (const f of scanned) {
      const ext = f.path.toLowerCase()
      if (!ext.endsWith('.gguf') && !ext.endsWith('.safetensors')) continue
      const name = f.path.split('/').pop() ?? f.path
      for (const family of families) {
        entries.push({
          id: `clip_vision:${family}:${f.path}`,
          type: 'clip_vision' as ModelType,
          diffusionType: family,
          name,
          label: e.label ?? name,
          url: source.resolveUrl(repo, f.path),
          size: f.size,
          quant: quantFromName(f.path),
          repo,
          provider: e.provider,
          source: source.name,
          ...(e.description ? { description: e.description } : {})
        })
        dispatchedEntries++
      }
    }
  }

  // control_net (optional array; LoRA-style global — one control net URL may
  // serve several diffusion types, so NO family expansion: each scanned file
  // emits a single entry with `diffusionType: ''` (the empty sentinel that
  // `modelDestDir()` treats as "no family" → provider-level dest). Unlike the
  // ip_adapter / clip_vision loops, missing `families` is NOT an error —
  // control_net entries legitimately have none.
  for (const e of hub.repo.control_net ?? []) {
    const raw = typeof e.path === 'string' ? e.path.trim() : ''
    const normalized = raw.replace(/^(?:\.\/|\/)+/, '').replace(/\/+$/, '')
    const rootOnly = raw !== '' && (normalized === '' || normalized === '.')
    const folder = rootOnly ? '' : normalized || undefined
    const versionIds = Array.isArray(e.model_version_ids)
      ? e.model_version_ids.filter((n) => typeof n === 'number' && Number.isFinite(n))
      : []
    const maxPage =
      typeof e.max_page === 'number' && Number.isFinite(e.max_page) && e.max_page >= 1
        ? Math.floor(e.max_page)
        : undefined
    onProgress?.(`Scanning ${e.url}`)
    eligibleEntries++
    const source = getSourceForEntry(e.url, e.source ?? e.domain)
    if (!source) {
      console.warn(`[hub] control_net entry "${e.label}" (${e.url}): no model source for this URL's host — skipping`)
      continue
    }
    const repo = source.repoFromUrl(e.url)
    let scanned: RepoFile[]
    try {
      scanned = await source.listFiles(
        repo,
        folder,
        versionIds.length > 0 || maxPage !== undefined ? { versionIds, maxPage } : undefined
      )
    } catch (scanErr) {
      console.warn(
        `[hub] control_net entry "${e.label}" (${e.url}) scan failed (${(scanErr as Error).message}); contributing no rows`
      )
      onProgress?.(`Scan failed for ${e.url} — skipping`)
      continue
    }
    // Optional exclude_filter (basename-only, OR-composed) applied to the
    // scanned rows (control_net entries have no configured default file).
    const exclude = normalizeExcludeFilter(e.exclude_filter)
    let droppedByFilter = 0
    if (exclude.length > 0) {
      const before = scanned.length
      scanned = scanned.filter((f) => !matchesExcludeFilter(f.path, exclude))
      droppedByFilter = before - scanned.length
    }
    if ((folder !== undefined || versionIds.length > 0) && scanned.length === 0) {
      const scope = rootOnly ? 'repo root' : folder !== undefined ? `path "/${folder}"` : 'repo'
      const versionsNote = versionIds.length > 0 ? ` (version filter: ${versionIds.join(', ')})` : ''
      const excludedNote = droppedByFilter > 0 ? ` (exclude_filter dropped ${droppedByFilter})` : ''
      console.warn(`[hub] control_net entry "${e.label}" ${scope}${versionsNote}${excludedNote} matched no files`)
      onProgress?.(`No files in ${e.url}${versionsNote}${excludedNote}`)
    }
    for (const f of scanned) {
      const ext = f.path.toLowerCase()
      if (!ext.endsWith('.gguf') && !ext.endsWith('.safetensors')) continue
      const name = f.path.split('/').pop() ?? f.path
      entries.push({
        id: `control_net:${e.provider}:${f.path}`,
        type: 'control_net' as ModelType,
        diffusionType: '',
        name,
        label: e.label ?? name,
        url: source.resolveUrl(repo, f.path),
        size: f.size,
        quant: quantFromName(f.path),
        repo,
        provider: e.provider,
        source: source.name,
        ...(e.description ? { description: e.description } : {})
      })
      dispatchedEntries++
    }
  }

  // llm (optional map; the LLM prompt enhancer) — an EXPLICIT file list per
  // provider entry: one catalog entry per provider × catalog item ×
  // items[].file. NO repo scan, NO headSize (the diffusion `catalog[]`
  // rationale: one HEAD per row for display sugar only). Entries whose item
  // name matches `repo.llm.default.model` (+ provider) are stamped
  // `isDefault: true`. Lenient by design: a malformed provider entry warns +
  // contributes no rows, never failing the build (the lora-loop policy); an
  // unknown source is a dispatch miss → warn + skip (uniform policy).
  const llmSection = hub.repo.llm
  if (llmSection?.models) {
    const defaultModel = typeof llmSection.default?.model === 'string' ? llmSection.default.model : undefined
    const defaultProvider = typeof llmSection.default?.provider === 'string' ? llmSection.default.provider : undefined
    for (const [provider, lm] of Object.entries(llmSection.models)) {
      if (lm === null || typeof lm !== 'object') continue
      if (typeof lm.url !== 'string' || lm.url === '') {
        console.warn(`[hub] llm entry "${provider}" has no url; skipping`)
        continue
      }
      if (!Array.isArray(lm.catalog) || lm.catalog.length === 0) {
        console.warn(`[hub] llm entry "${provider}" has no catalog; skipping`)
        continue
      }
      eligibleEntries++
      const source = getSourceForEntry(lm.url)
      if (!source) {
        console.warn(`[hub] llm entry "${provider}" (${lm.url}): no model source for this URL's host — skipping`)
        continue
      }
      const repo = source.repoFromUrl(lm.url)
      for (const item of lm.catalog) {
        if (item === null || typeof item !== 'object') continue
        const files = Array.isArray(item.items) ? item.items : []
        for (const f of files) {
          if (f === null || typeof f !== 'object' || typeof f.file !== 'string' || f.file === '') {
            continue
          }
          const path = source.normalizeFilePath?.(f.file) ?? f.file
          // The on-disk name is ALWAYS a single basename (the single-segment
          // storage rule — downloads.ts basename-normalizes anyway; stating
          // it here keeps the catalog id collision-free per family).
          const name = path.split('/').pop() ?? path
          entries.push({
            id: `llm:${lm.llm_type}:${name}`,
            type: 'llm' as ModelType,
            diffusionType: lm.llm_type,
            name,
            // The hub item's human label ("Unsloth/Gemma-3 IT @q4km") beats
            // the file basename; the ?? guards an unvalidated bundled config.
            label: item.label ?? name,
            url: source.resolveUrl(repo, path),
            quant: quantFromName(name),
            repo,
            provider,
            // download-time routing key + provenance (see CatalogEntry.source)
            source: source.name,
            // The catalog ITEM name is the group id — the settings/default
            // resolution matches on it (the item name, not the file basename).
            groupId: item.name,
            ...(item.name === defaultModel && provider === defaultProvider ? { isDefault: true } : {})
          })
          dispatchedEntries++
        }
      }
    }
  }

  // adetailer (YOLOv8 object detector models — single family, no diffusion-type
  // variation). DEFAULT-FILE-ONLY loop (same shape as tokenizer/audio_encoder):
  // one catalog entry per scanned file when `repo.adetailer.models` is present
  // (explicit file lists via repo scan); when only `default` is present, emit
  // a single default-only entry. Lenient: scan failure warns + skips, never
  // fails the build. Family = 'adetailer'; destination:
  // `data/models/adetailer/<provider>/<name>`.
  const adetailerSection = hub.repo.adetailer
  if (adetailerSection) {
    const adDefault = adetailerSection.default
    const adModels = adetailerSection.models
    // Case 1: explicit models array — scan each repo.
    if (adModels && adModels.length > 0) {
      for (const entry of adModels) {
        if (typeof entry.url !== 'string' || entry.url === '') {
          console.warn(`[hub] adetailer entry "${entry.label}" has no url; skipping`)
          continue
        }
        eligibleEntries++
        const source = getSourceForEntry(entry.url, entry.source ?? entry.domain)
        if (!source) {
          console.warn(`[hub] adetailer entry "${entry.label}" (${entry.url}): no model source for this URL's host — skipping`)
          continue
        }
        const repo = source.repoFromUrl(entry.url)
        // Normalize the optional path restriction (same grammar as diffusion entries).
        const raw = typeof entry.path === 'string' ? entry.path.trim() : ''
        const normalized = raw.replace(/^(?:\.\/|\/)+/, '').replace(/\/+$/, '')
        const rootOnly = raw !== '' && (normalized === '' || normalized === '.')
        const folder = rootOnly ? '' : normalized || undefined
        onProgress?.(`Scanning adetailer ${entry.url}`)
        let scanned: RepoFile[]
        try {
          // Adetailer entries have no model_version_ids filter — always undefined.
          scanned = await source.listFiles(repo, folder)
        } catch (e) {
          console.warn(
            `[hub] adetailer entry "${entry.label}" scan failed (${(e as Error).message}); contributing no rows`
          )
          onProgress?.(`Scan failed for adetailer ${entry.url} — skipping`)
          continue
        }
        // Optional exclude_filter (basename-only, OR-composed) applied to the
        // scanned rows; the Case-2 default-only branch has no scan and is untouched.
        const exclude = normalizeExcludeFilter(entry.exclude_filter)
        if (exclude.length > 0) scanned = scanned.filter((f) => !matchesExcludeFilter(f.path, exclude))
        for (const f of scanned) {
          const ext = f.path.toLowerCase()
          if (ext.endsWith('.gguf') || ext.endsWith('.safetensors')) {
            const name = folder !== undefined ? (f.path.split('/').pop() ?? f.path) : f.path
            entries.push({
              id: `adetailer:${name}:${f.path}`,
              type: 'adetailer' as ModelType,
              diffusionType: 'adetailer',
              name,
              label: entry.label ?? name,
              url: source.resolveUrl(repo, f.path),
              size: f.size,
              quant: quantFromName(f.path),
              repo,
              provider: entry.provider,
              source: source.name,
              ...(entry.description ? { description: entry.description } : {})
            })
            dispatchedEntries++
          }
        }
      }
    }
    // Case 2: default-only — resolve the default file and emit one entry.
    if (adDefault && typeof adDefault === 'object') {
      const def = adDefault as { provider?: string; file: string }
      if (typeof def.file === 'string' && def.file !== '') {
        // Try to resolve a URL if we have a default provider and a matching model entry.
        // Otherwise, fall back to scanning the first model repo (or skip if no models).
        const firstModel = adModels?.[0]
        if (firstModel && typeof firstModel.url === 'string' && firstModel.url !== '') {
          eligibleEntries++
          const source = getSourceForEntry(firstModel.url, firstModel.source ?? firstModel.domain)
          if (source) {
            const repo = source.repoFromUrl(firstModel.url)
            const defaultPath = source.normalizeFilePath?.(def.file) ?? def.file
            const name = defaultPath.split('/').pop() ?? defaultPath
            const url = source.resolveUrl(repo, defaultPath)
            const size = await headSize(url)
            entries.push({
              id: `adetailer:${name}:${defaultPath}`,
              type: 'adetailer' as ModelType,
              diffusionType: 'adetailer',
              name,
              label: name,
              url,
              size,
              quant: quantFromName(name),
              repo,
              provider: def.provider ?? firstModel.provider,
              source: source.name,
              isDefault: true
            })
            dispatchedEntries++
          }
        }
      }
    }
  }

  // vae (repo + default file; the legacy plain-URL form is still accepted).
  // A `path` restriction selects the folder whose direct children are scanned
  // for selectable rows — the same grammar as diffusion entries, except the
  // default is '/' (repo root's direct children) instead of a whole-repo
  // recursive scan. Every scanned model file becomes a row so the Settings →
  // VAE dialog can browse and choose; the configured `default` is always
  // emitted too (marked `isDefault`) even when it lives outside the scanned
  // folder.
  for (const [diffusionType, v] of Object.entries(hub.repo.vae)) {
    if (typeof v === 'string') {
      // Legacy plain-URL form: stored VERBATIM — no source dispatch, no
      // normalization, no resolveUrl (deriving a path from a *file* URL and
      // re-resolving it would double-prefix `resolve/main/` or otherwise
      // change the entry URL). No source stamp either: download-time routing
      // degrades to URL-host matching, which resolves HF correctly.
      onProgress?.(`Checking VAE ${v}`)
      const name = v.split('/').pop() ?? 'vae.safetensors'
      const size = await headSize(v)
      entries.push({
        id: `vae:${diffusionType}:${name}`,
        type: 'vae' as ModelType,
        diffusionType,
        name,
        label: name,
        url: v,
        size,
        quant: quantFromName(name),
        isDefault: true
      })
      continue
    }
    onProgress?.(`Checking VAE ${v.url}`)
    eligibleEntries++
    const source = getSourceForEntry(v.url, v.source ?? v.domain)
    if (!source) {
      console.warn(`[hub] vae entry "${diffusionType}" (${v.url}): no model source for this URL's host — skipping`)
      continue
    }
    const repo = source.repoFromUrl(v.url)
    // Split-file shape: `default_split_files` replaces the single `default`.
    // Inserted BEFORE the `.default` dereference below — a split entry has no
    // `default`, and `normalizeFilePath(undefined)` throws a TypeError that the
    // loop's try/catch does not wrap (it only covers `listFiles`), which would
    // crash the ENTIRE catalog build.
    const splitFiles = Array.isArray(v.default_split_files)
      ? v.default_split_files.filter((s) => typeof s === 'string' && s !== '')
      : []
    if (splitFiles.length > 0) {
      const splitName = typeof v.default_split_file_name === 'string' && v.default_split_file_name !== ''
        ? v.default_split_file_name
        : 'model.safetensors'
      await pushSplitEntry(entries, {
        type: 'vae' as ModelType,
        idPrefix: 'vae',
        diffusionType,
        repo,
        source,
        hubEntry: v,
        splitFiles,
        splitName
      })
      dispatchedEntries++
      continue // skip the repo tree scan
    }
    // `default` may be a full URL or a repo-relative path — normalize through the source.
    // Guarded: a split-file entry already `continue`d above, so `default` is present here.
    const defaultPath =
      typeof v.default === 'string' ? (source.normalizeFilePath?.(v.default) ?? v.default) : ''
    const defaultName = defaultPath.split('/').pop() ?? defaultPath

    // Normalize the optional `path` scan restriction:
    //   "/vae" -> "vae"  → scan that folder's direct children
    //   "/" (or "./", or a bare ".") -> '' → repo root's direct children
    //   absent/empty -> '' → repo root's direct children (the default)
    // Root-only is expressed as folder '' (see HuggingFaceSource.listFiles):
    // the direct-children filter there handles it, so no extra client-side
    // guard is needed here.
    const rawPath = typeof v.path === 'string' ? v.path.trim() : ''
    const normalizedPath = rawPath.replace(/^(?:\.\/|\/)+/, '').replace(/\/+$/, '')
    const rootOnly = rawPath !== '' && (normalizedPath === '' || normalizedPath === '.')
    const folder = rootOnly ? '' : (normalizedPath || '')

    let scanned: RepoFile[] = []
    try {
      scanned = await source.listFiles(repo, folder)
    } catch (e) {
      console.warn(
        `[hub] vae entry "${diffusionType}" (${v.url}) folder "${folder || '/'}' scan failed (${(e as Error).message}); contributing only the configured default`
      )
      onProgress?.(`Scan failed for /${folder || ''} in ${v.url} — using configured default only`)
    }

    // Optional exclude_filter (basename-only, OR-composed) — applied to the
    // SCAN rows only. The hasDefaultRow fallback below emits the configured
    // `default` unconditionally, so an over-broad filter can never leave a
    // VAE family without a default row.
    const exclude = normalizeExcludeFilter(v.exclude_filter)
    if (exclude.length > 0) scanned = scanned.filter((f) => !matchesExcludeFilter(f.path, exclude))

    const seen = new Set<string>()
    for (const f of scanned) {
      const ext = f.path.toLowerCase()
      if (!ext.endsWith('.gguf') && !ext.endsWith('.safetensors')) continue
      // A slash-name breaks the name↔disk contract (downloads store
      // basename(url), installed-tag matching compares basenames), so the
      // row name is the basename while the id/url keep the full path.
      const name = f.path.split('/').pop() ?? f.path
      if (seen.has(f.path)) continue
      seen.add(f.path)
      entries.push({
        id: `vae:${diffusionType}:${f.path}`,
        type: 'vae' as ModelType,
        diffusionType,
        name,
        label: name,
        url: source.resolveUrl(repo, f.path),
        size: f.size,
        quant: quantFromName(name),
        source: source.name,
        // provider selects the per-provider download subdirectory
        ...(v.provider ? { provider: v.provider } : {}),
        isDefault: name === defaultName
      })
      dispatchedEntries++
    }
    // The configured default must always be a selectable row so the family
    // has an `isDefault` to fall back to (the Models section's
    // defaultDepEntry relies on it). Emit it alone when the scan produced no
    // rows at all (broken/empty scan — preserving the pre-scan single-row
    // behavior), or when the default sits outside the scanned folder and no
    // scanned row matched it.
    const hasDefaultRow = entries.some(
      (e) => e.id === `vae:${diffusionType}:${defaultPath}`
    )
    if (!hasDefaultRow) {
      const vaeUrl = source.resolveUrl(repo, defaultPath)
      const size = await headSize(vaeUrl)
      entries.push({
        id: `vae:${diffusionType}:${defaultPath}`,
        type: 'vae' as ModelType,
        diffusionType,
        name: defaultName,
        label: defaultName,
        url: vaeUrl,
        size,
        quant: quantFromName(defaultName),
        source: source.name,
        ...(v.provider ? { provider: v.provider } : {}),
        isDefault: true
      })
      dispatchedEntries++
    }
  }

  // P2.3 tripwire: a source-dispatched build that produced ZERO entries while
  // the hub config had at least one dispatch-eligible entry means the source
  // registry was never populated (import-wiring regression — the lenient
  // unknown-source policy turns that into warn + skip for every row, i.e. a
  // silent empty catalog). Say so LOUDLY, once per build, pointing at the
  // wiring contract.
  if (dispatchedEntries === 0 && eligibleEntries > 0) {
    console.error(
      `[hub] catalog build dispatched 0 entries through any model source while ${eligibleEntries} hub entries were dispatch-eligible — the source registry is empty. 'src/main/services/sources/index.ts' must be imported before the first buildCatalog() call so registerSources() runs (hub.ts and models.ts both import './sources'); see plans/model-downloader-source.md §"File changes" (P2.3).`
    )
  }

  const catalog: HubCatalog = {
    scannedAt: Date.now(),
    // App identity now lives in application.json (hub.json no longer carries `name`).
    source: loadApplicationConfig().name,
    entries
  }
  return catalog
}

/**
 * The stamped model-source name for a download URL, read from the CACHED
 * catalog (hub-catalog.json) — the download-time routing hint consumed by
 * models.ts's `resolveSourceForUrl`. Matched by EXACT string equality against
 * `CatalogEntry.url` (the renderer passes the entry's URL verbatim into
 * `models:download` — no normalization — trimming, trailing-slash folding,
 * case folding — may be applied on either side, or a stored entry silently
 * stops matching its own download URL and degrades to host matching).
 * Returns undefined on a missing/corrupt cache, a URL miss, or an unstamped
 * (legacy plain-URL VAE) entry.
 */
export function catalogSourceForUrl(url: string): string | undefined {
  return catalogEntryForUrl(url)?.source
}

/**
 * The cached catalog entry for a download URL — the shared exact-URL lookup
 * behind `catalogSourceForUrl` (the routing hint) and `catalogNameForUrl`
 * (the stored-filename override). One parse, two consumers, so the two
 * lookups can never disagree about WHICH entry a URL belongs to.
 *
 * `type` narrows the match to the requesting model type when given: hub.json
 * sections can point DIFFERENT types at the SAME repo file (an encoder and a
 * vision section sharing one mmproj GGUF URL), and a type-agnostic first
 * match would hand a vision download the encoder row's family — mis-deriving
 * the family-scoped destination and short-circuiting against whatever file
 * the encoder row's family happens to hold.
 */
function catalogEntryForUrl(url: string, type?: ModelType): CatalogEntry | undefined {
  const p = catalogPath()
  if (!existsSync(p)) return undefined
  let catalog: HubCatalog
  try {
    catalog = JSON.parse(readFileSync(p, 'utf-8')) as HubCatalog
  } catch {
    return undefined
  }
  return catalog.entries?.find((e) => e.url === url && (type === undefined || e.type === type))
}

/**
 * The catalog entry's `name` for a download URL — the stored-filename
 * override threaded by models.ts's `downloadViaSource` into
 * `DownloadParams.filename` / the anonymous `downloadModel` fallback.
 * Exists for sources whose download URLs carry no filename in the path
 * (CivitAI's `/api/download/models/<versionId>` — the URL basename is a
 * bare version ID that `gen:start`'s extension-filtered basename matching
 * could never resolve). Same exact-URL-match semantics as
 * `catalogSourceForUrl`; undefined on a missing/corrupt cache or a URL miss
 * (the manager then falls back to the URL basename — the pre-existing HF
 * behavior).
 */
export function catalogNameForUrl(url: string): string | undefined {
  return catalogEntryForUrl(url)?.name
}

/**
 * The combined cached-catalog metadata for a download URL — `source` (the
 * download-time routing hint), `name` (the stored-filename override) and
 * `diffusionType` (the family-scoped destination key) in ONE lookup.
 * Replaces the two single-field accessors at the download chokepoint so a
 * download resolves source + filename + family from a single catalog parse
 * and the three can never disagree about WHICH entry a URL belongs to. Same
 * exact-URL-match semantics (and stale-cache degradation) as the two
 * accessors; undefined on a missing/corrupt cache or a URL miss.
 */
export interface CatalogMeta {
   source?: string
   name?: string
   diffusionType?: string
   /** the hub diffusion entry's `name` (e.g. comfy_org_boogu_image) */
   hubName?: string
   /** Split-file source paths (repo-relative) — threaded to the download layer. */
   splitFiles?: string[]
   /** The combined output filename for a split-file entry. */
   splitFileName?: string
   /** The repo slug (e.g. 'PixArt-alpha/PixArt-Sigma-XL-2-1024-MS') — needed to resolve per-file URLs. */
   repo?: string
   /**
    * Download destination override (yue2 VAE rows): the family dir the file
    * must land in beside the quant GGUFs (relative to the models root).
    * Threaded to the download layer instead of the per-type location.
    */
   destOverride?: string
   /** Entry-level `dependencies` block detection hint (yue2). */
   dependencies?: boolean
 }
 
 export function catalogMetaForUrl(url: string, type?: ModelType): CatalogMeta | undefined {
   const e = catalogEntryForUrl(url, type)
   if (!e) return undefined
   return {
     source: e.source,
     name: e.name,
     diffusionType: e.diffusionType,
     hubName: e.hubName,
     splitFiles: e.splitFiles,
     splitFileName: e.splitFileName,
     repo: e.repo,
     destOverride: e.destOverride,
     dependencies: e.dependencies
   }
 }

/**
 * The cached catalog entries at a fully-keyed location —
 * `(type, family, provider, basename)`. Consumers:
 * - `pathFor`'s URL gate (models.ts): a candidate whose location is not the
 *   requester's own slot is accepted only when an entry at the candidate's
 *   exact location carries the expected URL — the gate that keeps a
 *   cross-family fallback from silently serving a different URL's file.
 * - gen:start (ipc.ts): pins each resolution site's `expectUrl` from the
 *   entries at the site's location (the alternates set — the first is as
 *   good as any).
 *
 * Matching: `family` against `entry.diffusionType` exactly; `name`
 * basename-matched (a slashed catalog name matches its on-disk basename
 * after downloads.ts's basename-normalized storage); `provider` normalized
 * `?? 'default'` on BOTH sides (entries without a configured provider are
 * downloaded under the `default` provider dir) — an ABSENT provider argument
 * matches entries at any provider (the caller then wants the whole
 * location-ambiguous set; the first entry is as good as any). Reads the
 * cached catalog directly (the existing per-call parse pattern); an empty
 * array on a missing/corrupt cache.
 */
export function catalogEntriesForLocation(
  type: ModelType,
  family: string,
  provider: string | undefined,
  name: string
): CatalogEntry[] {
  const p = catalogPath()
  if (!existsSync(p)) return []
  let catalog: HubCatalog
  try {
    catalog = JSON.parse(readFileSync(p, 'utf-8')) as HubCatalog
  } catch {
    return []
  }
  const base = name.split('/').pop() ?? name
  const wantProv = provider && provider.trim() !== '' ? provider : 'default'
  return (catalog.entries ?? []).filter((e) => {
    if (e.type !== type || e.diffusionType !== family) return false
    if ((e.name.split('/').pop() ?? e.name) !== base) return false
    if (provider === undefined) return true
    return (e.provider ?? 'default') === wantProv
  })
}

/**
 * The high-noise companion for a MoE (groupId) catalog entry — the cached
 * catalog entry with the same type/family/groupId whose `useAs` is
 * `high_noise_diffusion_model`, preferring the same provider. Undefined when
 * the entry carries no groupId (a plain single-file model) or the catalog is
 * stale (no groupId rows — the "Refresh the hub in Settings → Models" case;
 * gen:start surfaces a rescan hint for it).
 */
export function catalogHighNoiseCompanion(
  type: ModelType,
  family: string,
  provider: string | undefined,
  groupId: string
): CatalogEntry | undefined {
  const p = catalogPath()
  if (!existsSync(p)) return undefined
  let catalog: HubCatalog
  try {
    catalog = JSON.parse(readFileSync(p, 'utf-8')) as HubCatalog
  } catch {
    return undefined
  }
  const wantProv = provider && provider.trim() !== '' ? provider : 'default'
  const members = (catalog.entries ?? []).filter(
    (e) => e.type === type && e.diffusionType === family && e.groupId === groupId
  )
  return (
    members.find(
      (e) => e.useAs === 'high_noise_diffusion_model' && (e.provider ?? 'default') === wantProv
    ) ?? members.find((e) => e.useAs === 'high_noise_diffusion_model')
  )
}

/**
 * The bundle members for a download URL — the cached catalog entries sharing
 * the clicked entry's `groupId` (same type + family), the clicked entry
 * included. One member (the clicked entry itself) when it carries no
 * `groupId` (a plain single-file model); an empty array on a missing/corrupt
 * cache or a URL miss. Consumed by `downloadViaSource` in models.ts to fan a
 * MoE bundle click out to every member (WAN low/high-noise pairs).
 */
export function catalogBundleForUrl(url: string): CatalogEntry[] {
  const p = catalogPath()
  if (!existsSync(p)) return []
  let catalog: HubCatalog
  try {
    catalog = JSON.parse(readFileSync(p, 'utf-8')) as HubCatalog
  } catch {
    return []
  }
  const clicked = catalog.entries?.find((e) => e.url === url)
  if (!clicked) return []
  if (!clicked.groupId) return [clicked]
  return (catalog.entries ?? []).filter(
    (x) =>
      x.type === clicked.type &&
      x.diffusionType === clicked.diffusionType &&
      x.groupId === clicked.groupId
  )
}

/**
 * One downloadable companion target composed from the FRESH hub config —
 * the download URL, the stored file basename and the section's provider.
 * This is the same URL composition buildCatalog's default-file synthesis
 * uses, so a fresh catalog's rows and these targets are byte-identical —
 * but the targets resolve even when the CACHED CATALOG is stale (the rows
 * for a newly added companion family only exist after a rescan, while the
 * fresh config is always current).
 */
export interface CompanionTarget {
  type: ModelType
  url: string
  name: string
  provider?: string
  /** The CONFIGURED family these targets belong to (the `requires` item's
   *  `from`) — the requester's own slot the download must land in. */
  family: string
  /**
   * Download destination override (yue2 dependencies): a path relative to
   * the models root (e.g. `diffusion/yue2/audio_cpp/sidecars/foo.json`) —
   * honored by the download layer INSTEAD of the per-type family dir, so
   * sidecars land in `<family dir>/sidecars/` and VAEs beside the GGUFs.
   */
  destOverride?: string
}

/**
 * The download target(s) for ONE companion kind + family: the hub section's
 * default file (every `defaults[]` file for an encoder bundle family), with
 * the URL composed through the section's model source. The legacy plain-URL
 * string form of `repo.vae` is honored (the URL IS the file — no source
 * dispatch, the same permissive degradation buildCatalog's vae loop uses).
 * Empty when the family declares no section, no usable URL, or no default
 * file — never throws.
 */
export function companionTargetsFor(kind: CompanionKind, family: string): CompanionTarget[] {
  const hubRepo = loadHubConfig().repo
  // Every section entry shares the { url, provider?, source?, domain? } shape;
  // `default` (all) and `defaults[]` (encoder only) select the files.
  interface Section {
    url?: unknown
    provider?: unknown
    source?: unknown
    domain?: unknown
    default?: unknown
    defaults?: unknown
    /** Split-file shape: an array of repo-relative source paths (or full URLs). */
    default_split_files?: unknown
    /** The combined output filename for a split-file entry. */
    default_split_file_name?: unknown
  }
  let sectionObj: Section | undefined
  let legacyUrl: string | undefined
  switch (kind) {
    case 'vae': {
      const v = hubRepo.vae?.[family]
      if (typeof v === 'string') legacyUrl = v
      else sectionObj = v as Section | undefined
      break
    }
    case 'encoder':
      sectionObj = hubRepo.encoder?.[family] as Section | undefined
      break
    case 'audio_encoder':
      sectionObj = hubRepo.audio_encoder?.[family] as Section | undefined
      break
    case 'vision':
      sectionObj = hubRepo.vision?.[family] as Section | undefined
      break
    case 'tokenizer':
      sectionObj = hubRepo.tokenizer?.[family] as Section | undefined
      break
    case 'audio_vae':
      sectionObj = hubRepo.audio_vae?.[family] as Section | undefined
      break
    case 'latent_upscaler':
      sectionObj = hubRepo.latent_upscaler?.[family] as Section | undefined
      break
    case 'embedding':
      sectionObj = hubRepo.embedding?.[family] as Section | undefined
      break
  }
  if (legacyUrl !== undefined) {
    return [{ type: kind, url: legacyUrl, name: legacyUrl.split('/').pop() ?? legacyUrl, family }]
  }
  const so = sectionObj
  const url = typeof so?.url === 'string' && so.url !== '' ? so.url : undefined
  if (!url || !so) return []
  const provider = typeof so.provider === 'string' ? so.provider : undefined
  const sourceName = typeof so.source === 'string' ? so.source : undefined
  const domain = typeof so.domain === 'string' ? so.domain : undefined
  const defaultsArr = Array.isArray(so.defaults) ? (so.defaults as { file?: unknown }[]) : undefined
  // Split-file shape: `default_split_files` replaces the single `default`.
  // Emit ONE synthetic `split:` URL target (name = the combined output filename)
  // so the self-heal / requires fan-out works from the FRESH config even while
  // the cached catalog is stale. No repo tree scan — the files are explicit.
  const splitFilesRaw = so.default_split_files
  const splitFiles = Array.isArray(splitFilesRaw)
    ? (splitFilesRaw as unknown[]).filter((s) => typeof s === 'string' && s !== '')
    : []
  if (splitFiles.length > 0) {
    const splitName = typeof so.default_split_file_name === 'string' && so.default_split_file_name !== ''
      ? so.default_split_file_name
      : 'model.safetensors'
    // A split-file entry is only resolvable when the URL is a real repo URL
    // (the synthetic `split:` target carries no URL to resolve). Fall back to
    // no targets when `url` is absent (a legacy plain-URL VAE string has no
    // `default_split_files`, so this branch is unreachable there).
    if (url) {
      const source = getSourceForEntry(url, sourceName ?? domain)
      if (!source) {
        console.warn(
          `[hub] companion section "${kind}/${family}" (${url}): no model source for this URL's host — skipping`
        )
        return []
      }
      const splitUrl = `split:${source.repoFromUrl(url)}/${splitName}`
      return [{ type: kind, url: splitUrl, name: splitName, family, ...(provider !== undefined ? { provider } : {}) }]
    }
    return []
  }
  const files: string[] =
    kind === 'encoder' && defaultsArr !== undefined && defaultsArr.length > 0
      ? defaultsArr.map((d) => (typeof d?.file === 'string' ? d.file : '')).filter((f) => f !== '')
      : typeof so.default === 'string' && so.default !== ''
        ? [so.default]
        : []
  if (files.length === 0) return []
  const source = getSourceForEntry(url, sourceName ?? domain)
  if (!source) {
    console.warn(
      `[hub] companion section "${kind}/${family}" (${url}): no model source for this URL's host — skipping`
    )
    return []
  }
  const slug = source.repoFromUrl(url)
  const out: CompanionTarget[] = []
  for (const f of files) {
    const p = source.normalizeFilePath?.(f) ?? f
    out.push({
      type: kind,
      url: source.resolveUrl(slug, p),
      name: p.split('/').pop() ?? p,
      family,
      ...(provider !== undefined ? { provider } : {})
    })
  }
  return out
}

/**
 * The `requires` companion download targets for a diffusion type — EVERY
 * file the entry's `requires` block declares (all kinds, scalar-or-array),
 * deduped by URL. Read entirely from the FRESH hub config, so the download
 * fan-out in models.ts's `downloadViaSource` works even while the cached
 * catalog is stale (a catalog-rows lookup would degrade to nothing exactly
 * when the companions are new). Consumed by models.ts.
 */
export function requiresCompanionTargets(diffusionType: string, hubName?: string): CompanionTarget[] {
  const pool = loadHubConfig().repo.diffusion
  // A family may map to SEVERAL hub entries (multiple providers); the hub
  // entry `name` pins the exact entry when present, falling back to the first
  // family match (the pre-hubName behavior).
  const entry =
    (hubName ? pool.find((d) => d.family === diffusionType && d.name === hubName) : undefined) ??
    pool.find((d) => d.family === diffusionType)
  const r = entry?.requires
  if (!r || typeof r !== 'object') return []
  const out: CompanionTarget[] = []
  const seen = new Set<string>()
  for (const kind of COMPANION_KINDS) {
    const raw = r[kind]
    if (!raw) continue
    const items = (Array.isArray(raw) ? raw : [raw]) as { from?: unknown }[]
    for (const item of items) {
      const from = typeof item.from === 'string' && item.from !== '' ? item.from : undefined
      if (!from) continue
      for (const t of companionTargetsFor(kind, from)) {
        if (seen.has(t.url)) continue
        seen.add(t.url)
        out.push(t)
      }
    }
  }
  return out
}

/**
 * The entry-level `dependencies` download targets for a diffusion entry —
 * the sidecar files (`dependencies.others[]`, direct resolve/main URLs) with
 * a dest override rooting them at `<family dir>/<dirname>/<basename>`, plus
 * the VAE companions (`dependencies.vae` catalog) with a dest override into
 * the family dir beside the quant GGUFs (D5 — the CLI rejects absolute
 * component paths, so they must NOT land in the audio_vae per-type location).
 * Read entirely from the FRESH hub config (the requiresCompanionTargets
 * design), so the download fan-out works while the cached catalog is stale.
 */
export function dependenciesTargets(diffusionType: string, hubName?: string): CompanionTarget[] {
  const pool = loadHubConfig().repo.diffusion
  const entry =
    (hubName ? pool.find((d) => d.family === diffusionType && d.name === hubName) : undefined) ??
    pool.find((d) => d.family === diffusionType)
  const deps = entry?.dependencies
  if (!deps || typeof deps !== 'object') return []
  const out: CompanionTarget[] = []
  const seen = new Set<string>()
  const familyDir = `diffusion/${entry!.family}/${entry!.provider}`
  // Sidecars: direct URLs, no repo/path composition.
  for (const o of Array.isArray(deps.others) ? deps.others : []) {
    if (o === null || typeof o !== 'object') continue
    const url = typeof o.url === 'string' ? o.url : ''
    const dirname = typeof o.dirname === 'string' && o.dirname !== '' ? o.dirname : undefined
    if (!url || !dirname) continue
    const base = url.split('/').pop() ?? url
    if (!base || seen.has(url)) continue
    seen.add(url)
    out.push({
      type: 'diffusion' as ModelType,
      url,
      name: base,
      provider: entry!.provider,
      family: entry!.family,
      destOverride: `${familyDir}/${dirname}/${base}`
    })
  }
  // VAE companions: catalog items resolved through the entry's source.
  const dv = deps.vae
  if (dv && typeof dv === 'object') {
    const url = typeof dv.url === 'string' ? dv.url : ''
    if (url) {
      const source = getSourceForEntry(url)
      if (!source) {
        console.warn(`[hub] dependencies.vae entry "${entry!.name}" (${url}): no model source for this URL's host — skipping`)
      } else {
        const depRepo = source.repoFromUrl(url)
        for (const item of Array.isArray(dv.catalog) ? dv.catalog : []) {
          if (item === null || typeof item !== 'object') continue
          for (const f of Array.isArray(item.items) ? item.items : []) {
            if (f === null || typeof f !== 'object' || typeof f.file !== 'string' || f.file === '') continue
            const p = source.normalizeFilePath?.(f.file) ?? f.file
            const base = p.split('/').pop() ?? p
            const depUrl = source.resolveUrl(depRepo, p)
            if (seen.has(depUrl)) continue
            seen.add(depUrl)
            out.push({
              type: 'audio_vae' as ModelType,
              url: depUrl,
              name: base,
              provider: entry!.provider,
              family: entry!.family,
              destOverride: `${familyDir}/${base}`
            })
          }
        }
      }
    }
  }
  return out
}

/**
 * All cached catalog entries of ONE type — the shared catalog read behind the
 * LLM enhancer's default-model resolution (`effectiveLlm` in llm.ts) and the
 * background default-model ensure in index.ts. Empty array on a missing or
 * corrupt cache (the permissive-degradation pattern of the other accessors).
 */
export function catalogEntriesForType(type: ModelType): CatalogEntry[] {
  const p = catalogPath()
  if (!existsSync(p)) return []
  let catalog: HubCatalog
  try {
    catalog = JSON.parse(readFileSync(p, 'utf-8')) as HubCatalog
  } catch {
    return []
  }
  return (catalog.entries ?? []).filter((e) => e.type === type)
}

export interface HubService {
  get: () => HubCatalog | null
  refresh: (onProgress?: (msg: string) => void) => Promise<HubCatalog>
}

export function createHubService(): HubService {
  function get(): HubCatalog | null {
    const p = catalogPath()
    if (!existsSync(p)) return null
    try {
      return JSON.parse(readFileSync(p, 'utf-8')) as HubCatalog
    } catch {
      return null
    }
  }

  async function refresh(onProgress?: (msg: string) => void): Promise<HubCatalog> {
    const catalog = await buildCatalog(onProgress)
    const p = catalogPath()
    mkdirSync(join(p, '..'), { recursive: true })
    writeFileSync(p, JSON.stringify(catalog, null, 2))
    return catalog
  }

  return { get, refresh }
}
