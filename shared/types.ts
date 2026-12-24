/**
 * Myriad Frame — Electron + Vue 3 desktop front-end for sd-cli (stable-diffusion.cpp).
 * Author: Lemuel Raganas
 * License: Apache License 2.0 — permissive; allows use, modification, and distribution
 * (commercial or private) provided the license notice and copyright are preserved.
 */

// Shared types used by main, preload and renderer.

export type ModelType =
  | 'diffusion'
  | 'encoder'
  | 'vae'
  | 'vision'
  | 'lora'
  | 'tokenizer'
  | 'audio_encoder'
  | 'audio_vae'
  | 'latent_upscaler'
  | 'embedding'
  | 'llm'
  | 'pixel_upscaler'
  | 'adetailer'
  | 'ip_adapter'
  | 'clip_vision'
  | 'control_net'

/**
 * Renderer theme key. Kept open-ended (`string`) so new themes can be added in
 * `theme.ts` without touching every type site, but the known set is listed here
 * for documentation and autocomplete.
 */
export type ThemeKey =
  | 'default'
  | 'halloween'
  | 'christmas'
  /** Any future theme key added to the registry in `theme.ts`. */
  | (string & {})

// ---------- configurations/hub.json ----------

/** A diffusion model definition from hub.json (top-level model_families array). */
export interface HubDiffusionModel {
  name: string
  label: string
  /** inference type (e.g. 'text_to_image', 'video', 'image_to_video') */
  type: string
  /** legacy optional mode field — the shipped hub.json no longer carries it */
  mode?: string
  /**
   * Upstream access requirement for the family's repos: 'auth' = downloads
   * require an API token, 'gated' = a token PLUS accepting the terms/license
   * on the model page. Absent/null = freely downloadable. Surfaced as an
   * accent badge in the model picker and Settings → Models, read from the
   * FRESH hub config (`accessForFamily()` in renderer deps.ts) so a newly
   * configured family badges without a catalog rescan.
   */
  access?: 'auth' | 'gated' | null
  /** Short layman description of the family's capability (shown in the model picker). */
  description?: string
  /**
   * Optional custom tags for the family (e.g. ["experimental"]). Surfaced as
   * accent-colored badges in the model picker and Settings → Models, read from
   * the FRESH hub config (`familyTags()` in renderer deps.ts) so a newly
   * configured family's tags appear without a catalog rescan. Absent/null = no tags.
   */
  tags?: string[]
}

/**
 * A repo-level gate entry from hub.json `repo.gated[]`: tags individual HuggingFace
 * repos (not entire families) with download gate requirements. URL patterns use a
 * trailing `*` for prefix matching (e.g. "https://huggingface.co/elix3r/*").
 */
export interface HubGatedEntry {
  /** Wildcard URL pattern (trailing `*` = prefix match), e.g. "https://huggingface.co/elix3r/*" */
  url: string
  /** Gate types that apply to matching repos */
  type: ('token:tos' | 'token:auth')[]
}

/**
 * One exclude_filter rule — excludes scanned files whose BASENAME matches.
 * Rules are OR-composed: a file is excluded if ANY rule matches it.
 */
export interface HubExcludeFilterRule {
  /** substring/prefix/suffix/exact token to match against the file basename */
  pattern: string
  /** how pattern is matched against the basename (case per case_sensitive) */
  constraint: 'startswith' | 'contains' | 'endswith' | 'equals'
  /** match case-sensitively when true; default false (case-insensitive) */
  case_sensitive?: boolean
}

/**
 * hub.json `inference_types` — per-inference-type composer metadata
 * (e.g. `text_to_video: { text_input: true, accepts: null }`). Informational:
 * the sampling.json per-type channels are the operative gates.
 */
export type HubInferenceTypes = Record<
  string,
  { text_input: boolean; accepts: string[] | null }
>

/** A model provider from hub.json — a flat `{ name, label }` entry. */
export interface HubProvider {
  /** provider key (e.g. 'unsloth', 'black_forest_labs') */
  name: string
  /** human-readable label (e.g. 'Unsloth') */
  label: string
}

/** Entry in hub.json repo.diffusion — a quantized diffusion model from a HuggingFace repo. */
export interface HubDiffusionEntry {
  /** provider key (e.g. 'unsloth', 'abenzerps') */
  provider: string
  /** unique model name (e.g. 'unsloth_qwen_image_2.1') */
  name: string
  /** human-readable label (e.g. 'Unsloth/Qwen Image 2.1') */
  label: string
  /** inference type (e.g. 'image') */
  inference_type: string
  /** quantization type (e.g. 'gguf') */
  quant_type: string
  /** family this model belongs to (e.g. 'qwen_image_2_1', 'z_image') */
  family: string
  /** HuggingFace repo URL */
  url: string
  /** short description shown in the model picker (from hub.json) */
  description?: string
  /**
   * optional repo-relative folder of `url` to restrict the scan to
   * (e.g. '/TURBO' — that folder's direct files); '/' scans only the repo
   * root's direct files (no recursion)
   */
  path?: string
  /**
   * Optional CivitAI version filter (CivitAI entries only): when present and
   * non-null, the hub scan lists ONLY the model versions whose ids appear
   * here — e.g. `[2948058]` pins the entry to that version's files (with
   * `path: '/'`, its primary file). Ignored by every other source.
   * Absent/null → every version is listed (subject to `path`).
   */
  model_version_ids?: number[]
  /**
   * Optional pagination cap (HuggingFace entries): the maximum number of
   * PAGES the HF tree scan fetches (100 files per page). Absent → 1 page.
   * Ignored by every other source.
   */
  max_page?: number
  /**
   * Optional model-source override: a source name (`huggingface`) or a domain
   * (`huggingface.co`) that forces source selection regardless of the URL
   * host. `source` wins over `domain` when both are present. Absent → the
   * source is derived from the URL's hostname.
   */
  source?: string
  /** Optional domain override (see `source`); `source` wins when both are set. */
  domain?: string
  /**
   * `requires` block: the diffusion family each companion model resolves
   * from, instead of the session's own diffusionType (e.g. a
   * `wan2_2_t2v` entry requires the `wan2_1` VAE + encoder). Absent keys
   * resolve from the entry's own diffusion_type.
   *
   * EVERY kind accepts BOTH the scalar `{ from }` form (one companion file,
   * emitted under the kind's default CLI flag — see
   * `COMPANION_USE_AS_DEFAULTS`) and the ARRAY of `{ from, use_as }` pairs
   * form — one entry per companion file to emit (e.g. hunyuan_video_1_5 needs
   * a `qwen2_5_vl_7b_instruct` file as `--llm` AND a `byt5_small_glyphxl`
   * file as `--t5xxl`, each from a different family).
   */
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
  /**
   * Optional scan-time exclusion filter: files whose BASENAME matches any
   * rule are omitted from the catalog. OR-composed; malformed rules degrade
   * to no filtering. Not applied to `catalog[]`-based entries (no scan).
   */
  exclude_filter?: HubExcludeFilterRule[]
  /**
   * Static multi-file catalog (WAN MoE pairs): one item = one selectable
   * quant = the LOW-NOISE expert plus (optionally) its HIGH-NOISE partner.
   * When present the hub scan is skipped entirely and one catalog row is
   * emitted per item file (stamped `useAs` + `groupId`).
   */
  catalog?: HubDiffusionCatalogItem[]
  /**
   * Optional entry-level dependencies (yue2 today): companion files that live
   * in the SAME repo as the main GGUF and must land BESIDE it on disk (the
   * CLI resolves component paths relative to `--model`). Unlike the `requires`
   * block (which resolves through the global `repo.*` companion sections),
   * these are entry-local:
   * - `vae`: a VAE catalog (same shape as `catalog[]`) emitted as extra
   *   `audio_vae` rows whose download dest is OVERRIDDEN to the family dir
   *   beside the quant GGUFs (never `data/models/audio_vae/…`); `default`
   *   names a catalog item and pre-selects the row.
   * - `others`: direct `resolve/main` URLs of sidecar files (JSON/tiktoken)
   *   fanned out at download time into `<family dir>/<dirname>/<basename>`.
   */
  dependencies?: {
    vae?: {
      url: string
      path?: string
      /** catalog item name pre-selected as the default VAE (e.g. the f16 row) */
      default?: string
      catalog: HubDiffusionCatalogItem[]
    }
    others?: { url: string; dirname: string }[]
  }
}

/** One selectable quant of a diffusion `catalog[]` entry (MoE pair). */
export interface HubDiffusionCatalogItem {
  /** group id — shared by every file of the same quant (e.g. `..._q4_k_m`) */
  name: string
  /** human-readable label (e.g. "QuantStack/Wan2.2-T2V-A14B Q4_K_M") */
  label: string
  /** the files of this quant and the CLI slot each is passed under */
  items: { file: string; use_as: string }[]
}

/** The closed set of diffusion `catalog[].items[].use_as` values (hub.json). */
export const DIFFUSION_USE_AS = ['diffusion-model', 'high_noise_diffusion_model'] as const

/** One file of an encoder bundle (sd3.5-style). */
export interface HubEncoderDefault {
  /** repo-relative file path (or full URL) of the encoder file */
  file: string
  /** flag name the file is passed as at spawn (e.g. 'clip_g', 't5xxl') */
  use_as: string
}

/** Encoder entry from hub.json repo.encoder. */
export interface HubEncoderEntry {
  /** provider key (e.g. 'unsloth', 'abenzerps') — selects the download subdirectory */
  provider?: string
  /** human-readable label (unused by the bundle path; bundle descriptors take their label from the file basename) */
  label?: string
  url: string
  /**
   * Single-file shape: repo-relative file path (or full URL) of the default encoder.
   * Bundle shape: an array of `{ file, use_as }` pairs (SD3.5-style multi-encoder).
   * Exactly one of `default` / `defaults` is expected per entry.
   */
  default?: string
  /** array of `{ file, use_as }` pairs — the multi-file encoder bundle */
  defaults?: HubEncoderDefault[]
  /**
   * Entry-level flag name for the SINGLE-file (`default`) shape (e.g.
   * `t5xxl` for the wan umt5-xxl encoder) — when set, the default encoder is
   * emitted as `--<use_as> <path>` instead of `--llm`. Ignored on bundle
   * entries (each `defaults[]` item carries its own `use_as`).
   */
  use_as?: string
  /**
   * Optional model-source override: a source name (`huggingface`) or a domain
   * (`huggingface.co`) that forces source selection regardless of the URL
   * host. `source` wins over `domain` when both are present. Absent → the
   * source is derived from the URL's hostname.
   */
  source?: string
  /** Optional domain override (see `source`); `source` wins when both are set. */
  domain?: string
  /**
   * Optional repo-relative folder of `url` whose direct children are scanned
   * for additional downloadable encoders (e.g. '/split_files/text_encoders').
   * When set, the catalog lists every .gguf file in that folder alongside the
   * configured default so the user can download / re-download / set-default
   * any of them. Absent → only the configured default is scanned (legacy
   * behavior). '/' selects the repo root's direct children.
   */
  path?: string
  /**
   * Optional scan-time exclusion filter: files whose BASENAME matches any
   * rule are omitted from the catalog. OR-composed; malformed rules degrade
   * to no filtering. Not applied to configured `default`/`defaults[]` files.
   */
  exclude_filter?: HubExcludeFilterRule[]
  /**
   * Split-file shape: an array of repo-relative file paths (or full URLs)
   * that are downloaded individually and concatenated (in order) into a
   * single file. Mutually exclusive with `default` — an entry carries ONE of
   * the two.
   */
  default_split_files?: string[]
  /** The combined output filename (e.g. 'model.safetensors'). Required when `default_split_files` is set. */
  default_split_file_name?: string
}

/** VAE entry from hub.json repo.vae. */
export interface HubVaeEntry {
  /** provider key (e.g. 'unsloth', 'black_forest_labs') — selects the download subdirectory */
  provider?: string
  url: string
  /**
   * Single-file shape: repo-relative file path (or full URL) of the default
   * VAE. Optional — a split-file entry (`default_split_files`) carries no
   * `default` (the split-file entry is the default).
   */
  default?: string
  /**
   * Split-file shape: an array of repo-relative file paths (or full URLs)
   * that are downloaded individually and concatenated (in order) into a
   * single file. Mutually exclusive with `default` — an entry carries ONE of
   * the two.
   */
  default_split_files?: string[]
  /** The combined output filename (e.g. 'model.safetensors'). Required when `default_split_files` is set. */
  default_split_file_name?: string
  /**
   * Optional repo-relative folder whose direct children are scanned for VAE
   * rows (a scan instruction, not the resolved default). Absent → the repo
   * root's direct children (`/`). Direct children only — no recursion. The
   * configured `default` is always emitted as a row marked `isDefault`,
   * regardless of `path`.
   */
  path?: string
  /**
   * Optional scan-time exclusion filter: files whose BASENAME matches any
   * rule are omitted from the catalog. OR-composed; malformed rules degrade
   * to no filtering. Not applied to the configured `default` (always emitted).
   */
  exclude_filter?: HubExcludeFilterRule[]
  /**
   * Optional model-source override: a source name (`huggingface`) or a domain
   * (`huggingface.co`) that forces source selection regardless of the URL
   * host. `source` wins over `domain` when both are present. Absent → the
   * source is derived from the URL's hostname. (The legacy plain-URL VAE
   * form — a bare URL string — cannot carry an override and relies on
   * URL-host matching only.)
   */
  source?: string
  /** Optional domain override (see `source`); `source` wins when both are set. */
  domain?: string
}

/** Vision (mmproj) entry from hub.json repo.vision. */
export interface HubVisionEntry {
  /** provider key (e.g. 'qwen') — selects the download subdirectory */
  provider?: string
  label?: string
  url: string
  /**
   * Single-file shape: repo-relative file path (or full URL) of the default
   * vision (mmproj) model. Optional — a split-file entry (`default_split_files`)
   * carries no `default` (the split-file entry is the default).
   */
  default?: string
  /**
   * Split-file shape: an array of repo-relative file paths (or full URLs)
   * that are downloaded individually and concatenated (in order) into a
   * single file. Mutually exclusive with `default` — an entry carries ONE of
   * the two.
   */
  default_split_files?: string[]
  /** The combined output filename (e.g. 'model.safetensors'). Required when `default_split_files` is set. */
  default_split_file_name?: string
  /**
   * Optional scan-time exclusion filter: files whose BASENAME matches any
   * rule are omitted from the catalog. OR-composed; malformed rules degrade
   * to no filtering. Not applied to the configured `default` (always emitted).
   */
  exclude_filter?: HubExcludeFilterRule[]
  /**
   * Optional model-source override: a source name (`huggingface`) or a domain
   * (`huggingface.co`) that forces source selection regardless of the URL
   * host. `source` wins over `domain` when both are present. Absent → the
   * source is derived from the URL's hostname.
   */
  source?: string
  /** Optional domain override (see `source`); `source` wins when both are set. */
  domain?: string
}

/** Tokenizer entry from hub.json repo.tokenizer. */
export interface HubTokenizerEntry {
  /** provider key (e.g. 'open_moss_team') — selects the download subdirectory */
  provider?: string
  label?: string
  url: string
  /** repo-relative file path (or full URL) of the tokenizer file (e.g. 'tokenizer.json') */
  default: string
  /**
   * Optional model-source override: a source name (`huggingface`) or a domain
   * (`huggingface.co`) that forces source selection regardless of the URL
   * host. `source` wins over `domain` when both are present. Absent → the
   * source is derived from the URL's hostname.
   */
  source?: string
  /** Optional domain override (see `source`); `source` wins when both are set. */
  domain?: string
}

/** IP Adapter entry from hub.json repo.ip_adapter — a downloadable adapter weight.
 *  Same shape as LoRA entries but keyed by `families` (the loop's actual expansion key). */
export interface HubIpAdapterEntry {
  provider: string
  label: string
  description?: string
  url: string
  path?: string
  /** optional CivitAI version filter (same rule as diffusion entries) */
  model_version_ids?: number[]
  /** optional pagination cap (HuggingFace entries; same rule as diffusion entries) */
  max_page?: number
  /** optional scan-time exclusion filter (same semantics as diffusion entries) */
  exclude_filter?: HubExcludeFilterRule[]
  families: string[]
  /** optional model-source override (same semantics as diffusion entries) */
  source?: string
  /** optional domain override (see `source`); `source` wins when both are set. */
  domain?: string
}
export type HubClipVisionEntry = HubIpAdapterEntry

/** Control Net entry from hub.json repo.control_net — a downloadable control net weight.
 *  Same shape as IP-Adapter entries but `families` is OPTIONAL (control_net
 *  entries are LoRA-style global: no family scoping, the dialog shows ALL). */
export interface HubControlNetEntry {
  provider: string
  label: string
  description?: string
  url: string
  path?: string
  /** optional CivitAI version filter (same rule as diffusion entries) */
  model_version_ids?: number[]
  /** optional pagination cap (HuggingFace entries; same rule as diffusion entries) */
  max_page?: number
  /** optional scan-time exclusion filter (same semantics as diffusion entries) */
  exclude_filter?: HubExcludeFilterRule[]
  /** LoRA-style global — control_net entries legitimately have no families key */
  families?: string[]
  /** optional model-source override (same semantics as diffusion entries) */
  source?: string
  /** optional domain override (see `source`); `source` wins when both are set. */
  domain?: string
}

/** LoRA entry from hub.json repo.lora — a downloadable LoRA adapter repo
 *  (CivitAI model page or HuggingFace repo). Unlike the other repo sections,
 *  a lora entry serves MULTIPLE diffusion types (`families[]`) and has
 *  no `default` file — every scanned file is a catalog row. */
export interface HubLoraEntry {
  /** provider key (e.g. 'captain_daddy') — recorded on entries + the download registry */
  provider: string
  /** human-readable label (e.g. 'ENI Pattern') */
  label: string
  /** short description shown in the LoRA browser */
  description?: string
  /** diffusion types this LoRA is offered for */
  families: string[]
  /** CivitAI model URL or HuggingFace repo URL */
  url: string
  /** optional scan restriction — same grammar as diffusion entries ('/' = repo-root direct children, absent = whole repo) */
  path?: string
  /** optional CivitAI version filter (same rule as diffusion entries) */
  model_version_ids?: number[]
  /** optional pagination cap (HuggingFace entries; same rule as diffusion entries) */
  max_page?: number
  /** optional scan-time exclusion filter (same semantics as diffusion entries) */
  exclude_filter?: HubExcludeFilterRule[]
  /** optional model-source override (same semantics as diffusion entries) */
  source?: string
  /** optional domain override (see `source`); `source` wins when both are set. */
  domain?: string
}

/** Pixel-upscaler entry from hub.json repo.pixel_upscaler — a GROUP → ARRAY map
 *  (unlike audio_vae/latent_upscaler which map a diffusionType to a single
 *  entry). The group key (e.g. 'esregan') is the catalog family used for the
 *  family-scoped on-disk layout and `pathFor` resolution; every scanned file
 *  of the repo is a catalog row, with `default` naming the file that MUST be
 *  present on first launch (background download). */
export interface HubPixelUpscalerEntry {
  /** provider key (e.g. 'wbruna') — selects the download subdirectory */
  provider?: string
  /** human-readable label (e.g. 'Wagner Bruna/ESREGAN') */
  label?: string
  /** short description shown in Settings → Upscaler */
  description?: string
  url: string
  /** optional repo-relative folder restriction — same grammar as diffusion entries ('/' = repo-root direct children, absent = whole repo) */
  path?: string
  /** optional scan-time exclusion filter (same semantics as diffusion entries) */
  exclude_filter?: HubExcludeFilterRule[]
  /** repo-relative file path (or full URL) of the default upscaler model */
  default: string
  /** Optional model-source override (same semantics as the other repo sections). */
  source?: string
  /** Optional domain override (see `source`); `source` wins when both are set. */
  domain?: string
}

/** ADetailer (YOLOv8 object detector) entry from hub.json repo.adetailer. */
export interface HubAdetailerEntry {
  /** provider key (e.g. 'exe_ai_harness') — selects the download subdirectory */
  provider: string
  /** human-readable label (e.g. 'Exe AI/ADetailer YOLOv8') */
  label: string
  /** short description shown in Settings → Adetailer */
  description?: string
  /** HuggingFace repo URL */
  url: string
  /** optional repo-relative folder restriction — same grammar as diffusion entries ('/' = repo-root direct children, absent = whole repo) */
  path?: string
  /** optional scan-time exclusion filter (same semantics as diffusion entries) */
  exclude_filter?: HubExcludeFilterRule[]
  /** optional model-source override (same semantics as the other repo sections). */
  source?: string
  /** optional domain override (see `source`); `source` wins when both are set. */
  domain?: string
}

/** Audio-encoder entry from hub.json repo.audio_encoder (e.g. wav2vec2 for Wan2.2 S2V). */
export interface HubAudioEncoderEntry {
  /** provider key (e.g. 'comfy_org') — selects the download subdirectory */
  provider?: string
  label?: string
  url: string
  /**
   * Single-file shape: repo-relative file path (or full URL) of the audio
   * encoder. Optional — a split-file entry (`default_split_files`) carries no
   * `default` (the split-file entry is the default).
   */
  default?: string
  /**
   * Split-file shape: an array of repo-relative file paths (or full URLs)
   * that are downloaded individually and concatenated (in order) into a
   * single file. Mutually exclusive with `default` — an entry carries ONE of
   * the two.
   */
  default_split_files?: string[]
  /** The combined output filename (e.g. 'model.safetensors'). Required when `default_split_files` is set. */
  default_split_file_name?: string
  /** Optional model-source override (same semantics as the other repo sections). */
  source?: string
  /** Optional domain override (see `source`); `source` wins when both are set. */
  domain?: string
}

/** One LLM type definition from hub.json (top-level llm_models array). */
export interface HubLlmModel {
  /** machine name (e.g. 'gemma_3_1b_it') — the catalog family key */
  name: string
  /** human-readable label (e.g. 'Gemma 3 1B IT') */
  label: string
}

/** One selectable quant of an LLM `catalog[]` entry. */
export interface HubLlmCatalogItem {
  /** group id — the catalog ITEM name (e.g. `unsloth_gemma_3_1b_it_q4_k_m`) */
  name: string
  /** human-readable label (e.g. 'Unsloth/Gemma-3 IT @q4km') */
  label: string
  /** the GGUF files of this item (an EXPLICIT list — no repo scan) */
  items: { file: string }[]
}

/** Provider entry from hub.json repo.llm.models — an explicit-file-list LLM repo. */
export interface HubLlmEntry {
  /** LLM type key (e.g. 'gemma_3_1b_it') — the family-scoped destination dir */
  llm_type: string
  /** quantization container type (e.g. 'gguf') */
  quant_type: string
  /** HuggingFace repo URL (tree URL) */
  url: string
  /** optional repo-relative folder restriction (informational for v1 — the catalog is explicit) */
  path?: string
  /** the selectable catalog items, each an explicit file list */
  catalog: HubLlmCatalogItem[]
}

/** hub.json repo.llm.default — the default enhancer configuration. */
export interface HubLlmDefault {
  /** LLM type key (e.g. 'gemma_3_1b_it') */
  llm_type: string
  /** provider key of the default model (e.g. 'unsloth') */
  provider: string
  /** default catalog ITEM name (e.g. 'unsloth_gemma_3_1b_it_q4_k_m') — NOT a file basename */
  model: string
  /** flash attention: 'on' | 'off' */
  flash_attention: 'on' | 'off'
  /** K-cache type (e.g. 'q8_0', 'f16') */
  k_cache: string
  /** V-cache type (e.g. 'q8_0', 'f16') */
  v_cache: string
  /** context size (-c) */
  context_size: number
  /** eval batch size (-b) */
  eval_batch_size: number
  /** chunk batch size (-ub) */
  chunk_batch_size: number
  /** sampling temperature (--temp) */
  temp: number
  /** min-p sampling (--min-p) */
  min_p: number
  /** top-p sampling (--top-p) */
  top_p: number
  /** top-k sampling (--top-k) */
  top_k: number
  /** repeat penalty (--repeat-penalty) */
  repeat_penalty: number
}

/** One `repo.llm.system_prompts` entry — a system prompt for a model family (and optional target). */
export interface LlmSystemPromptEntry {
  /** family name(s) this prompt applies to; 'default' = fallback */
  family: string | string[]
  /** optional target discriminator — 'lyric_gen' = the lyrics writer */
  for?: string
  /** the prompt text */
  role: string
}

/** Normalize a family name for matching: lowercase, no underscores (so
 *  `ace_step_1_5` matches `ace_step1_5` in either direction — the hub config
 *  and the catalog/session constants spell ACE-Step differently). */
export function normalizeLlmFamily(s: string): string {
  return s.toLowerCase().replace(/_/g, '')
}

/** True when a system_prompts entry's `family` (string or array) matches the
 *  request family (normalized comparison; any array member matches).
 *  Defensive against hand-edited settings: a non-string/array `family`
 *  never matches. */
export function llmEntryFamilyMatches(entry: LlmSystemPromptEntry, family: string): boolean {
  if (!entry || typeof family !== 'string' || family.trim() === '') return false
  const want = normalizeLlmFamily(family)
  const fams: unknown[] = Array.isArray(entry.family) ? entry.family : [entry.family]
  return fams.some((f) => typeof f === 'string' && normalizeLlmFamily(f) === want)
}

/** First entry matching `(family, target)` — `target` absent matches only
 *  entries without a `for` discriminator; present matches only entries whose
 *  `for` equals it. `undefined` when `family` is empty/absent. Entries with
 *  a non-string/empty `role` or a malformed `family` are skipped. */
export function matchLlmSystemPrompt(
  entries: LlmSystemPromptEntry[],
  family?: string,
  target?: string
): LlmSystemPromptEntry | undefined {
  if (!Array.isArray(entries)) return undefined
  const want = family?.trim()
  if (!want) return undefined
  return entries.find(
    (e) =>
      e != null &&
      typeof e.role === 'string' &&
      e.role.trim() !== '' &&
      (target ? e.for === target : e.for === undefined) &&
      llmEntryFamilyMatches(e, want)
  )
}

/** The 'default'-family entry for a target — with-for pass, then without-for
 *  pass; `family` matched via `llmEntryFamilyMatches(e, 'default')`
 *  (normalized, array-tolerant — a superset of an exact
 *  `e.family === 'default'` check, so plain-string entries behave
 *  identically). Entries with a non-string/empty `role` or a malformed
 *  `family` are skipped. */
export function matchDefaultSystemPrompt(
  entries: LlmSystemPromptEntry[],
  target?: string
): LlmSystemPromptEntry | undefined {
  if (!Array.isArray(entries)) return undefined
  const isUsable = (e: LlmSystemPromptEntry): boolean =>
    e != null &&
    typeof e.role === 'string' &&
    e.role.trim() !== '' &&
    llmEntryFamilyMatches(e, 'default')
  if (target) {
    const withFor = entries.find((e) => isUsable(e) && e.for === target)
    if (withFor) return withFor
  }
  return entries.find((e) => isUsable(e) && e.for === undefined)
}

/** The hub.json repo.llm section (LLM prompt enhancer). Optional — older overrides lack it. */
export interface HubLlmSection {
  /** family-aware system prompts (array of { family, role, for? } entries) */
  system_prompts?: LlmSystemPromptEntry[]
  /** provider key -> LLM repo entry (explicit catalog, no repo scan) */
  models?: Record<string, HubLlmEntry>
  /** the default enhancer configuration (resolved through the catalog) */
  default?: HubLlmDefault
}

export interface HubConfig {
  /** "last updated" marker carried by the file (and the override) as-is */
  updatedOn: string
  /** top-level model family definitions */
  model_families: HubDiffusionModel[]
  /** available model providers */
  providers: HubProvider[]
  /** per-inference-type composer metadata; optional (older overrides lack it) */
  inference_types?: HubInferenceTypes
  /** top-level LLM type definitions (the prompt enhancer); optional — older overrides lack it */
  llm_models?: HubLlmModel[]
  repo: {
    /** diffusionType -> VAE repo + default file; the legacy plain-URL form is still accepted at runtime */
    vae: Record<string, HubVaeEntry | string>
    /** diffusionType -> encoder repo + default file (single-file `default`) or encoder bundle (`defaults[]`) */
    encoder: Record<string, HubEncoderEntry>
    /** diffusionType -> vision (mmproj) repo + default file, when the diffusion_type needs a vision model; absent when none does */
    vision?: Record<string, HubVisionEntry>
    /** diffusionType -> tokenizer repo + default file, when the diffusion_type needs a tokenizer; absent when none does */
    tokenizer?: Record<string, HubTokenizerEntry>
    /** diffusionType -> audio encoder (wav2vec2) repo + default file (Wan2.2 S2V); absent when none does */
    audio_encoder?: Record<string, HubAudioEncoderEntry>
    /** diffusionType -> audio VAE repo + default file (LTX 2.5 audio track); absent when none does */
    audio_vae?: Record<string, HubVaeEntry>
    /** diffusionType -> latent upscaler repo + default file (LTX 2.5 hires fix); absent when none does */
    latent_upscaler?: Record<string, HubVaeEntry>
    /**
     * Companion family -> embedding repo + default file (ACE-Step text
     * conditioning); absent when none does. Keyed by the `requires.from`
     * value (e.g. `qwen3_embedding_0_6b`) — the same resolution-key contract
     * every other repo section follows.
     */
    embedding?: Record<string, HubVaeEntry>
    /** GROUP -> array of pixel-upscaler repo entries (ESRGAN via `sd-cli -M upscale`); absent when none configured */
    pixel_upscaler?: Record<string, HubPixelUpscalerEntry[]>
    /** list of downloadable diffusion model quantizations */
    diffusion: HubDiffusionEntry[]
    /** downloadable LoRA adapters; optional so older hub.json overrides without it stay valid */
    lora?: HubLoraEntry[]
    /** LLM (prompt-enhancer) repos + defaults; optional so older hub.json overrides without it stay valid */
    llm?: HubLlmSection
    /** ADetailer (YOLOv8 object detector) models — single family, no diffusion-type variation */
    adetailer?: {
      /** the default model to download on first launch */
      default?: { provider: string; file: string }
      /** downloadable model entries */
      models?: HubAdetailerEntry[]
    }
    /** downloadable IP Adapter weights; optional so older hub.json overrides without it stay valid */
    ip_adapter?: HubIpAdapterEntry[]
    /** downloadable CLIP-Vision encoders; optional so older hub.json overrides without it stay valid */
    clip_vision?: HubClipVisionEntry[]
    /** downloadable Control Net weights; optional so older hub.json overrides without it stay valid */
    control_net?: HubControlNetEntry[]
    /**
     * Repo-level gate tags: individual HuggingFace repos can be tagged with
     * gate types (token:auth = requires API token, token:tos = token + ToS
     * acceptance). Takes precedence over model_families[].access. Optional so
     * older hub.json overrides without it stay valid.
     */
    gated?: HubGatedEntry[]
  }
}

// ---------- configurations/sampling.json ----------

/**
 * A sampling.json value descriptor: `show` gates the per-session override row
 * (NEVER the default emission) and `default` is the effective value when no
 * override is set.
 */
export interface SamplingField<T> {
  show: boolean
  default: T
}

/**
 * A sampling.json input-channel descriptor: `show` gates the composer button,
 * `max` caps the channel and `accepts` (glob list or null) feeds the file
 * picker filters.
 */
export interface SamplingChannel {
  show: boolean
  max: number
  accepts: string[] | null
}

/** One sampling.json per-diffusion_type entry (descriptor shape). */
export interface SamplingDefaults {
  /** generation mode: 'img_gen' (default, no -M flag), 'vid_gen' (-M vid_gen), or 'seedvr_upscale' (-M dgl) */
  mode: 'img_gen' | 'vid_gen' | 'seedvr_upscale'
  /** how the model file is passed to sd-cli: 'standalone' (default) passes
   *  weights-only files via `--diffusion-model`, with conditioners/VAE as
   *  separate files; 'all_in_one' passes a full checkpoint (conditioners +
   *  VAE inside the file) via `--model` */
  diffusion_behavior: 'all_in_one' | 'standalone'
  /** reference images — repeatable `--ref-image` */
  image_reference: SamplingChannel
  /** explicit input images — single `--init-img` (+ `--strength`) */
  image_input: SamplingChannel
  /** end image — `--end-img` (FLF2V); dormant while every entry has show:false */
  end_image_input: SamplingChannel
  /** driving audio — `--audio` (Wan2.2 S2V) */
  audio_input: SamplingChannel
  /** reference audio — repeatable `--ref-audio` (MiniMax-H3 Ref2VA standalone WAV
   *  reference) */
  audio_reference: SamplingChannel
  /** control video — `--control-video` (VACE; a frames DIRECTORY, not a file) */
  video_input: SamplingChannel
  /** reference video — repeatable `--ref-video` (MiniMax-H3 Ref2VA reference video
   *  frame directory at 24 fps; a frames DIRECTORY, not a media file — the
   *  `accepts` globs are informational for this channel) */
  video_reference: SamplingChannel
  /** video frame count — `--video-frames` (vid_gen only; sd-cli default 1) */
  frames: SamplingField<number | null> & { max: number }
  /** video frame rate — `--fps` (vid_gen only; sd-cli default 24) */
  frame_rate: SamplingField<number | null> & { max: number }
  /** VACE control-frames directory override (informational; the composer picks the dir) */
  control_video: SamplingField<string | null>
  /** denoise strength for img2img runs — emitted as `--strength` only
   *  alongside the init image (sd-cli default 0.75) */
  strength: SamplingField<number>
  /** sample steps; `null` default ⇒ no `--steps` flag (sd-cli default 20) */
  steps: SamplingField<number | null>
  /** high-noise expert steps — `--high-noise-steps` (MoE pairs only) */
  high_steps: SamplingField<number | null>
  cfg: SamplingField<number>
  /** high-noise expert CFG — `--high-noise-cfg-scale` (MoE pairs only) */
  high_cfg: SamplingField<number | null>
  sampler: SamplingField<string>
  /** high-noise expert sampler — `--high-noise-sampling-method` (MoE pairs only) */
  high_sampler: SamplingField<string | null>
  scheduler: SamplingField<string | null>
  width: SamplingField<number>
  height: SamplingField<number>
  negative: SamplingField<string | null>
  /** positive (main) prompt gating: `show` is display-only; `required` gates
   *  the Generate button — when false a type may run with an empty prompt, so
   *  the renderer does not block and buildArgs emits no `--prompt` */
  positive_prompt: { show: boolean; required: boolean }
  /** flow-model shift; `null` default ⇒ no `--flow-shift` flag (sd-cli auto) */
  flow_shift: SamplingField<number | null>
  /** inpainting / outpainting support (composer Inpaint/Outpaint buttons) */
  allow_inpainting: { show: boolean }
  /** paint-tool support (composer Paint button) */
  allow_painting: { show: boolean }
  /** image upscale (hover/lightbox "Upscale image…" button) — `show` gates the
   *  button (configurations/sampling.json); `accepts` (glob list) restricts the
   *  button to previewed paths whose extension matches one of the globs */
  image_upscaler: { show: boolean; accepts?: string[] | null }
  /** previous-image chaining (composer 'Use previous image' checkbox):
   *  `show` gates the checkbox + its As input/As Reference dropdown and
   *  `default` is the checkbox's initial checked state */
  use_previous_image: SamplingField<boolean>
  /** LTX spatial-latent upscale master switch — `--hires` (hires fix) */
  upscale: SamplingField<boolean>
  /** ADetailer (YOLOv8 object-detector repair pass) — `show` gates the
   *  composer ADetailer button (configurations/sampling.json) */
  adetailer: { show: boolean }
  /** IP Adapter support — `show` gates the composer IP Adapter button */
  ip_adapter: { show: boolean }
  /** Control Net support — `show` gates the composer Control Net button */
  control_net: { show: boolean }
  /** highres-fix second-pass steps — `--hires-steps`; `null` ⇒ omit the flag
   *  (sd-cli default 0 = reuse `--steps`) */
  upscaler_steps: SamplingField<number | null>
  /** arbitrary key=value model args — `--model-args`; `null` ⇒ omit the flag
   *  (sd-cli default); `show` gates the per-session override row */
  model_args: SamplingField<string | null>
  /** SeedVR2 upscale factor — `--dgl-arg factor=` (seedvr_upscale only) */
  upscale_factor: SamplingField<number | null>
  /** SeedVR2 DGL window size — `--dgl-arg window_size=` (seedvr_upscale only); null ⇒ template default (5 image / 1 video) */
  window_size: SamplingField<number | null>
}

export type SamplingConfig = Record<string, SamplingDefaults>

/** The on-disk sampling.json file shape (wrapper with updatedOn + inner config). */
export interface SamplingFileConfig {
  updatedOn: string
  sampling: SamplingConfig
}

/**
 * Flat scalar override shape — what `settings.json` (per-type sampling
 * overrides) and the session file (`session.inputs.sampling`) store. Values
 * merge into the matching descriptor's `default`; absent keys keep the
 * sampling.json config. The same merge lives in main's `effectiveSampling()`
 * and the renderer's `samplingFor()` — both must stay descriptor-aware.
 */
export interface SamplingOverrideValues {
  steps?: number | null
  high_steps?: number | null
  /** null ⇒ the whitelist DELETES the key = inherit (a null descriptor
   *  default ⇒ the flag is omitted at spawn) */
  cfg?: number | null
  high_cfg?: number | null
  strength?: number | null
  sampler?: string | null
  high_sampler?: string | null
  scheduler?: string
  /** finite number (incl 0) ⇒ `--flow-shift`; ''/null ⇒ no flag */
  flow_shift?: number | '' | null
  frames?: number | null
  frame_rate?: number | null
  /** per-type negative prompt override ('' = inherit) */
  negative?: string | null
  width?: number
  height?: number
  /** finite integer in [0, SEED_MAX] ⇒ fixed `--seed`; null/absent ⇒ random per run */
  seed?: number | '' | null
  /** LTX spatial-latent upscale master switch (checkbox; blank ⇒ false) */
  upscale?: boolean
  /** highres-fix second-pass steps; finite ≥ 0 stores as-is (0 ≡ reuse `--steps`);
   *  null/'' ⇒ `--hires-steps` omitted */
  upscaler_steps?: number | null
  /** free-form `--model-args` string (key=value list); ''/null ⇒ no flag */
  modelArgs?: string | null
  /** session-only universal sd-cli arguments (raw CLI string, e.g.
   *  `--flow-match on --cfg-rescale 0.7`); parsed into tokens at spawn and
   *  appended after all app-emitted flags (user args win on duplicates).
   *  ''/null ⇒ nothing appended */
  args?: string | null
  /** SeedVR2 upscale factor (--dgl-arg factor=); null/absent ⇒ omit the arg */
  upscale_factor?: number | null
  /** SeedVR2 DGL window size (--dgl-arg window_size=); null/absent ⇒ template default */
  window_size?: number | null
}

/**
 * The descriptor-shaped fallback for a diffusion type missing from
 * sampling.json — and, more importantly, the COMPLETION BASE every merge
 * site spreads a configured entry over: gen:start reads every channel/value
 * descriptor UNGUARDED (`sampling.X.show`), so an entry that predates a
 * descriptor key (e.g. boogu_image lacking `control_video`) must be completed
 * or the generation crashes with "Cannot read properties of undefined".
 * Every channel closed, img_gen, sd-cli-default sampling values.
 */
export const FALLBACK_SAMPLING: SamplingDefaults = {
  mode: 'img_gen',
  diffusion_behavior: 'standalone',
  image_reference: { show: false, max: 0, accepts: null },
  image_input: { show: false, max: 0, accepts: null },
  end_image_input: { show: false, max: 0, accepts: null },
  audio_input: { show: false, max: 0, accepts: null },
  audio_reference: { show: false, max: 0, accepts: null },
  video_input: { show: false, max: 0, accepts: null },
  video_reference: { show: false, max: 0, accepts: null },
  frames: { show: false, max: 0, default: 0 },
  frame_rate: { show: false, max: 0, default: 0 },
  control_video: { show: false, default: null },
  strength: { show: false, default: 0.75 },
  steps: { show: false, default: 25 },
  high_steps: { show: false, default: null },
  cfg: { show: false, default: 1.0 },
  high_cfg: { show: false, default: null },
  sampler: { show: false, default: 'euler' },
  high_sampler: { show: false, default: null },
  scheduler: { show: false, default: null },
  width: { show: false, default: 1024 },
  height: { show: false, default: 1024 },
  negative: { show: false, default: null },
  positive_prompt: { show: true, required: true },
  flow_shift: { show: false, default: null },
  allow_inpainting: { show: false },
  allow_painting: { show: false },
  image_upscaler: { show: false },
  use_previous_image: { show: false, default: false },
  upscale: { show: false, default: false },
  upscaler_steps: { show: false, default: null },
  adetailer: { show: false },
  ip_adapter: { show: false },
  control_net: { show: false },
  model_args: { show: false, default: null },
  upscale_factor: { show: false, default: null },
  window_size: { show: false, default: null }
}

/** Merge flat scalar overrides into a descriptor record (shared semantics). */
export function applySamplingOverrides(
  base: SamplingDefaults,
  overrides: SamplingOverrideValues | null | undefined
): SamplingDefaults {
  const out: SamplingDefaults = { ...base }
  const o = overrides ?? {}
  const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
  if (o.steps !== undefined) out.steps = { ...out.steps, default: o.steps }
  if (o.high_steps !== undefined) out.high_steps = { ...out.high_steps, default: o.high_steps }
  if (num(o.cfg) !== undefined) out.cfg = { ...out.cfg, default: o.cfg as number }
  if (o.high_cfg !== undefined) out.high_cfg = { ...out.high_cfg, default: o.high_cfg }
  if (num(o.strength) !== undefined) out.strength = { ...out.strength, default: o.strength as number }
  if (typeof o.sampler === 'string' && o.sampler.trim()) out.sampler = { ...out.sampler, default: o.sampler }
  if (o.high_sampler !== undefined) out.high_sampler = { ...out.high_sampler, default: o.high_sampler }
  if (typeof o.scheduler === 'string' && o.scheduler.trim()) out.scheduler = { ...out.scheduler, default: o.scheduler }
  if (o.flow_shift !== undefined) out.flow_shift = { ...out.flow_shift, default: o.flow_shift as number | null }
  if (o.frames !== undefined) out.frames = { ...out.frames, default: o.frames }
  if (o.frame_rate !== undefined) out.frame_rate = { ...out.frame_rate, default: o.frame_rate }
  if (typeof o.negative === 'string') out.negative = { ...out.negative, default: o.negative }
  else if (o.negative === null) out.negative = { ...out.negative, default: null }
  if (num(o.width) !== undefined) out.width = { ...out.width, default: o.width as number }
  if (num(o.height) !== undefined) out.height = { ...out.height, default: o.height as number }
  // upscale: checkbox semantics — the payload crosses IPC as untyped JSON, so
  // read the raw value as unknown before comparing. A PRESENT value always
  // normalizes to a definite boolean ('checked'/'true' → true, everything
  // else → false); absent ⇒ no override, descriptor default stands.
  const rawUpscale = (o as { upscale?: unknown }).upscale
  if (rawUpscale !== undefined) {
    out.upscale = {
      ...out.upscale,
      default: rawUpscale === true || rawUpscale === 'checked' || rawUpscale === 'true'
    }
  }
  // upscaler_steps: a finite number ≥ 0 stores as-is (0 ≡ "reuse --steps",
  // same effect as omitting the flag); null / '' (empty string ≡ null for
  // safety) / any other non-number ⇒ null (⇒ --hires-steps omitted); absent
  // ⇒ no override.
  const rawUpscalerSteps = (o as { upscaler_steps?: unknown }).upscaler_steps
  if (rawUpscalerSteps !== undefined) {
    out.upscaler_steps = {
      ...out.upscaler_steps,
      default:
        typeof rawUpscalerSteps === 'number' && Number.isFinite(rawUpscalerSteps) && rawUpscalerSteps >= 0
          ? rawUpscalerSteps
          : null
    }
  }
  // model_args: a non-empty trimmed string overrides; '' / null ⇒ no override
  // (descriptor default stands ⇒ the flag is omitted at spawn). Absent ⇒ no
  // override.
  const rawModelArgs = (o as { modelArgs?: unknown }).modelArgs
  if (rawModelArgs !== undefined) {
    const trimmed = typeof rawModelArgs === 'string' ? rawModelArgs.trim() : ''
    out.model_args = { ...out.model_args, default: trimmed ? trimmed : null }
  }
  if (o.upscale_factor !== undefined) out.upscale_factor = { ...out.upscale_factor, default: o.upscale_factor }
  if (o.window_size !== undefined) out.window_size = { ...out.window_size, default: o.window_size }
  return out
}

/** Canonical list of sd-cli sampling methods (from `--sampling-method` help). */
export const SAMPLER_METHODS = [
  'euler', 'euler_a', 'heun', 'dpm2', 'dpm++2s_a', 'dpm++2m', 'dpm++2mv2',
  'ipndm', 'ipndm_v', 'lcm', 'ddim_trailing', 'tcd', 'res_multistep', 'res_2s',
  'er_sde', 'euler_cfg_pp', 'euler_a_cfg_pp', 'euler_ge', 'dpm++2m_sde',
  'dpm++2m_sde_bt', 'lms'
] as const

/** Canonical list of sd-cli schedulers (from `--scheduler` help). */
export const SCHEDULERS = [
  'discrete', 'karras', 'exponential', 'ays', 'gits', 'sgm_uniform', 'simple',
  'smoothstep', 'kl_optimal', 'lcm', 'bong_tangent', 'ltx2', 'logit_normal',
  'flux2', 'flux', 'beta', 'llada_image'
] as const

/**
 * App-level default sampler — the app always emits `--sampling-method`, and
 * sd-cli's own default is model-family-dependent (euler for Flux/SD3/Wan,
 * euler_a otherwise). Used by the ChatPanel request fallback
 * (`sampler: s?.sampler ?? DEFAULT_SAMPLER`), replacing the hardcoded 'euler'
 * literal so the default lives in one place.
 */
export const DEFAULT_SAMPLER = 'euler'

/**
 * Sentinel for the Scheduler dropdown: emit no --scheduler flag (sd-cli
 * default). Also the value stored in a session override when the user picks
 * "model-specific" — session overrides never store null for the scheduler, so
 * downstream checks stay single-path.
 */
export const SCHEDULER_MODEL_DEFAULT = 'model-specific'

/** sd-cli's seed bounds: 32-bit unsigned (man.txt:257 — "-s, --seed  RNG seed
 *  (default: 42, use random seed for < 0)"). */
export const SEED_MAX = 4294967295

/** True for a storable fixed seed — a finite integer in [0, SEED_MAX]. Rejects
 *  '', null, undefined, negatives, and out-of-range values. Shared by the
 *  session-sampling dialog, the sessions whitelist, gen:start, and buildArgs. */
export function isValidSeed(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= SEED_MAX
}

// ---------- configurations/resolution.json ----------
export interface ResolutionEntry {
  name: string
  width: number
  height: number
  /** authoring metadata — display label from resolution.json (`name` mirrors it at runtime) */
  label?: string
  /** authoring metadata — aspect string such as "16:9" */
  aspect?: string
  /** authoring metadata — "landscape" | "portrait" | "none" (square) */
  orientation?: 'landscape' | 'portrait' | 'none'
}

export type ResolutionConfig = Record<string, ResolutionEntry[]>

// ---------- configurations/runtime.json ----------
export type RuntimeKey =
  | 'windows_cuda'
  | 'windows_cuda12'
  | 'windows_cuda12_libraries'
  | 'windows_rocm'
  | 'windows_vulkan'
  | 'windows_cpu'
  | 'macos_silicon'
  | 'linux_amd'
  | 'linux_vulkan'
  | 'linux_cpu'

/** version (e.g. "1053") -> runtime key -> download url */
export type RuntimeReleases = Record<string, Partial<Record<RuntimeKey, string>>>

/**
 * Shape of `configurations/runtime.json` (and the `data/runtime.json`
 * override): an `updatedOn` marker plus the `releases` map of version ->
 * runtime key -> download url. Legacy flat overrides (version keys at the
 * top level, written before the `releases` wrapper) are accepted by
 * `validateRuntimeConfig` and wrapped into this shape by
 * `normalizeRuntimeConfig` at load time.
 */
export interface RuntimeConfig {
  /** "last updated" marker carried by the file (and the override) as-is */
  updatedOn: string
  /** version (e.g. "1053") -> runtime key -> download url */
  releases: RuntimeReleases
}

// ---------- configurations/ffmpeg.json ----------
/**
 * One per-platform ffmpeg download entry. `archive` selects the extraction
 * strategy: `zip` (Windows/macOS) or `tar.xz` (Linux — Node has no built-in
 * xz support, so extraction shells out to `tar -xf`).
 */
export interface FfmpegPlatformEntry {
  /** static ffmpeg build URL; empty string = no build for this key */
  url: string
  archive: 'zip' | 'tar.xz'
}

/**
 * Shape of `configurations/ffmpeg.json`: per-platform download URLs for
 * static ffmpeg builds. Key resolution order is `<platform>_<arch>` first
 * (e.g. `macos_arm64`), then the generic platform key (`macos`).
 */
export interface FfmpegConfig {
  updatedOn: string
  platforms: Record<string, FfmpegPlatformEntry>
}

/** Result of `runtime:checkUpdates` (Settings → Runtime → Check). */
export interface RuntimeCheckResult {
  /** true when the remote config differed from the active one and was written */
  updated: boolean
  /** versions present in the remote config but not in the previous one */
  newVersions: string[]
  /** versions present in the previous config but not in the remote one */
  removedVersions: string[]
}

// ---------- configurations/application.json ----------
/** App identity (name / label / version), shipped with the app. */
export interface ApplicationConfig {
  /** machine name (e.g. 'myriad_frame') */
  name: string
  /** human-readable label (e.g. 'Myriad Frame') */
  label: string
  /** app version (e.g. '0.1.1'); kept manually in sync with package.json */
  version: string
  /** Debug flags — only active when present in configurations/application.json */
  debug?: {
    /** When true, enables the sd-cli command preview (gen:preview) in the composer */
    preview?: boolean
    /** When true (default), the app cleans up intermediate artifacts after a
     * generation completes or fails (e.g. the extracted frames dir for
     * seedvr_upscale video input). Set to false to retain those artifacts. */
    cleanup?: boolean
  }
}

/** Result of `hub:checkUpdates` (Settings → Models → Check). */
export interface HubCheckResult {
  /** true when the remote config differed from the active one and was written */
  updated: boolean
  /** diffusion model names present in the remote config but not in the previous one */
  addedModels: string[]
  /** diffusion model names present in the previous config but not in the remote one */
  removedModels: string[]
}

/**
 * Which configs have unapplied remote changes, detected by the launch-time
 * update check (`checkForConfigUpdates`). Detect-only: applying is a manual
 * Settings → Models/Runtime → `Check` action. Delivered to the renderer via
 * the `updates:available` push and the `updates:get` pull (null until the
 * first launch check of the session completes).
 */
export interface ConfigUpdateStatus {
  /** the remote hub.json differs from the active one */
  hub: boolean
  /** the remote runtime.json differs from the active one */
  runtime: boolean
  /** the remote audio_runtime.json differs from the active one */
  audioRuntime?: boolean
}

export interface AllConfigs {
  hub: HubConfig
  sampling: SamplingConfig
  resolution: ResolutionConfig
  runtime: RuntimeConfig
  application: ApplicationConfig
}

// ---------- hub catalog (cached) ----------
export interface CatalogEntry {
  /** unique id: `${type}:${diffusionType}:${fileName}` */
  id: string
  type: ModelType
  diffusionType: string
  /** file name on disk, e.g. Qwen3-VL-8B-Instruct-Q4_K_S.gguf */
  name: string
  label: string
  url: string
  size?: number
  quant?: string
  isDefault?: boolean
  repo?: string
  provider?: string
  /** per-repo short description (from hub.json diffusion entries) */
  description?: string
  /** for an encoder bundle file, the CLI flag name it is passed as (e.g. 'clip_g', 't5xxl') */
  useAs?: string
  /**
   * MoE group id (diffusion `catalog[]` entries only) — shared by every file
   * of one quant (the low-noise primary + its high-noise companion). The
   * picker groups rows by it and gen:start derives the high-noise companion
   * from it.
   */
  groupId?: string
  /**
   * The hub.json diffusion entry's `name` (e.g. `comfy_org_boogu_image`) —
   * stamped by buildCatalog on every diffusion row. This is the key a session
   * saves as `diffusionName` so the entry's hub configuration (its
   * `requires` block, path restriction, version filter…) can be looked up
   * directly even when a family maps to several hub entries.
   */
  hubName?: string
  /**
   * Resolved `requires` from-family names (diffusion entries only) — the
   * family each companion model resolves from instead of the entry's own
   * diffusion_type. Absent keys resolve from the entry's diffusionType.
   *
   * EVERY kind is either a plain family `string` (the scalar form — one
   * companion file under the kind's default CLI flag) or an array of
   * `{ from, useAs }` descriptors (one companion file per item, each from its
   * own family, each emitted under its own flag). `requiresFrom()` in hub.ts
   * collapses a single-item array whose `use_as` is the kind default to the
   * plain string; custom-`use_as` and multi-item arrays stay arrays.
   */
  requires?: {
    vae?:             string | { from: string; useAs: string }[]
    encoder?:         string | { from: string; useAs: string }[]
    audio_encoder?:   string | { from: string; useAs: string }[]
    vision?:          string | { from: string; useAs: string }[]
    tokenizer?:       string | { from: string; useAs: string }[]
    audio_vae?:       string | { from: string; useAs: string }[]
    latent_upscaler?: string | { from: string; useAs: string }[]
    embedding?:       string | { from: string; useAs: string }[]
  }
  /**
   * Model source provenance + download-time routing key (e.g. 'huggingface') —
   * the post-override resolved source NAME stamped by buildCatalog on every
   * source-dispatched entry. NOT the same as `HubCatalog.source` (the app
   * name from application.json). Entries that bypass a source (legacy
   * plain-URL VAE strings) carry no stamp and degrade to URL-host matching
   * at download time.
   */
  source?: string
  /**
   * Split-file source paths (repo-relative) — present when this entry is a
   * split-file composite.
   */
  splitFiles?: string[]
  /** The combined output filename for a split-file entry. */
  splitFileName?: string
  /**
   * Detection hint: the source hub entry carries an entry-level
   * `dependencies` block (VAE companions + sidecars). Stamped by buildCatalog
   * on every row of that entry so the download-time fan-out can detect it
   * even from a stale-cached catalog row; the FRESH hub config remains the
   * source of truth for the target pass (requiresCompanionTargets pattern).
   */
  dependencies?: boolean
  /**
   * Download destination override (yue2 VAE rows): the family-scoped dir the
   * file must land in BESIDE the quant GGUFs (relative to the models root,
   * e.g. `diffusion/yue2/audio_cpp/yue2-vae-f16.gguf`). Honored by the
   * download + existence-probe paths INSTEAD of pathFor's per-type location.
   */
  destOverride?: string
}

export interface HubCatalog {
  scannedAt: number
  /** app identity from application.json — NOT the per-entry model-source routing key (CatalogEntry.source) */
  source: string
  entries: CatalogEntry[]
}

// ---------- sessions ----------
export interface ChatImage {
  /** absolute path on disk */
  path: string
  name: string
  /** total generation time in ms (spawn → done, incl. any ffmpeg conversion);
   *  emitted only on the terminal 'done' progress event; optional on legacy
   *  sessions that predate this field */
  durationMs?: number
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  /** generated image or video (assistant; Motion-JPEG .avi for vid_gen runs) */
  image?: ChatImage
  /** reference image paths (user) */
  refs?: string[]
  /** driving audio path (S2V) — display-only */
  audioPath?: string
  /** reference audio paths (--ref-audio) — display-only */
  audioReferencePaths?: string[]
  /** control-frames directory path (VACE) — display-only */
  controlVideoPath?: string
  /** end image path (FLF2V) — display-only */
  endImagePath?: string
  /** reference video frame directories (--ref-video) — display-only */
  videoReferencePaths?: string[]
  /** source video path (seedvr_upscale) — display-only */
  videoInputPath?: string
  /** yue2 artifact: collected ABC score path (assistant; collect_artifacts +
   *  the CLI wrote score.abc — plans/yue2-support.md D9; absent when the run
   *  produced no score, e.g. cot=off) */
  abcPath?: string
  /** yue2 artifact: collected semantic-token export path (assistant; requires
   *  export_semantic=true on the run — A1 independent; absent tolerated) */
  semanticPath?: string
  status?: 'ok' | 'stopped' | 'error'
  /** legacy only — raw error text is no longer persisted or rendered; errors live in the log + toasts */
  error?: string
  createdAt: number
  /**
   * Full per-generation record — the exact parameters this turn was generated
   * with. Built by gen:start (ipc.ts) from the resolved request + session
   * inputs. Optional — legacy messages lack it. Read by "Copy and apply" and
   * available for future history/export/diff features.
   */
  generation?: GenerationRecord
}

/** A complete snapshot of every parameter a turn was generated with. */
export interface GenerationRecord {
  /** timestamp the generation was created (ms since epoch) */
  createdAt: number
  /** diffusion model file name + identity */
  model: string
  diffusionType: string
  modelProvider?: string
  diffusionName?: string
  /** companion model file names (vae / encoder / vision / tokenizer / audio…) */
  vae?: string
  vaeProvider?: string
  encoder?: string
  encoderProvider?: string
  /** encoder bundle (SD3.5-style `defaults[]`): each file with its CLI flag
   *  name. Present for bundle-based diffusion types (e.g. Qwen Image's
   *  clip_g + t5xxl); absent for the single-file legacy path. Without this a
   *  bundle model's full companion set is not preserved in the record. */
  encoders?: EncoderRef[]
  vision?: string
  tokenizer?: string
  audioEncoder?: string
  audioVae?: string
  audioVaeProvider?: string
  latentUpscaler?: string
  latentUpscalerProvider?: string
  /** resolved generation mode (vid_gen / seedvr_upscale) — absent ⇒ img_gen */
  genMode?: string
  /** resolution */
  resolution: { width: number; height: number }
  /** reference + input image channels (kept separate here; refs array on the
   *  message merges them — see note) */
  referencePaths: string[]
  inputImagePaths: string[]
  /** video-era channels */
  audioPath?: string
  audioReferencePaths?: string[]
  controlVideoPath?: string
  endImagePath?: string
  videoReferencePaths?: string[]
  videoInputPath?: string
  /** sampling scalar overrides (the flat values merged into descriptor defaults) */
  steps?: number | null
  cfg?: number | null
  sampler?: string | null
  scheduler?: string
  flowShift?: number | '' | null
  strength?: number | null
  highSteps?: number | null
  highCfg?: number | null
  highSampler?: string | null
  frames?: number | null
  frameRate?: number | null
  upscale?: boolean
  upscalerSteps?: number | null
  upscaleFactor?: number | null
  windowSize?: number | null
  modelArgs?: string
  /** resolved fixed seed (undefined ⇒ random this run) */
  seed?: number | null
  /** universal sd-cli args (session-only) */
  args?: string
  /** negative prompt (empty ⇒ inherit global default) */
  negativePrompt?: string
  /** global performance flags applied to this generation */
  performance?: Partial<PerformanceSettings>
  /** ADetailer / IP-Adapter / Control-Net enabled settings */
  adetailer?: { adPrompt?: string; adNegativePrompt?: string }
  ipAdapter?: { model: string; clipVision: string; image: string; strength?: number }
  controlNet?: { model: string; image: string; strength?: number }
  /** previous-image chaining */
  usePrevious?: boolean
  previousImageMode?: 'input' | 'reference'
  previousImagePath?: string
  /** mask / paint state */
  maskPath?: string
  initImagePath?: string
  paintImagePath?: string
  paintTarget?: 'init' | 'reference'
  /** the session's saved inputs at generation time (full SessionInputs).
   *  Retained for history + the sampling/negative restore (which reads the
   *  snake_case shape setInputs wants); resolution is restored from the
   *  record's own `resolution` field instead — see §The resolution restore
   *  (staleness + type) below. */
  sessionInputs?: SessionInputs
  /** music-only fields (audio:generate turns) — regenerate payload. Absent
   *  for image turns and legacy sessions (plans/session-input-persistence.md
   *  Amendment §B); every field is optional so legacy records load unchanged.
   *  Populated from the RESOLVED request (stale paths already omitted), so a
   *  future regenerate can rebuild the exact AudioGenerationRequest from the
   *  user message alone. */
  lyrics?: string
  musicPrompt?: string
  /** resolved duration (-1/absent ⇒ auto) */
  durationSeconds?: number | null
  /** the RESOLVED effective sampling snapshot (post normalize + style-merge —
   *  authoritative; copyAndApply branches on its presence) */
  musicSampling?: AceStepSamplingValues | AceMusicSamplingValues | Yue2SamplingValues
  /** resolved existing source-audio path */
  audioInputPath?: string
  /** resolved timbre-reference path */
  audioReferencePath?: string
  /** resolved LoRA pick */
  musicLora?: { path?: string; scale?: number | null }
  /** yue2 */
  abcText?: string
  abcFilePath?: string
  semanticPrefixText?: string
  semanticPrefixFilePath?: string
  narNoiseFilePath?: string
  artifactsDir?: string
  /** yue2 — RESOLVED AR LoRA adapter path (stale paths already dropped) */
  arLora?: string | null
  /** yue2 — RESOLVED NAR LoRA adapter path (same) */
  narLora?: string | null
}

/** Composer inputs a session remembers. Optional — legacy session files lack it. */
/** The sampling values a session may override (flat scalars merged into the
 *  descriptor defaults — see `SamplingOverrideValues`; the width/height rows
 *  are not overridable per session — the resolution selected in the chat
 *  panel always wins). */
/**
 * Per-session sampling override — the flat scalar values a session may
 * override (see `SamplingOverrideValues`). Main merges them into the
 * descriptor defaults at gen:start; the whitelist in sessions.setInputs is
 * strict (an invalid value deletes the key).
 */
export type SessionSamplingOverride = SamplingOverrideValues

/**
 * Per-session LoRA loading mode — the value passed to sd-cli's
 * `--lora-apply-mode`. `'off'` (the default for sessions without a saved
 * config) emits NEITHER `--lora-model-dir` NOR `--lora-apply-mode`.
 */
export type LoraApplyMode = 'off' | 'auto' | 'immediately' | 'at_runtime'

/** Per-session LoRA settings (session.inputs.lora). */
export interface SessionLora {
  mode: LoraApplyMode
  /** absolute custom directory for --lora-model-dir; absent → default data/models/lora */
  dir?: string
}

/** Default IP Adapter strength. */
export const DEFAULT_IP_ADAPTER_STRENGTH = 0.8

/** Per-session IP Adapter settings (session.inputs.ipAdapter). */
export interface SessionIpAdapter {
  /** master switch — false/absent emits NO ip-adapter flags at spawn */
  apply: boolean
  /** basename of the selected IP-Adapter weight file */
  model: string
  /** provider key of the selected adapter (disambiguates same-basename files) */
  provider?: string
  /** basename of the selected CLIP-Vision encoder */
  clipVision?: string
  clipVisionProvider?: string
  /** absolute path of the reference image (--ip-adapter-image) */
  image?: string
  /** --ip-adapter-strength; finite ≥ 0 emitted, absent → sd-cli default 1.0 */
  strength?: number | null
}

/** Per-session Control Net settings (session.inputs.controlNet). */
export interface SessionControlNet {
  /** master switch — false/absent emits NO control-net flags at spawn */
  apply: boolean
  /** basename of the selected control net file */
  model: string
  /** provider key of the selected control net (disambiguates same-basename files) */
  provider?: string
  /** absolute path of the control image (--control-image) */
  image?: string
  /** --control-strength; finite ≥ 0 emitted, absent → sd-cli default 0.9 */
  strength?: number | null
}

/** ADetailer (YOLOv8 object detector repair pass) per-session settings. */
export interface AdetailerSettings {
  enabled: boolean
  model: string  // basename of the selected adetailer model file
  /**
   * provider key of the selected adetailer model. Adetailer detectors can ship
   * under multiple providers with the same basename (e.g. face_yolov8s under
   * several orgs); the provider disambiguates the on-disk slot in the
   * family/provider-scoped pathFor chain and makes the saved selection
   * self-describing, so a reload re-resolves the correct file instead of
   * silently picking whichever provider folder sorts first. Absent (legacy
   * sessions) → main resolves by basename only, as before.
   */
  provider?: string
  /** Optional custom prompt for the ADetailer pass; empty = inherit the main prompt */
  adPrompt: string
  /** Optional custom negative prompt for the ADetailer pass; empty = inherit the main negative prompt */
  adNegativePrompt: string
  inputSize: number | null
  confidence: number | null
  nms: number | null
  maxDetections: number | null
  maskKLargest: number | null
  maskFilterMethod: 'area' | 'confidence' | null  // null = omit
  maskMinRatio: number | null
  maskMaxRatio: number | null
  dilateErode: number | null
  offsetX: number | null
  offsetY: number | null
  maskMode: 'none' | 'merge' | 'merge_invert' | null  // null = omit
  mergeMasks: 'none' | 'true' | 'false' | null  // null = omit
  invertMask: 'none' | 'true' | 'false' | null  // null = omit
  maskBlur: number | null
  inpaintPadding: number | null
  inpaintOnlyMasked: 'none' | 'true' | 'false' | null  // null = omit
  inpaintWidth: number | null
  inpaintHeight: number | null
  denoisingStrength: number | null
  sortBy: 'none' | 'left_to_right' | 'center_to_edge' | 'area' | null  // null = omit
  /** Detail steps (--extra-ad-args `steps`); 0 = inherit main generation (sd-cli range: 1-100) */
  detailSteps: number | null
  /** Detail CFG scale (--extra-ad-args `cfg_scale`); -1 = inherit main generation */
  detailCfg: number | null
  /** Detail sampler name (--extra-ad-args `sample_method`); inherited when null */
  detailSampler: string | null
  /** Detail scheduler name (--extra-ad-args `scheduler`); inherited when null */
  detailScheduler: string | null
  /** CLIP skip (--extra-ad-args `clip_skip`); inherited when null */
  clipSkip: number | null
}

/** Default ADetailer settings. */
export const DEFAULT_ADETAILER_SETTINGS: AdetailerSettings = {
  enabled: false,
  model: '',
  adPrompt: '',
  adNegativePrompt: '',
  inputSize: 640,
  confidence: 0.3,
  nms: 0.45,
  maxDetections: 100,
  maskKLargest: 0,
  maskFilterMethod: null,
  maskMinRatio: 0,
  maskMaxRatio: 1,
  dilateErode: 4,
  offsetX: 0,
  offsetY: 0,
  maskMode: null,
  mergeMasks: null,
  invertMask: null,
  maskBlur: 4,
  inpaintPadding: 32,
  inpaintOnlyMasked: null,
  inpaintWidth: 512,
  inpaintHeight: 512,
  denoisingStrength: 0.4,
  sortBy: null,
  detailSteps: 0,
  detailCfg: -1,
  detailSampler: null,
  detailScheduler: null,
  clipSkip: null
}

export interface SessionInputs {
  /**
   * The selected model FILE name (CatalogEntry.name, e.g.
   * `boogu_image_base_nvfp4.safetensors`) — the primary restore key.
   */
  model?: string
  /**
   * model family of the saved model — the NEW key (same value the legacy
   * field carried). New sessions persist this INSTEAD of `diffusionType`;
   * readers accept BOTH (`family ?? diffusionType`) so legacy session files
   * keep restoring. Always paired with the stored model NAME, which is the
   * primary restore key.
   */
  family?: string
  /** legacy key — superseded by `family`; still read for old session files */
  diffusionType?: string
  /**
   * provider key of the saved diffusion variant — pins the variant across
   * session reloads (with duplicate basenames within a family — e.g. two
   * providers shipping the same quant file name — the name+diffusionType
   * re-resolution could otherwise silently switch variants). Absent for
   * legacy sessions (saved before the field existed) — restore falls back to
   * the first name match.
   */
  modelProvider?: string
  /**
   * The hub.json diffusion entry's `name` for the saved model (e.g.
   * `comfy_org_boogu_image`) — lets the entry's hub configuration (its
   * `requires` block, path restriction, version filter…) be looked up
   * directly even when a family maps to several hub entries. Absent for
   * sessions saved before the field existed (and for picks made from a
   * catalog cache that predates the `hubName` stamp) — lookups then fall
   * back to the family match.
   */
  diffusionName?: string
  /** saved resolution entry */
  resolution?: ResolutionEntry
  /** per-session negative prompt; empty string clears */
  negativePrompt?: string
  /** per-session sampling override; null clears */
  sampling?: SessionSamplingOverride | null
  /** per-session LoRA config; absent = off (no lora flags at spawn); null clears */
  lora?: SessionLora | null
  /**
   * Music-generation fields (audio.cpp `ace_step1_5` text2music route):
   * vocal lyrics (optional) + target duration in seconds (`-1` = planner
   * auto). Persisted per session so a music session restores its composer
   * state; consumed only by the `audio:generate` handler, never by the
   * image pipeline.
   */
  musicLyrics?: string
  /**
   * The style/positive prompt — the ACE-Step / ACE Music `--text` prompt and
   * the yue2 style prompt (both are `req.prompt` in `AudioGenerationRequest`;
   * one key serves all three families). Non-empty trimmed string stores,
   * '' / whitespace CLEARS (musicLyrics' clear semantics). Persisted only
   * from the composer prompt box while in music mode (the box is SHARED with
   * image mode). plans/session-input-persistence.md Amendment §A.
   */
  musicPrompt?: string
  /** target duration in seconds (-1 = planner/model auto); null/absent ⇒ auto */
  musicDuration?: number | null
  /** RNG seed for the music route; null/absent ⇒ fresh random per run */
  musicSeed?: number | null
  /** materialized ACE-Step sampling snapshot (MusicSamplingDialog Save —
   *  sampling.json defaults ⊕ user edits, route-ineligible keys stripped);
   *  null clears. Duration/seed are NOT part of it (musicDuration/musicSeed
   *  above — D1 single storage). Sibling of musicAceMusicSampling — a session's
   *  family is fixed at model selection, so in practice only one is ever
   *  populated; the OTHER slot is cleared when the family changes (Risk #6). */
  musicSampling?: AceStepSamplingValues | null
  /** materialized ACE Music sampling snapshot (MusicSamplingDialog Save —
   *  ace_music descriptor defaults ⊕ user edits); null clears. Sibling slot of
   *  musicSampling (plans/ace-music-sampling-support.md D2) — an ACE-Step
   *  snapshot and an ACE Music snapshot never overwrite each other; the OTHER
   *  slot is cleared when the session's family changes (Risk #6). */
  musicAceMusicSampling?: AceMusicSamplingValues | null
  /** materialized Yue2 sampling snapshot (MusicSamplingDialog Save — yue2
   *  descriptor defaults ⊕ user edits); null clears. THIRD slot
   *  (plans/yue2-support.md Phase 5) — writing it clears BOTH ACE slots so a
   *  family switch can never restore a stale snapshot. */
  musicYue2Sampling?: Yue2SamplingValues | null
  /** yue2 inline ABC conditioning text (D8 — mutual-exclusion with abcFilePath
   *  is enforced at send; empty clears) */
  abcText?: string
  /** yue2 picked score.abc path (D8; stale paths toast + omit at resolve time) */
  abcFilePath?: string
  /** yue2 inline semantic-token prefix (JSON array of ints in [0, 32768)) */
  semanticPrefixText?: string
  /** yue2 picked semantic-prefix file path (stale/invalid ⇒ toast + omit) */
  semanticPrefixFilePath?: string
  /** yue2 raw float32 NAR noise file path (stale path ⇒ toast + omit) */
  narNoiseFilePath?: string
  /** yue2 custom artifacts directory override (A4 — empty/absent ⇒ the
   *  session output dir) */
  artifactsDir?: string
  /** source-audio WAV path (route-dependent `--audio`); non-empty existing
   *  path stores, empty clears (musicLyrics' clear semantics) */
  musicAudioInput?: string
  /** timbre-reference WAV path (`--request-option reference_audio`); same
   *  clear semantics as musicAudioInput */
  musicAudioReference?: string
  /** music-local SINGLE LoRA/LoKr adapter pick — a SafeTensors FILE or a PEFT
   *  directory path (D6/Risk #5; NOT the image inputs.lora dir shape). Stored
   *  verbatim WITHOUT a save-time existence check (staleness is handled at
   *  resolve time in the audio handler — omit the flag + warn, never hard-fail);
   *  null clears. */
  musicLora?: { path?: string } | null
  /** adapter strength multiplier (`ace_step.lora_scale`); emitted ONLY when a
   *  musicLora path emitted; finite number or null */
  musicLoraScale?: number | null
  /** per-session ADetailer settings; absent = disabled, null clears */
  adetailer?: AdetailerSettings | null
  /** per-session IP Adapter settings; absent = disabled, null clears */
  ipAdapter?: SessionIpAdapter | null
  /** per-session Control Net settings; absent = disabled, null clears */
  controlNet?: SessionControlNet | null
}

export interface Session {
  id: string
  name: string
  createdAt: number
  updatedAt: number
  messages: ChatMessage[]
  /** remembered composer inputs (selected model + resolution) */
  inputs?: SessionInputs
  /** containing session folder; null/absent = top level (plans/session-folders.md).
   *  Absent on legacy files — treated as root/unsorted (zero migration). */
  folderId?: string | null
  /** manual position among folder siblings; absent = updatedAt fallback sort */
  order?: number | null
}

/** A user-created folder organizing sessions (plans/session-folders.md). Lives in
 *  the single index file `data/sessions-folders.json`; nothing is created on disk
 *  per folder (names are display-only, slashes allowed). */
export interface SessionFolder {
  id: string
  name: string
  /** null = top level; supports arbitrary nesting */
  parentId: string | null
  /** manual sibling order; null = createdAt fallback (folders first, order asc) */
  order: number | null
  createdAt: number
}

/** ONE payload for all reparent/reorder operations (sessions AND folders). */
export interface MovePayload {
  kind: 'session' | 'folder'
  id: string
  /** target folder; null = move to top level */
  targetFolderId: string | null
  /** desired position among the target's siblings; absent = append at max+1 */
  index?: number
}

// ---------- settings (data/settings.json) ----------
export interface Settings {
  /** selected runtime version, e.g. "987" */
  runtimeVersion?: string
  /** selected audio.cpp runtime version (e.g. "0.9.8"); null/absent = newest */
  audioRuntimeVersion?: string
  /** diffusionType -> vae file name (default VAE) */
  defaultVae?: Record<string, string>
  /** diffusionType -> encoder file name (default text encoder) */
  defaultEncoder?: Record<string, string>
  /** diffusionType -> vision (mmproj) file name (default vision model) */
  defaultVision?: Record<string, string>
  /** diffusionType -> tokenizer file name (default tokenizer) */
  defaultTokenizer?: Record<string, string>
  /** diffusionType -> audio encoder file name (default audio encoder) */
  defaultAudioEncoder?: Record<string, string>
  /** diffusionType -> audio VAE file name (default audio VAE) */
  defaultAudioVae?: Record<string, string>
  /** diffusionType -> latent upscaler file name (default latent upscaler) */
  defaultLatentUpscaler?: Record<string, string>
  /** diffusionType -> sampling overrides (flat scalars merged into descriptor defaults) */
  sampling?: Record<string, SamplingOverrideValues>
  /** global performance / inference flags (applied to every generation) */
  performance?: PerformanceSettings
  /** renderer theme key (see ThemeKey); applied via documentElement data-theme */
  theme?: ThemeKey
  /** LLM prompt-enhancer settings (model selection + inference overrides) */
  llm?: LlmSettings
  /** ADetailer default model basename — app-wide (not per-session); the Settings → Adetailer "Set Default" button writes this */
  adetailerDefault?: string
  /** Accessibility: font size scale (small | medium | large | extra-large).
   *  Applied via data-font-size attribute on <html>. */
  fontSize?: 'small' | 'medium' | 'large' | 'extra-large'
  /** Accessibility: icon size scale (small | medium | large | extra-large).
   *  Applied via data-icon-size attribute on <html>. */
  iconSize?: 'small' | 'medium' | 'large' | 'extra-large'
  /** Enable/Disable debug messages. Useful for diagnosing issues. When
   *  enabled, the full generated command line and parameters are logged for
   *  sd-cli generation, upscaling, ffmpeg conversion and llama-cli runs. */
  debug?: boolean
}

// ---------- LLM prompt enhancer ----------

/** The user's LLM model selection (settings.llm.model). */
export interface LlmModelSelection {
  /** LLM type key (e.g. 'gemma_3_1b_it') */
  llmType: string
  /** provider key (e.g. 'unsloth') */
  provider: string
  /** the selected catalog ITEM name (CatalogEntry.name — the file basename) */
  model: string
}

/**
 * LLM prompt-enhancer settings (data/settings.json `llm`). Every field is
 * optional: absent keys inherit the hub default (`repo.llm.default` /
 * `repo.llm.system_prompts` — the family/target-resolved entry).
 *
 * System-prompt resolution chain (specificity rule): per-family
 * `systemPrompts` entry → legacy global `systemPrompt` → hub family entry →
 * `default` entry in `systemPrompts` → hub `default` entry. `systemPrompt:
 * null` and a dropped key both mean "inherit the hub default"; the UI nulls
 * `systemPrompt` on every Save and migrates the value into a `default`
 * family entry in `systemPrompts`.
 */
export interface LlmSettings {
  /** absent → hub.repo.llm.default resolved through the catalog */
  model?: LlmModelSelection
  /** LEGACY global override — beats every hub entry while set; the UI no
   *  longer writes it (nulls it on Save, migrating into `systemPrompts`
   *  `default` entry). null/'' → hub default. */
  systemPrompt?: string | null
  /** per-family system-prompt overrides; an entry beats the hub entry and the
   *  legacy global systemPrompt for its family (specificity rule — a
   *  'default' entry beats only the hub 'default' fallback, never a
   *  family-specific hub entry) */
  systemPrompts?: LlmSystemPromptEntry[]
  /** flash attention: 'on' | 'off' */
  flashAttention?: 'on' | 'off'
  /** K-cache type ('f16' | 'q8_0' | 'q5_1' | 'q4_0' …) */
  kCache?: string
  /** V-cache type */
  vCache?: string
  /** context size (-c) */
  contextSize?: number
  /** eval batch size (-b) */
  evalBatchSize?: number
  /** chunk batch size (-ub) */
  chunkBatchSize?: number
  /** sampling temperature (--temp) */
  temp?: number
  /** min-p sampling (--min-p) */
  minP?: number
  /** top-p sampling (--top-p) */
  topP?: number
  /** top-k sampling (--top-k) */
  topK?: number
  /** repeat penalty (--repeat-penalty) */
  repeatPenalty?: number
}

export type FlashAttentionMode = 'none' | 'on' | 'off' | 'auto' | 'custom'
export type BackendMode =
  | 'off'
  | 'cpu'
  | 'cuda0'
  | 'rocm'
  | 'hipblas'
  | 'sycl0'
  | 'opencl0'
  | 'auto'
  | 'custom'
export type AutoFitMode = 'none' | 'on' | 'off'
export type ConvDirectMode = 'on' | 'off' | 'auto'
export type VaeTileSize = 'off' | '256x256' | '512x512'
export type OffloadMode = 'off' | 'on'
export type ParamBackendMode = 'off' | 'cpu' | 'gpu' | 'disk' | 'custom'

export interface PerformanceSettings {
  /**
   * Master switch. When false, no performance flags are applied to a
   * generation (the settings block is treated as inert). When true, the
   * individual flags below are honored.
   */
  enabled: boolean
  /** 'none' omits --flash-attn entirely; 'custom' uses flashAttentionCustom */
  flashAttention: FlashAttentionMode
  /** free-form value used when flashAttention === 'custom' */
  flashAttentionCustom: string
  /** runtime backend; 'off' omits --backend entirely, 'custom' uses backendCustom */
  backend: BackendMode
  /** free-form value used when backend === 'custom' */
  backendCustom: string
  /** emit the valueless --sage-attn flag when true (CUDA builds only) */
  sageAttention: boolean
  /** 'none' omits --auto-fit; otherwise the explicit on/off value */
  autoFit: AutoFitMode
  /** raw --max-vram string (e.g. '6', '-1', 'cuda0=6,vulkan0=2'); empty = omit the flag */
  maxVram: string
  convDirect: ConvDirectMode
  vaeTiling: {
    /** tile size; `off` disables VAE tiling entirely */
    tileSize: VaeTileSize
    /** overlap fraction between tiles */
    overlap: number
  }
  offloadToCpu: OffloadMode
  /** when 'custom', the raw backend string to pass to --params-backend */
  paramBackend: ParamBackendMode
  /** free-form value used when paramBackend === 'custom' */
  paramBackendCustom: string
  /** emit the valueless --temporal-tiling flag when true (temporal VAE decode tiling) */
  temporalTiling: boolean
  /** raw --extra-tiling-args string (e.g. 'temporal_tile_frames=4,temporal_decode_frames=2'); empty = omit the flag */
  extraTilingArgs: string
}

// ---------- companions (requires) ----------

/** The companion kinds a diffusion entry's `requires` block may declare. */
export type CompanionKind =
  | 'vae'
  | 'encoder'
  | 'audio_encoder'
  | 'vision'
  | 'tokenizer'
  | 'audio_vae'
  | 'latent_upscaler'
  | 'embedding'

/**
 * One resolved companion reference: the family the companion file resolves
 * from (`from`) + the CLI flag it is emitted under at spawn (`useAs`).
 */
export interface CompanionRef {
  from: string
  useAs: string
}

/**
 * The natural CLI flag per companion kind when a `requires` item omits
 * `use_as`. NOTE: the latent_upscaler value is IGNORED at spawn — the type
 * derives `--hires-upscalers-dir` + `--hires-upscaler` from the file path;
 * it exists only to keep the shape uniform.
 */
export const COMPANION_USE_AS_DEFAULTS: Record<CompanionKind, string> = {
  vae: 'vae',
  encoder: 'llm',
  audio_encoder: 'audio-encoder',
  vision: 'llm_vision',
  tokenizer: 'tokenizer',
  audio_vae: 'audio-vae',
  latent_upscaler: 'hires-upscaler',
  // INERT at spawn — the audio.cpp handler emits no companion flags (the
  // ACE-Step GGUF is self-contained); the entry only keeps the shape uniform,
  // exactly like the latent_upscaler note above.
  embedding: 'embedding'
}

// ---------- generation ----------
/** A resolved encoder file and the CLI flag name it is passed under at spawn. */
export interface EncoderRef {
  name: string
  useAs: string
  /** encoder provider key (hub.json) — disambiguates a basename collision
   *  across provider subdirectories */
  provider?: string
}

export interface GenerationRequest {
  sessionId: string
  prompt: string
  /** diffusion model file name (from catalog / models dir) */
  model: string
  /** diffusion_type of the selected model (from hub.json) */
  diffusionType: string
  /** provider key of the selected diffusion variant (hub.json) — disambiguates
   *  a basename collision across provider subdirectories within one family */
  modelProvider?: string
  /** the hub.json diffusion entry's `name` of the selected model (e.g.
   *  `comfy_org_boogu_image`) — pins the EXACT entry whose hub configuration
   *  (requires block…) main resolves when a family maps to several entries;
   *  absent → the first family match (the pre-field behavior) */
  diffusionName?: string
  /** vae file name (from models dir) */
  vae?: string
  /** vae provider key (hub.json) — disambiguates a basename collision across
   *  provider subdirectories (e.g. black_forest_labs vs huaweilin for sd3_5) */
  vaeProvider?: string
  /** encoder file name (from models dir) — single-file legacy path */
  encoder?: string
  /** encoder provider key (hub.json) — disambiguates a basename collision
   *  across provider subdirectories for the single-file (legacy) path */
  encoderProvider?: string
  /** encoder bundle (SD3.5-style multi-encoder): resolved files + their CLI flag names */
  encoders?: EncoderRef[]
  /** vision (mmproj) file name (from models dir) */
  vision?: string
  /** tokenizer file name (from models dir) */
  tokenizer?: string
  /** audio encoder file name (from models dir; Wan2.2 S2V) */
  audioEncoder?: string
  /** audio VAE file name (from models dir; LTX 2.5 audio track) */
  audioVae?: string
  /** audio VAE provider key (hub.json) — disambiguates a basename collision
   *  across provider subdirectories */
  audioVaeProvider?: string
  /** latent upscaler file name (from models dir; LTX 2.5 hires fix) */
  latentUpscaler?: string
  /** latent upscaler provider key (hub.json) — disambiguates a basename collision
   *  across provider subdirectories */
  latentUpscalerProvider?: string
  resolution: { width: number; height: number }
  /** absolute paths of user reference images (--ref-image channel) */
  referencePaths: string[]
  /** absolute paths of user input images (--init-img channel); distinct
   *  from referencePaths (--ref-image channel) */
  inputImagePaths: string[]
  /** driving audio path (--audio; Wan2.2 S2V) */
  audioPath?: string
  /** reference audio paths (--ref-audio; repeatable, MiniMax-H3 Ref2VA) */
  audioReferencePaths?: string[]
  /** control-frames directory path (--control-video; VACE) */
  controlVideoPath?: string
  /** end image path (--end-img; FLF2V) */
  endImagePath?: string
  /** reference video frame directories (--ref-video; repeatable, MiniMax-H3 Ref2VA) */
  videoReferencePaths?: string[]
  /** generation mode: 'vid_gen' ⇒ `-M vid_gen` + the video flags, or 'seedvr_upscale' ⇒ `-M dgl` + `--script`/`--dgl-arg`; absent ⇒ img_gen */
  genMode?: 'vid_gen' | 'seedvr_upscale'
  /** SeedVR2 upscale factor (--dgl-arg factor=); null/absent ⇒ omit the arg */
  upscaleFactor?: number | null
  /** SeedVR2 DGL window size (--dgl-arg window_size=); null/absent ⇒ template default (5 image / 1 video) */
  windowSize?: number | null
  /** source video file path (seedvr_upscale; display + main-process validation) */
  videoInputPath?: string
  /** video frame count (--video-frames); null/absent ⇒ no flag (sd-cli default 1) */
  frames?: number | null
  /** video frame rate (--fps); null/absent ⇒ no flag (sd-cli default 24) */
  frameRate?: number | null
  /** high-noise expert steps (--high-noise-steps); emitted only when the high-noise model resolved */
  highSteps?: number | null
  /** high-noise expert CFG (--high-noise-cfg-scale); emitted only when the high-noise model resolved */
  highCfg?: number | null
  /** high-noise expert sampler (--high-noise-sampling-method); emitted only when the high-noise model resolved */
  highSampler?: string | null
  /** LTX spatial-latent upscale master switch (--hires); resolved by main from
   *  the merged sampling descriptor — the renderer sends nothing */
  upscale?: boolean
  /** highres-fix second-pass steps (--hires-steps); null/absent ⇒ omit the
   *  flag (sd-cli default 0 = reuse --steps) */
  upscalerSteps?: number | null
  usePrevious: boolean
  /** how the previous image is chained this request: 'input' or 'reference'.
   *  Chosen by the user in the composer dropdown; main re-validates. */
  previousImageMode?: 'input' | 'reference'
  /** absolute path of the session's last generated image */
  previousImagePath?: string
  /** absolute path of the saved mask PNG (data/tmp/masks); set only when
   *  the user saved a mask in the inpaint/outpaint dialog */
  maskPath?: string
  /** absolute path of the init image the mask was drawn on (inpaint:
   *  the background image; outpaint: the padded composition). Wins over
   *  the img2img previous-image reinterpretation. */
  initImagePath?: string
  /** absolute path of the merged paint image (data/tmp/masks); set only
   *  when the user saved a paint. Mutually exclusive with maskPath by
   *  construction — the composer's switch-guard keeps one tool state at a
   *  time, and main guards the combination anyway. */
  paintImagePath?: string
  /** how the paint image is routed: 'init' → the --init-img slot (wins over
   *  the previous-image chaining and user-picked inputs, same precedence
   *  slot as the mask background), 'reference' → the first --ref-image slot
   *  (the original first ref is replaced). Decided at paint-save time from
   *  the background's source; anything else is treated as absent by main. */
  paintTarget?: 'init' | 'reference'
  /** sample steps; null ⇒ no `--steps` flag (sd-cli default 20 applies) */
  steps: number | null
  /** guidance scale; null ⇒ no `--cfg-scale` flag (sd-cli default 7.0 applies) */
  cfg: number | null
  /** sampling method; null/'' ⇒ no `--sampling-method` flag (sd-cli default:
   *  euler for Flux/SD3/Wan, euler_a otherwise) */
  sampler: string | null
  /** sigma scheduler; omitted or 'model-specific' ⇒ no --scheduler flag */
  scheduler?: string
  /** flow-model shift; RAW merged value (finite number incl 0, '', null, or
   *  undefined). Main resolves the global fallback + normalization: a finite
   *  number ⇒ --flow-shift; anything else ⇒ no flag. */
  flowShift?: number | '' | null
  /** RNG seed; RAW merged value (finite integer in [0, SEED_MAX], null, or
   *  undefined). Main resolves the session fallback + normalization: a valid
   *  integer ⇒ fixed --seed; anything else ⇒ buildArgs generates a fresh
   *  random seed per run. */
  seed?: number | '' | null
  /** negative prompt for this generation; empty/omitted ⇒ no --negative-prompt flag */
  negativePrompt?: string
  /** raw `--model-args` string (key=value list); empty/omitted ⇒ no flag */
  modelArgs?: string
  /** universal sd-cli arguments (session-only, never a sampling.json field):
   *  the RAW merged value (a concrete string or undefined). Main resolves the
   *  session fallback + normalization; buildArgs parses the string into
   *  whitespace-separated tokens and appends them after all app-emitted flags
   *  (so a duplicate flag the user typed wins over the app's own emission).
   *  Empty/omitted ⇒ nothing appended. */
  args?: string
  /** denoise strength for img2img runs (sampling.json `strength`); null ⇒
   *  no `--strength` flag (sd-cli default 0.75 applies) */
  strength: number | null
  /** global performance flags applied to this generation */
  performance?: Partial<PerformanceSettings>
  /** ADetailer prompt overrides (carried on the generation request so buildArgs() can emit --ad-prompt / --ad-negative-prompt). */
  adetailer?: {
    adPrompt?: string
    adNegativePrompt?: string
  }
  /** IP Adapter settings (carried on the generation request so buildArgs() can emit --ip-adapter flags). */
  ipAdapter?: {
    model: string
    clipVision: string
    image: string
    strength?: number
  }
  /** Control Net settings (carried on the generation request so buildArgs() can emit --control-net flags). */
  controlNet?: {
    model: string
    image: string
    strength?: number
  }
}

/**
 * Renderer → main payload for `audio:generate` (the audio.cpp text-to-music
 * route). Deliberately a DEDICATED shape — music fields are NOT bolted onto
 * `GenerationRequest` (the image pipeline's descriptor/channel machinery does
 * not apply; plans/audio-cpp-text-to-music.md §D2).
 */
export interface AudioGenerationRequest {
  sessionId: string
  /** the music prompt (--text) */
  prompt: string
  /** vocal lyrics (--lyrics); empty/absent ⇒ no flag (instrumental) */
  lyrics?: string
  /** target duration in seconds (--duration-seconds); `-1` = planner/model auto; null/absent ⇒ omit the flag */
  durationSeconds?: number | null
  /** RNG seed (--seed); null/absent ⇒ a fresh random value is emitted per run (reproducibility + UI-toggle parity) */
  seed?: number | null
  /** diffusion model FILE name (CatalogEntry.name — the GGUF basename) */
  model: string
  /** diffusion family of the selected model (e.g. 'ace_step1_5') */
  diffusionType: string
  /** provider key of the selected variant (hub.json) — disambiguates a basename collision */
  modelProvider?: string
  /** the hub.json diffusion entry's `name` (e.g. 'audio_cpp_ace_step1_5_turbo') — pins the EXACT entry */
  diffusionName?: string
  /** resolved effective sampling payload — ACE-Step (plans/ace-step-sampling-support.md D1),
   *  ACE Music (plans/ace-music-sampling-support.md D2), or Yue2 (plans/yue2-support.md D2).
   *  The audio handler picks the normalizer/merge by `diffusionType` (ace_music ⇒
   *  effectiveAceMusicSampling + buildAceMusicArgs; yue2 ⇒ effectiveYue2Sampling +
   *  buildYue2Args) and hands it to buildAudioArgs; duration/seed are NOT part of
   *  it (top-level fields above, D1). */
  sampling?: AceStepSamplingValues | AceMusicSamplingValues | Yue2SamplingValues
  /** yue2 inline ABC conditioning text → `--request-option abc=<text>` (D8 —
   *  ONLY meaningful with cot=melody|full; the handler omits it otherwise, and
   *  it is mutually exclusive with abcFilePath — one-at-a-time) */
  abcText?: string
  /** yue2 picked score.abc path → `--request-option abc_file=<path>` (D8 —
   *  existence-checked at spawn; a stale path toasts + omits the flag) */
  abcFilePath?: string
  /** yue2 inline semantic-token prefix (JSON array of ints in [0, 32768)) →
   *  `--request-option semantic_prefix=<json>` (A3 — parse-validated at spawn;
   *  mutually exclusive with semanticPrefixFilePath; B1 — with cot=melody|full
   *  a prefix REQUIRES abc/abc_file, toast + omit when violated) */
  semanticPrefixText?: string
  /** yue2 picked semantic-prefix file path →
   *  `--request-option semantic_prefix_file=<path>` (A3 — stale/invalid ⇒
   *  toast + omit; ABSENT when the inline semanticPrefixText is set) */
  semanticPrefixFilePath?: string
  /** yue2 raw float32 NAR noise file →
   *  `--request-option nar_noise_file=<path>` (A3 — shaped [frames, 64];
   *  stale path ⇒ toast + omit) */
  narNoiseFilePath?: string
  /** yue2 custom artifacts directory override → `--out-dir <dir>` when
   *  collect_artifacts (A4 — empty/absent ⇒ the session output dir); the
   *  onDone artifact probe stays session-scoped */
  artifactsDir?: string
  /** source audio WAV for route-dependent `--audio` (complete-optional / lego-extract-cover-cover-nofsq-repaint-required; text2music never emits it) */
  audioInputPath?: string
  /** timbre conditioning WAV → `--request-option reference_audio=<wav>` (every route, independent of source audio) */
  audioReferencePath?: string
  /** music-local LoRA adapter path (session.inputs.musicLora.path resolved by the
   *  handler; OMITTED when the saved path no longer exists on disk — stale-path
   *  handling never hard-fails); absent ⇒ no ace_step.lora flag (D6) */
  musicLora?: string
  /** adapter strength multiplier — emitted ONLY when musicLora emitted */
  musicLoraScale?: number | null
  /** yue2 AR LoRA adapter path (A6 — resolved from the sampling payload's
   *  arLora by the handler; a stale path toasts + omits). Emitted as
   *  `--session-option yue2.ar_lora=<path>`; the scale rides the sampling
   *  payload (arLoraScale, path-gated emission). */
  arLora?: string | null
  /** yue2 NAR LoRA adapter path (A6 — same semantics as arLora) */
  narLora?: string | null
}

// ---------- ACE-Step music sampling (plans/ace-step-sampling-support.md Phase 1) ----------

/**
 * Flat-scalar ACE-Step sampling payload — the MUSIC vocabulary, deliberately a
 * SEPARATE type from the image `SamplingOverrideValues` (D1: the image machinery
 * is sd-cli-shaped; music keys are a different vocabulary). Same merge semantics:
 * absent keys inherit, present keys (incl null) override.
 *
 * NOT carried here (single-storage rules):
 * - duration / seed — top-level `AudioGenerationRequest` fields persisted via the
 *   existing `musicDuration` / `musicSeed` session inputs (D1).
 * - LoRA — `SessionInputs.musicLora.path` / `musicLoraScale` ONLY (D6 single
 *   storage; the audio handler merges them into the resolved payload at emission).
 *
 * Emission is UNIFORM emit-when-set (D1b): null/absent ⇒ the flag is omitted;
 * any set value (even one equal to the sampling.json default) emits as-is.
 * Route-dependent CLI defaults (`cfg` 7.0 extract, `shift` 3.0 extract) live in
 * the CLI, never in an app-side lookup (D1c).
 */
export interface AceStepSamplingValues {
  /** task-route name from the audio_task choices (text_to_music / complete / extract / cover / cover_no_fsq / repaint / lego) */
  task?: string | null
  /** audiocpp_cli `--backend` token (sampling.json `backend` descriptor): 'auto'
   *  = the APP-side detection (audioBackendFor on the runtime platform key),
   *  'best' = let audio.cpp auto-select, or an explicit cpu/cuda/vulkan/metal. */
  backend?: string | null
  /** CFG guidance (--guidance-scale); unset ⇒ the CLI's own route default applies */
  cfg?: number | null
  /** diffusion sampler (→ --request-option sampler_mode) */
  sampler?: string | null
  /** schedule shift (→ --request-option shift); the SOLE schedule control — the image `scheduler` key has no ACE-Step backing (D3b) */
  shift?: number | null
  /** negative prompt (→ --request-option negative_prompt) */
  negative?: string | null
  /** BPM metadata (→ --request-option bpm); planner-chosen when unset */
  bpm?: number | null
  /** key scale (→ --request-option keyscale); 'none' normalizes to null = omit */
  keyscale?: string | null
  /** time signature (→ --request-option timesignature) */
  timeSignature?: string | null
  /** vocal language (→ --language <code>); free text */
  language?: string | null
  /** track name (→ --track-name; lego/extract instructions) */
  trackName?: string | null
  /** track classes for complete (→ --request-option complete_track_classes; plain string = one class) */
  completeTrackClasses?: string | null
  /** repaint window start seconds (→ --repaint-start; required on repaint) */
  repaintStart?: number | null
  /** repaint window end seconds (→ --repaint-end; required on repaint) */
  repaintEnd?: number | null
  /** repaint blending policy (→ --repaint-mode); 'none' ⇒ omit */
  repaintMode?: string | null
  /** repaint strength 0..1 (→ --repaint-strength) */
  repaintStrength?: number | null
  /** cover strength (→ --request-option audio_cover_strength) */
  coverStrength?: number | null
  /** cover noise strength (→ --request-option cover_noise_strength) */
  coverNoiseStrength?: number | null
  /** planner LM sampling temperature (→ --request-option lm_temperature) */
  lmTemperature?: number | null
  /** planner LM CFG scale (→ --request-option lm_guidance_scale) */
  lmGuidanceScale?: number | null
  /** planner LM top-k (→ --request-option lm_top_k); 0 is the DISABLED sentinel — never treat a resolved 0 as "user-set"; numeric-zero guards must test != null explicitly */
  lmTopK?: number | null
  /** planner LM top-p (→ --request-option lm_top_p) */
  lmTopP?: number | null
  /** planner LM repetition penalty (→ --request-option lm_repetition_penalty) */
  lmRepetitionPenalty?: number | null
  /** denoising steps (→ --num-inference-steps); plain field name wins per user decision (the `audio_num_inference_steps` twin is gone, D3b) */
  steps?: number | null
  /** ACE semantic code text (→ --request-option audio_codes; skips planner token generation) */
  audioCodes?: string | null
  /** shared weight storage type (--session-option ace_step.weight_type) */
  weightType?: string | null
  /** DiT attention (--session-option ace_step.dit_attention) */
  ditAttention?: string | null
  /** perf preset (--session-option ace_step.perf_mode); cuda_perf presets the planner projection/decode keys true */
  perfMode?: string | null
  /** planner LM weight-precision override (→ ace_step.planner_weight_type) */
  plannerWeightType?: string | null
  /** text-encoder weight override (→ ace_step.text_encoder_weight_type); 'none' normalizes to null = inherit */
  textEncoderWeightType?: string | null
  /** VAE weight override (→ ace_step.vae_weight_type); 'none' normalizes to null = inherit */
  vaeWeightType?: string | null
  /** planner CFG prefix bucketing (→ ace_step.planner_prefix_bucketing); normalized boolean — null = unset */
  plannerPrefixBucketing?: boolean | null
  /** CUDA packed projections (→ ace_step.planner_fused_projections); 'none'/null ⇒ omit */
  plannerFusedProjections?: 'none' | 'true' | 'false' | null
  /** CUDA F16 KV decoding (→ ace_step.planner_f16_decode); 'none'/null ⇒ omit */
  plannerF16Decode?: 'none' | 'true' | 'false' | null
  /** independent CFG prefill (→ ace_step.planner_independent_cfg_prefill); 'none'/null ⇒ omit */
  plannerIndependentCfgPrefill?: 'none' | 'true' | 'false' | null
  /** VAE tile capacity in latent frames (→ ace_step.vae_tile_frames) */
  vaeTileFrames?: number | null
  /** VAE tile overlap per side (→ ace_step.vae_tile_overlap_frames); validated 2*overlap < tileFrames when both set */
  vaeTileOverlapFrames?: number | null
  /** VRAM mem saver (→ ace_step.mem_saver); normalized boolean — null = unset, false = faithful no-op emission (D1b) */
  memSaver?: boolean | null
}

/**
 * sampling.json descriptor key → canonical `AceStepSamplingValues` field name
 * (D1a — the ONE translation table; consumed by the dialog's descriptor reader,
 * the merge site, and the Save path so no second table can drift).
 *
 * EXCLUDED deliberately:
 * - `positive_prompt` — maps to the composer's prompt → `--text req.prompt`
 *   (already wired; NO dead `positivePrompt` field).
 * - `scheduler` — REMOVED from sampling.json; ACE-Step has no scheduler concept
 *   (D3b/Risk #2). Never add an entry.
 * - `audio_num_inference_steps` — duplicate twin, already absent (D3b).
 * - the `audio_input` / `audio_reference` channel descriptors — gated through
 *   the VIRTUAL keys `audioInput` / `audioReference` in ACE_STEP_ROUTE_ELIGIBILITY,
 *   which are NOT fields of AceStepSamplingValues (D3a).
 */
export const ACE_STEP_SAMPLING_KEY_MAP: Record<string, keyof AceStepSamplingValues> = {
  audio_task: 'task',
  backend: 'backend',
  steps: 'steps',
  cfg: 'cfg',
  sampler: 'sampler',
  audio_shift: 'shift',
  negative: 'negative',
  audio_bpm: 'bpm',
  audio_key_scale: 'keyscale',
  audio_time_signature: 'timeSignature',
  audio_language: 'language',
  track_name: 'trackName',
  complete_track_classes: 'completeTrackClasses',
  audio_repaint_start: 'repaintStart',
  audio_repaint_end: 'repaintEnd',
  audio_repaint_mode: 'repaintMode',
  audio_repaint_strength: 'repaintStrength',
  audio_cover_strength: 'coverStrength',
  audio_cover_noise_strength: 'coverNoiseStrength',
  audio_lm_temperature: 'lmTemperature',
  audio_lm_guidance_scale: 'lmGuidanceScale',
  audio_lm_top_k: 'lmTopK',
  audio_lm_top_p: 'lmTopP',
  audio_lm_repetition_penalty: 'lmRepetitionPenalty',
  audio_codes: 'audioCodes',
  // NOTE: `lora` / `lora_scale` have NO AceStepSamplingValues field — the
  // music adapter pick lives in SessionInputs.musicLora / musicLoraScale (D6
  // single storage; the audio handler merges them at emission).
  weight_type: 'weightType',
  audio_dit_attention: 'ditAttention',
  audio_perf_mode: 'perfMode',
  planner_weight_type: 'plannerWeightType',
  text_encoder_weight_type: 'textEncoderWeightType',
  vae_weight_type: 'vaeWeightType',
  planner_prefix_bucketing: 'plannerPrefixBucketing',
  planner_fused_projections: 'plannerFusedProjections',
  planner_f16_decode: 'plannerF16Decode',
  planner_independent_cfg_prefill: 'plannerIndependentCfgPrefill',
  audio_vae_tile_frames: 'vaeTileFrames',
  audio_vae_tile_overlap_frames: 'vaeTileOverlapFrames',
  audio_mem_saver: 'memSaver'
}

/**
 * Route-eligibility map (D3a — the ONE source of truth for BOTH the dialog's
 * row visibility and buildAudioArgs' emission gating; derived from the plan's
 * mapping-table Routes column). Keys are `AceStepSamplingValues` FIELD names
 * plus the two VIRTUAL channel keys `audioInput` / `audioReference` (NOT
 * values-type fields — they live on the request/session as
 * audioInputPath/audioReferencePath / musicAudioInput/musicAudioReference).
 * `'all'` = every route; anything else enumerates the eligible task-route
 * names (CLI spellings: text2music / complete / extract / cover / cover-nofsq /
 * repaint / lego).
 */
export const ACE_STEP_ROUTE_ELIGIBILITY: Record<string, string[] | 'all'> = {
  // --- common / all routes ---
  backend: 'all',
  steps: 'all',
  cfg: 'all',
  sampler: 'all',
  shift: 'all',
  negative: 'all',
  weightType: 'all',
  ditAttention: 'all',
  perfMode: 'all',
  plannerWeightType: 'all',
  textEncoderWeightType: 'all',
  vaeWeightType: 'all',
  vaeTileFrames: 'all',
  vaeTileOverlapFrames: 'all',
  memSaver: 'all',
  audioInput: 'all',
  audioReference: 'all',
  // --- metadata (planner-using routes) ---
  bpm: ['text2music', 'complete'],
  keyscale: ['text2music', 'complete'],
  timeSignature: ['text2music', 'complete'],
  language: ['text2music', 'complete'],
  // --- route-specific ---
  trackName: ['lego', 'extract'],
  completeTrackClasses: ['complete'],
  repaintStart: ['repaint'],
  repaintEnd: ['repaint'],
  repaintMode: ['repaint'],
  repaintStrength: ['repaint'],
  coverStrength: ['cover', 'cover-nofsq'],
  coverNoiseStrength: ['cover', 'cover-nofsq'],
  // --- planner LM + planner perf (text2music / complete / lego) ---
  lmTemperature: ['text2music', 'complete', 'lego'],
  lmGuidanceScale: ['text2music', 'complete', 'lego'],
  lmTopK: ['text2music', 'complete', 'lego'],
  lmTopP: ['text2music', 'complete', 'lego'],
  lmRepetitionPenalty: ['text2music', 'complete', 'lego'],
  audioCodes: ['text2music', 'complete', 'lego'],
  plannerPrefixBucketing: ['text2music', 'complete', 'lego'],
  plannerFusedProjections: ['text2music', 'complete', 'lego'],
  plannerF16Decode: ['text2music', 'complete', 'lego'],
  plannerIndependentCfgPrefill: ['text2music', 'complete', 'lego']
}

/**
 * All-null ACE-Step fallback ("auto = let the CLI decide") — the completion
 * base for the effectiveAceStepSampling() merge chain (mirrors FALLBACK_SAMPLING's
 * role; D1b keeps it all-null so unset never emits). Non-null descriptor defaults
 * (cfg 1.0, weight_type "native", …) surface in the DIALOG from sampling.json,
 * not from this fallback.
 */
export const ACE_STEP_FALLBACK: AceStepSamplingValues = {
  task: null,
  backend: null,
  cfg: null,
  sampler: null,
  shift: null,
  negative: null,
  bpm: null,
  keyscale: null,
  timeSignature: null,
  language: null,
  trackName: null,
  completeTrackClasses: null,
  repaintStart: null,
  repaintEnd: null,
  repaintMode: null,
  repaintStrength: null,
  coverStrength: null,
  coverNoiseStrength: null,
  lmTemperature: null,
  lmGuidanceScale: null,
  lmTopK: null,
  lmTopP: null,
  lmRepetitionPenalty: null,
  steps: null,
  audioCodes: null,
  weightType: null,
  ditAttention: null,
  perfMode: null,
  plannerWeightType: null,
  textEncoderWeightType: null,
  vaeWeightType: null,
  plannerPrefixBucketing: null,
  plannerFusedProjections: null,
  plannerF16Decode: null,
  plannerIndependentCfgPrefill: null,
  vaeTileFrames: null,
  vaeTileOverlapFrames: null,
  memSaver: null
}

/** Normalize a raw ACE-Step value to a boolean | null: accepts the boolean
 *  form AND the string choices "true"/"false" (sampling.json mixes both —
 *  prefix_bucketing's default is boolean true while its choices are booleans).
 *  '' / null / invalid / the 'none' sentinel ⇒ null (D1b's uniform
 *  null-omission rule — mem_saver routes through normalizeAceStepMemSaver
 *  instead, which carries the same 'none' ⇒ null behavior with an explicit
 *  sentinel comment). */
function normalizeAceStepBool(v: unknown): boolean | null {
  if (typeof v === 'boolean') return v
  if (v === 'true') return true
  if (v === 'false') return false
  return null
}

function normalizeAceStepBoolStrict(v: unknown): boolean | null {
  if (typeof v === 'boolean') return v
  if (v === 'true' || v === true) return true
  if (v === 'false' || v === false) return false
  return null
}

/** Normalize a raw value to a finite number | null (ANY finite number, incl 0
 *  — the numeric-zero guard tests != null explicitly, never truthiness). */
function normalizeAceStepNum(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

/** Normalize a raw value to a trimmed non-empty string | null ('' / null /
 *  invalid ⇒ null). */
function normalizeAceStepStr(v: unknown): string | null {
  if (typeof v === 'string' && v.trim()) return v.trim()
  return null
}

/** Normalize a "none | true | false" string choice to 'true' | 'false' | null
 *  ('none' = inherit/unset ⇒ null, D1b's uniform null-omission rule). */
function normalizeAceStepTri(v: unknown): 'true' | 'false' | null {
  if (v === 'true' || v === true) return 'true'
  if (v === 'false' || v === false) return 'false'
  return null
}

/** Normalize a raw mem_saver value to boolean | null: accepts the boolean form
 *  AND the string choices "true"/"false" (sampling.json mixes both — mem_saver's
 *  choices are strings). The 'none' sentinel ⇒ null ("emit NOTHING — the CLI
 *  default false applies"): mem_saver's sampling.json default is the string
 *  'none', which must never surface as a boolean choice. '' / invalid ⇒ null. */
function normalizeAceStepMemSaver(v: unknown): boolean | null {
  if (typeof v === 'boolean') return v
  if (v === 'true') return true
  if (v === 'false') return false
  return null
}

/**
 * Normalize a raw ACE-Step sampling payload (whitelist pattern, mirroring the
 * image `sampling` whitelist in sessions.setInputs): valid values stored as-is,
 * present-but-empty/invalid → null ("auto"), absent keys keep the previous
 * value so partial patches merge. `task` keeps its raw string (the route
 * selector's vocabulary — the emission site maps it to the CLI token).
 * Returns a FRESH PLAIN object (structured-clone safe — never persist a
 * reactive Proxy directly; Phase 5).
 */
/** Deep-freeze helper for the normalize result: every value in the returned
 *  snapshot is a JSON primitive (string | number | boolean | null), so a plain
 *  Object.freeze is enough — but it also makes the "structured-clone safe"
 *  guarantee self-enforcing (a future non-primitive field would surface as a
 *  loud freeze/assignment error in dev instead of a silent DataCloneError at
 *  the IPC boundary). */
function deepFreezeAceStep<T>(o: T): T {
  for (const v of Object.values(o as Record<string, unknown>)) {
    if (v !== null && typeof v === 'object') deepFreezeAceStep(v)
  }
  return Object.freeze(o)
}

export function normalizeAceStepOverrides(
  patch: Partial<AceStepSamplingValues> | null | undefined,
  prev?: AceStepSamplingValues | null
): AceStepSamplingValues {
  // JSON round-trip FIRST so any reactive Proxy in `prev` (e.g. a snapshot
  // read straight off the Pinia store's active.inputs.musicSampling) is
  // replaced with plain data BEFORE the spread copies it — Vue Proxies are
  // not structured-cloneable, and a spread copies a Proxy reference
  // verbatim, which would throw DataCloneError at the next IPC send.
  const base = JSON.parse(JSON.stringify(prev ?? {})) as AceStepSamplingValues
  const out: AceStepSamplingValues = { ...base }
  const p = JSON.parse(JSON.stringify(patch ?? {})) as Partial<AceStepSamplingValues>
  const set = <K extends keyof AceStepSamplingValues>(key: K, v: AceStepSamplingValues[K] | null): void => {
    ;(out as Record<string, unknown>)[key] = v
  }
  // task: keep the raw choice string; absent keeps previous.
  if (p.task !== undefined) set('task', normalizeAceStepStr(p.task))
  // backend: raw choice string ('auto' / 'best' / cpu / cuda / vulkan / metal);
  // the emission site resolves 'auto' via the app-side platform detection.
  if (p.backend !== undefined) set('backend', normalizeAceStepStr(p.backend))
  // numbers (any finite, incl 0):
  for (const key of ['cfg', 'shift', 'bpm', 'repaintStart', 'repaintEnd', 'repaintStrength', 'coverStrength', 'coverNoiseStrength', 'lmTemperature', 'lmGuidanceScale', 'lmTopK', 'lmTopP', 'lmRepetitionPenalty', 'steps', 'vaeTileFrames', 'vaeTileOverlapFrames'] as const) {
    if (p[key] !== undefined) set(key, normalizeAceStepNum(p[key]))
  }
  // strings:
  for (const key of ['negative', 'keyscale', 'timeSignature', 'language', 'trackName', 'completeTrackClasses', 'repaintMode', 'sampler', 'weightType', 'ditAttention', 'perfMode', 'plannerWeightType', 'audioCodes'] as const) {
    if (p[key] !== undefined) set(key, normalizeAceStepStr(p[key]))
  }
  // 'none' ⇒ null normalizations (inherit/unset semantics):
  if (p.textEncoderWeightType !== undefined) {
    const s = normalizeAceStepStr(p.textEncoderWeightType)
    set('textEncoderWeightType', s && s !== 'none' ? s : null)
  }
  if (p.vaeWeightType !== undefined) {
    const s = normalizeAceStepStr(p.vaeWeightType)
    set('vaeWeightType', s && s !== 'none' ? s : null)
  }
  if (p.keyscale !== undefined) {
    const s = normalizeAceStepStr(p.keyscale)
    set('keyscale', s && s !== 'none' ? s : null)
  }
  if (p.repaintMode !== undefined) {
    const s = normalizeAceStepStr(p.repaintMode)
    set('repaintMode', s && s !== 'none' ? s : null)
  }
  // 'none' sentinels that mean "emit NOTHING — the CLI default applies":
  //   weight_type: the runtime rejects 'native' (and the 'none' sentinel);
  //     the documented native default is the storage the model loads with.
  //   perf_mode: the CLI default is 'off' — 'none' must not emit, since the
  //     runtime's perf_mode parser only accepts off | cuda_perf.
  //   dit_attention: ace_step.dit_attention only accepts auto | eager |
  //     flash — 'none' must not emit (the CLI default 'auto' applies).
  //   planner_weight_type: same rejection rule as weight_type (shared key).
  if (p.weightType !== undefined) {
    const s = normalizeAceStepStr(p.weightType)
    set('weightType', s && s !== 'none' && s !== 'native' ? s : null)
  }
  if (p.perfMode !== undefined) {
    const s = normalizeAceStepStr(p.perfMode)
    set('perfMode', s && s !== 'none' ? s : null)
  }
  if (p.ditAttention !== undefined) {
    const s = normalizeAceStepStr(p.ditAttention)
    set('ditAttention', s && s !== 'none' ? s : null)
  }
  if (p.plannerWeightType !== undefined) {
    const s = normalizeAceStepStr(p.plannerWeightType)
    set('plannerWeightType', s && s !== 'none' && s !== 'native' ? s : null)
  }
  // booleans (accept boolean + "true"/"false" strings; 'none' ⇒ null —
  // mem_saver's sampling.json default is the string 'none', which must never
  // surface as a boolean choice):
  if (p.memSaver !== undefined) set('memSaver', normalizeAceStepMemSaver(p.memSaver))
  if (p.plannerPrefixBucketing !== undefined) set('plannerPrefixBucketing', normalizeAceStepBoolStrict(p.plannerPrefixBucketing))
  // tri-state planner projection/decode keys ('none' ⇒ null):
  if (p.plannerFusedProjections !== undefined) set('plannerFusedProjections', normalizeAceStepTri(p.plannerFusedProjections))
  if (p.plannerF16Decode !== undefined) set('plannerF16Decode', normalizeAceStepTri(p.plannerF16Decode))
  if (p.plannerIndependentCfgPrefill !== undefined) set('plannerIndependentCfgPrefill', normalizeAceStepTri(p.plannerIndependentCfgPrefill))
  return deepFreezeAceStep(out)
}

// ---------- ACE Music sampling (plans/ace-music-sampling-support.md Phase 2) ----------

/**
 * Flat-scalar ACE Music V1 Flash sampling payload — a DEDICATED type, NOT an
 * extension of AceStepSamplingValues (D2: the two vocabularies overlap by name
 * only and diverge everywhere else — route/repaint/planner/LoRA vs
 * streaming/decoder/loop_depth). Same merge semantics as the ACE-Step type:
 * absent keys inherit, present keys (incl null) override.
 *
 * Deliberately ABSENT:
 * - bpm / keyscale / timeSignature — ACE-Step-exclusive metadata, confirmed
 *   unsupported for ACE Music (Phase 1).
 * - ditAttention — ACE Music has no attention session option.
 * - audio channels / LoRA (D4) — no such CLI options for ace_music.
 * - duration / seed — top-level AudioGenerationRequest fields (D5).
 */
export interface AceMusicSamplingValues {
  /** audiocpp_cli `--backend` token: 'auto' = app-side detection (audioBackendFor),
   *  'best' = CLI auto-select, or an explicit cpu/cuda/vulkan/metal. */
  backend?: string | null
  /** diffusion solver intervals (→ --request-option num_inference_steps) */
  steps?: number | null
  /** diffusion integration method (→ --request-option sampler_mode; ab3 | euler) */
  sampler?: string | null
  /** lyric language code (→ --request-option language); free text */
  language?: string | null
  /** visits to the shared language-model core (→ --request-option loop_depth; 1 | 2 | 3) */
  loopDepth?: number | null
  /** generate an ABC score before music tokens (→ --request-option generate_score;
   *  emit when true only — false is the CLI default) */
  generateScore?: boolean | null
  /** generation mode (→ --mode; offline | streaming). Descriptor key is the
   *  family-qualified `ace_music_mode` (D7 — `mode` collides with the
   *  family-level generation-mode marker); null/'offline' ⇒ no --mode echo. */
  mode?: string | null
  /** streaming render window policy (→ --request-option stream_chunk_policy;
   *  fixed | grow — streaming-only) */
  streamChunkPolicy?: string | null
  /** streaming render window in music frames, 32–768 (→ --request-option
   *  stream_frames_per_event; streaming-only) */
  streamFramesPerEvent?: number | null
  /** language-model weight type (→ --session-option llm_weight_type) */
  llmWeightType?: string | null
  /** DiT weight type (→ --session-option dit_weight_type) */
  ditWeightType?: string | null
  /** text-encoder weight type (→ --session-option text_encoder_weight_type) */
  textEncoderWeightType?: string | null
  /** VAE weight type (→ --session-option vae_weight_type; native | f16 | f32 —
   *  F32 requires exec_plan decoder impl ggml) */
  vaeWeightType?: string | null
  /** AR KV capacity alignment, integer 1–24576 (→ --session-option
   *  kv_cache_alignment); padding can change generated tokens */
  kvCacheAlignment?: number | null
  /** perf preset (→ --session-option perf_mode; off | cuda_perf) — cuda_perf
   *  presets packed projections + (offline CUDA only) pipeline overlap */
  perfMode?: string | null
  /** pack LM input projections at load (→ --session-option packed_projections);
   *  can change generated tokens; emit when true only */
  packedProjections?: boolean | null
  /** overlap token generation with window rendering (→ --session-option
   *  pipeline_overlap); REQUIRES offline CUDA — emit when true only */
  pipelineOverlap?: boolean | null
  /** implicit GEMM for the GGML decoder (→ --session-option decoder_implicit_gemm);
   *  CLI default TRUE, so `false` is meaningful — the builder guards this key
   *  with != null and emits BOTH literals (never fold into emit-when-true) */
  decoderImplicitGemm?: boolean | null
  /** direct convolution for the final 7×7 layer (→ --session-option
   *  decoder_direct_output_conv); requires CUDA + exec_plan decoder impl ggml;
   *  emit when true only */
  decoderDirectOutputConv?: boolean | null
  /** decoder tile length including overlap, integer 33–128 (→ --session-option
   *  decoder_tile_frames); capped at 64 by mem_saver */
  decoderTileFrames?: number | null
  /** VRAM mem saver (→ --session-option mem_saver); emit when true only */
  memSaver?: boolean | null
  /** escape-hatch execution-plan JSON STRING (→ --session-option exec_plan);
   *  free text validated as JSON at save/validate time, emitted verbatim
   *  (never re-quoted — D6) */
  execPlan?: string | null
}

/**
 * sampling.json descriptor key → canonical `AceMusicSamplingValues` field name
 * (the D1a single translation table for the ace_music family).
 *
 * EXCLUDED deliberately:
 * - `audio_bpm` / `audio_key_scale` / `audio_time_signature` — show:false
 *   documentation-only descriptor entries; no field mapping, so they never
 *   reach the values payload or the emission site (confirmed unsupported).
 * - `mode` (the family-level generation-mode marker) and `diffusion_behavior`
 *   — reserved config keys; the --mode option's descriptor key is the
 *   family-qualified `ace_music_mode` (D7).
 */
export const ACE_MUSIC_SAMPLING_KEY_MAP: Record<string, keyof AceMusicSamplingValues> = {
  backend: 'backend',
  steps: 'steps',
  sampler: 'sampler',
  language: 'language',
  loop_depth: 'loopDepth',
  generate_score: 'generateScore',
  ace_music_mode: 'mode',
  stream_chunk_policy: 'streamChunkPolicy',
  stream_frames_per_event: 'streamFramesPerEvent',
  llm_weight_type: 'llmWeightType',
  dit_weight_type: 'ditWeightType',
  text_encoder_weight_type: 'textEncoderWeightType',
  vae_weight_type: 'vaeWeightType',
  kv_cache_alignment: 'kvCacheAlignment',
  perf_mode: 'perfMode',
  packed_projections: 'packedProjections',
  pipeline_overlap: 'pipelineOverlap',
  decoder_implicit_gemm: 'decoderImplicitGemm',
  decoder_direct_output_conv: 'decoderDirectOutputConv',
  decoder_tile_frames: 'decoderTileFrames',
  mem_saver: 'memSaver',
  exec_plan: 'execPlan'
}

/**
 * All-null ACE Music fallback ("auto = let the CLI decide") — the completion
 * base for the effectiveAceMusicSampling() merge chain. Non-null descriptor
 * defaults (steps 15, sampler ab3, loop_depth 2, …) surface in the DIALOG from
 * sampling.json, not from this fallback (same rule as ACE_STEP_FALLBACK).
 */
export const ACE_MUSIC_FALLBACK: AceMusicSamplingValues = {
  backend: null,
  steps: null,
  sampler: null,
  language: null,
  loopDepth: null,
  generateScore: null,
  mode: null,
  streamChunkPolicy: null,
  streamFramesPerEvent: null,
  llmWeightType: null,
  ditWeightType: null,
  textEncoderWeightType: null,
  vaeWeightType: null,
  kvCacheAlignment: null,
  perfMode: null,
  packedProjections: null,
  pipelineOverlap: null,
  decoderImplicitGemm: null,
  decoderDirectOutputConv: null,
  decoderTileFrames: null,
  memSaver: null,
  execPlan: null
}

/**
 * Normalize a raw ACE Music sampling payload (mirror of
 * normalizeAceStepOverrides): valid values stored as-is, 'none'/empty/invalid →
 * null, absent keys keep the previous value so partial patches merge.
 * Returns a FRESH PLAIN frozen object (structured-clone safe).
 *
 * NOT copied from the ACE-Step normalizer: the weight_type/planner_weight_type
 * `native`-stripping lines — ACE Music accepts `native` on ALL FOUR weight-type
 * keys, so they normalize like perfMode ('none' → null only).
 */
export function normalizeAceMusicOverrides(
  patch: Partial<AceMusicSamplingValues> | null | undefined,
  prev?: AceMusicSamplingValues | null
): AceMusicSamplingValues {
  // JSON round-trip FIRST so any reactive Proxy in `prev`/`patch` is replaced
  // with plain data before the spread copies it (DataCloneError guard).
  const base = JSON.parse(JSON.stringify(prev ?? {})) as AceMusicSamplingValues
  const out: AceMusicSamplingValues = { ...base }
  const p = JSON.parse(JSON.stringify(patch ?? {})) as Partial<AceMusicSamplingValues>
  const set = <K extends keyof AceMusicSamplingValues>(key: K, v: AceMusicSamplingValues[K] | null): void => {
    ;(out as Record<string, unknown>)[key] = v
  }
  // strings ('none' ⇒ null — inherit/unset semantics): backend, sampler,
  // language, mode, streamChunkPolicy, the four weight types (native is VALID
  // here — no stripping), perfMode, execPlan (free-text JSON string, trim only).
  for (const key of ['backend', 'sampler', 'language', 'mode', 'streamChunkPolicy', 'llmWeightType', 'ditWeightType', 'textEncoderWeightType', 'vaeWeightType', 'perfMode', 'execPlan'] as const) {
    if (p[key] !== undefined) {
      const s = normalizeAceStepStr(p[key])
      set(key, s && s !== 'none' ? s : null)
    }
  }
  // numbers (any finite; the range/integer checks live in Phase 4 validation):
  for (const key of ['steps', 'loopDepth', 'streamFramesPerEvent', 'kvCacheAlignment', 'decoderTileFrames'] as const) {
    if (p[key] !== undefined) set(key, normalizeAceStepNum(p[key]))
  }
  // booleans (accept boolean + "true"/"false" strings; 'none' ⇒ null):
  for (const key of ['generateScore', 'packedProjections', 'pipelineOverlap', 'decoderImplicitGemm', 'decoderDirectOutputConv', 'memSaver'] as const) {
    if (p[key] !== undefined) set(key, normalizeAceStepMemSaver(p[key]))
  }
  return deepFreezeAceStep(out)
}

// ---------- Yue2 music sampling (plans/yue2-support.md Phase 4/5) ----------

/**
 * Flat-scalar Yue2 sampling payload (plans/yue2-support.md D2) — the yue2
 * vocabulary barely overlaps the ACE families, so it is its OWN type + key map
 * + fallback + normalizer (never share the ACE-Step/ACE Music maps: `steps`/
 * `cfg` reuse the descriptor names but map to DIFFERENT CLI emissions —
 * `--request-option num_inference_steps=` / `guidance_scale=`).
 *
 * `null`/absent = omit ⇒ the CLI/checkpoint default applies (yue2.md fallbacks).
 * The documentation-only descriptor rows (abc / abc_file / semantic_prefix_file /
 * nar_noise_file / artifacts_dir / semantic_prefix) are NOT fields here — their
 * request surface is the top-level AudioGenerationRequest fields (D8/A3/A4) and
 * they must NEVER enter the key map or the override persistence.
 */
export interface Yue2SamplingValues {
  /** CLI backend token (→ --backend via the replace-in-place override; 'auto' = app detection) */
  backend?: string | null
  /** style prompt — REQUIRED by the CLI (→ --request-option style=); the send path blocks when empty */
  style?: string | null
  /** chain-of-thought mode (→ --request-option cot=; only off|melody|full survive normalization — 'none'/empty ⇒ null = CLI default 'full') */
  cot?: string | null
  /** sampling steps (→ --request-option num_inference_steps=; default 8) */
  steps?: number | null
  /** guidance scale (→ --request-option guidance_scale=; default null = route default 1.01/1.0) */
  cfg?: number | null
  /** lyrics guidance scale (→ --request-option lyrics_guidance_scale=; default null = single-guidance path) */
  lyricsGuidanceScale?: number | null
  /** collect artifacts — controls ONLY --out-dir emission + the onDone probe (D9/A1 — INDEPENDENT of exportSemantic, no force-set) */
  collectArtifacts?: boolean | null
  /** early stop (→ --request-option stop_after=; abc/semantic = artifact-only runs, NO .wav; semantic implies exportSemantic=true) */
  stopAfter?: string | null
  /** semantic export (→ --request-option export_semantic=; INDEPENDENT — controls ONLY the flag; 'none' sentinel ⇒ null) */
  exportSemantic?: string | null
  /** VAE component pick (→ --session-option yue2.vae_gguf=yue2-vae-<f16|f32>.gguf; null = omit ⇒ CLI default f16; D5 — the file must exist in the family dir beside the GGUF) */
  vaeGguf?: string | null
  // ---------- ABC sampling knobs (→ --request-option abc_*) ----------
  /** ABC sampling temperature (default 0.7; ≥ 0 per A7) */
  abcTemperature?: number | null
  /** ABC top-p (default 0.9; ∈ (0,1] per A7) */
  abcTopP?: number | null
  /** ABC top-k (default 30) */
  abcTopK?: number | null
  /** ABC repetition penalty (default 1.005) */
  abcRepetitionPenalty?: number | null
  /** ABC penalty window (default 100) */
  abcPenaltyWindow?: number | null
  /** ABC min tokens (default 32; max_tokens=0 legal only when min=0) */
  abcMinTokens?: number | null
  /** ABC max tokens (default 4096; ≥ abcMinTokens per A7) */
  abcMaxTokens?: number | null
  // ---------- semantic sampling knobs (→ --request-option semantic_*) ----------
  /** semantic temperature (default 1.0; ≥ 0 per A7) */
  semanticTemperature?: number | null
  /** semantic top-p (default 0.95; ∈ (0,1] per A7) */
  semanticTopP?: number | null
  /** semantic top-k (default 100) */
  semanticTopK?: number | null
  /** semantic repetition penalty (default 1.2) */
  semanticRepetitionPenalty?: number | null
  /** semantic penalty window (default 50) */
  semanticPenaltyWindow?: number | null
  /** semantic min tokens (default 200) */
  semanticMinTokens?: number | null
  /** semantic max tokens (default 9000; ≥ semanticMinTokens per A7) */
  semanticMaxTokens?: number | null
  /** overall weight type (→ --session-option yue2.weight_type; 'native' is VALID — only 'none'/empty omits) */
  weightType?: string | null
  /** DiT weight type (→ --session-option yue2.model_weight_type; native VALID) */
  modelWeightType?: string | null
  /** VAE weight type (→ --session-option yue2.vae_weight_type; native VALID) */
  vaeWeightType?: string | null
  /** attention impl (→ --session-option yue2.attention=; 'none' sentinel ⇒ null) */
  attention?: string | null
  /** perf mode (→ --session-option yue2.perf_mode=; 'none' sentinel ⇒ null) */
  perfMode?: string | null
  /** packed projections (→ --session-option yue2.packed_projections=) */
  packedProjections?: boolean | null
  /** VRAM mem saver (→ --session-option yue2.mem_saver=) */
  memSaver?: boolean | null
  /** NAR prefix cache (→ --session-option yue2.nar_prefix_cache=) */
  narPrefixCache?: boolean | null
  /** compact KV cache (→ --session-option yue2.compact_kv=) */
  compactKv?: boolean | null
  /** KV cache alignment bytes (→ --session-option yue2.kv_cache_alignment=) */
  kvCacheAlignment?: number | null
  /** VAE tile frames (→ --session-option yue2.vae_tile_frames=) */
  vaeTileFrames?: number | null
  /** attention tile rows (→ --session-option yue2.attention_tile_rows=) */
  attentionTileRows?: number | null
  /** DiT weight context MB (→ --session-option yue2.model_weight_context_mb=) */
  modelWeightContextMb?: number | null
  /** VAE weight context MB (→ --session-option yue2.vae_weight_context_mb=) */
  vaeWeightContextMb?: number | null
  /** AR prefill graph arena MB (→ --session-option yue2.ar_prefill_graph_arena_mb=) */
  arPrefillGraphArenaMb?: number | null
  /** AR decode graph arena MB (→ --session-option yue2.ar_decode_graph_arena_mb=) */
  arDecodeGraphArenaMb?: number | null
  /** NAR graph arena MB (→ --session-option yue2.nar_graph_arena_mb=) */
  narGraphArenaMb?: number | null
  /** VAE graph arena MB (→ --session-option yue2.vae_graph_arena_mb=) */
  vaeGraphArenaMb?: number | null
  /** NAR window frames (→ --session-option yue2.nar_window_frames=; overlap < window per A7) */
  narWindowFrames?: number | null
  /** NAR overlap frames (→ --session-option yue2.nar_overlap_frames=) */
  narOverlapFrames?: number | null
  /** AR LoRA adapter path (absolute) — handler-resolved; stale path toasts + omits (A6). Rides the sampling payload (dialog picker), emitted as --session-option yue2.ar_lora= */
  arLora?: string | null
  /** AR LoRA scale (finite float; default null = CLI 1.0; 0 disables — A6) */
  arLoraScale?: number | null
  /** NAR LoRA adapter path (absolute) — stale path toasts + omits (A6) */
  narLora?: string | null
  /** NAR LoRA scale (finite float; 0 disables — A6) */
  narLoraScale?: number | null
}

/**
 * sampling.json descriptor key → canonical `Yue2SamplingValues` field name
 * (the single translation table for the yue2 family — its OWN table, never
 * shared with the ACE maps: `steps`/`cfg` collide by name but emit different
 * CLI flags per family).
 *
 * EXCLUDED deliberately:
 * - `abc` / `abc_file` / `semantic_prefix_file` / `nar_noise_file` /
 *   `artifacts_dir` / `semantic_prefix` — documentation-only descriptor rows;
 *   their request surface is the top-level AudioGenerationRequest fields
 *   (D8/A3/A4) and they must NOT be wired twice.
 * - `mode` / `diffusion_behavior` — reserved config keys.
 */
export const YUE2_SAMPLING_KEY_MAP: Record<string, keyof Yue2SamplingValues> = {
  backend: 'backend',
  style: 'style',
  cot: 'cot',
  steps: 'steps',
  cfg: 'cfg',
  lyrics_guidance_scale: 'lyricsGuidanceScale',
  collect_artifacts: 'collectArtifacts',
  stop_after: 'stopAfter',
  export_semantic: 'exportSemantic',
  vae_gguf: 'vaeGguf',
  abc_temperature: 'abcTemperature',
  abc_top_p: 'abcTopP',
  abc_top_k: 'abcTopK',
  abc_repetition_penalty: 'abcRepetitionPenalty',
  abc_penalty_window: 'abcPenaltyWindow',
  abc_min_tokens: 'abcMinTokens',
  abc_max_tokens: 'abcMaxTokens',
  semantic_temperature: 'semanticTemperature',
  semantic_top_p: 'semanticTopP',
  semantic_top_k: 'semanticTopK',
  semantic_repetition_penalty: 'semanticRepetitionPenalty',
  semantic_penalty_window: 'semanticPenaltyWindow',
  semantic_min_tokens: 'semanticMinTokens',
  semantic_max_tokens: 'semanticMaxTokens',
  weight_type: 'weightType',
  model_weight_type: 'modelWeightType',
  vae_weight_type: 'vaeWeightType',
  attention: 'attention',
  perf_mode: 'perfMode',
  packed_projections: 'packedProjections',
  mem_saver: 'memSaver',
  nar_prefix_cache: 'narPrefixCache',
  compact_kv: 'compactKv',
  kv_cache_alignment: 'kvCacheAlignment',
  vae_tile_frames: 'vaeTileFrames',
  attention_tile_rows: 'attentionTileRows',
  model_weight_context_mb: 'modelWeightContextMb',
  vae_weight_context_mb: 'vaeWeightContextMb',
  ar_prefill_graph_arena_mb: 'arPrefillGraphArenaMb',
  ar_decode_graph_arena_mb: 'arDecodeGraphArenaMb',
  nar_graph_arena_mb: 'narGraphArenaMb',
  vae_graph_arena_mb: 'vaeGraphArenaMb',
  nar_window_frames: 'narWindowFrames',
  nar_overlap_frames: 'narOverlapFrames',
  ar_lora: 'arLora',
  ar_lora_scale: 'arLoraScale',
  nar_lora: 'narLora',
  nar_lora_scale: 'narLoraScale'
}

/**
 * All-null Yue2 fallback ("auto = let the CLI decide") — the completion base
 * for the effectiveYue2Sampling() merge chain. Non-null descriptor defaults
 * (steps 8, abc_* / semantic_* defaults, …) surface in the DIALOG from
 * sampling.json, not from this fallback (same rule as the ACE fallbacks).
 */
export const YUE2_FALLBACK: Yue2SamplingValues = {
  backend: null,
  style: null,
  cot: null,
  steps: null,
  cfg: null,
  lyricsGuidanceScale: null,
  collectArtifacts: null,
  stopAfter: null,
  exportSemantic: null,
  vaeGguf: null,
  abcTemperature: null,
  abcTopP: null,
  abcTopK: null,
  abcRepetitionPenalty: null,
  abcPenaltyWindow: null,
  abcMinTokens: null,
  abcMaxTokens: null,
  semanticTemperature: null,
  semanticTopP: null,
  semanticTopK: null,
  semanticRepetitionPenalty: null,
  semanticPenaltyWindow: null,
  semanticMinTokens: null,
  semanticMaxTokens: null,
  weightType: null,
  modelWeightType: null,
  vaeWeightType: null,
  attention: null,
  perfMode: null,
  packedProjections: null,
  memSaver: null,
  narPrefixCache: null,
  compactKv: null,
  kvCacheAlignment: null,
  vaeTileFrames: null,
  attentionTileRows: null,
  modelWeightContextMb: null,
  vaeWeightContextMb: null,
  arPrefillGraphArenaMb: null,
  arDecodeGraphArenaMb: null,
  narGraphArenaMb: null,
  vaeGraphArenaMb: null,
  narWindowFrames: null,
  narOverlapFrames: null,
  arLora: null,
  arLoraScale: null,
  narLora: null,
  narLoraScale: null
}

/**
 * Normalize a raw Yue2 sampling payload (mirror of normalizeAceMusicOverrides):
 * valid values stored as-is, 'none'/empty/invalid → null, absent keys keep the
 * previous value so partial patches merge. Returns a FRESH PLAIN frozen object
 * (structured-clone safe).
 *
 * `native` is a VALID weight type for yue2 (ACE Music precedent) — no
 * stripping. `cot` normalizes to null on the 'none' sentinel too (the CLI
 * default 'full' applies when omitted; only off|melody|full survive).
 * The range/integer checks (A7) live in the handler validation, not here.
 */
export function normalizeYue2Overrides(
  patch: Partial<Yue2SamplingValues> | null | undefined,
  prev?: Yue2SamplingValues | null
): Yue2SamplingValues {
  // JSON round-trip FIRST so any reactive Proxy is replaced with plain data
  // before the spread copies it (DataCloneError guard).
  const base = JSON.parse(JSON.stringify(prev ?? {})) as Yue2SamplingValues
  const out: Yue2SamplingValues = { ...base }
  const p = JSON.parse(JSON.stringify(patch ?? {})) as Partial<Yue2SamplingValues>
  const set = <K extends keyof Yue2SamplingValues>(key: K, v: Yue2SamplingValues[K] | null): void => {
    ;(out as Record<string, unknown>)[key] = v
  }
  // strings ('none'/empty ⇒ null — inherit/unset semantics): backend, style,
  // cot (the 'none' sentinel folds in the same way — only off|melody|full
  // survive), stopAfter, exportSemantic, vaeGguf, the three weight types
  // (native is VALID — no stripping), attention, perfMode, and the two LoRA
  // adapter paths (absolute paths; trim-only).
  for (const key of ['backend', 'style', 'cot', 'stopAfter', 'exportSemantic', 'vaeGguf', 'weightType', 'modelWeightType', 'vaeWeightType', 'attention', 'perfMode', 'arLora', 'narLora'] as const) {
    if (p[key] !== undefined) {
      const s = normalizeAceStepStr(p[key])
      set(key, s && s !== 'none' ? s : null)
    }
  }
  // numbers (any finite; the A7 range checks live in the handler):
  for (const key of ['steps', 'cfg', 'lyricsGuidanceScale', 'abcTemperature', 'abcTopP', 'abcTopK', 'abcRepetitionPenalty', 'abcPenaltyWindow', 'abcMinTokens', 'abcMaxTokens', 'semanticTemperature', 'semanticTopP', 'semanticTopK', 'semanticRepetitionPenalty', 'semanticPenaltyWindow', 'semanticMinTokens', 'semanticMaxTokens', 'kvCacheAlignment', 'vaeTileFrames', 'attentionTileRows', 'modelWeightContextMb', 'vaeWeightContextMb', 'arPrefillGraphArenaMb', 'arDecodeGraphArenaMb', 'narGraphArenaMb', 'vaeGraphArenaMb', 'narWindowFrames', 'narOverlapFrames', 'arLoraScale', 'narLoraScale'] as const) {
    if (p[key] !== undefined) set(key, normalizeAceStepNum(p[key]))
  }
  // booleans (accept boolean + "true"/"false" strings; 'none' ⇒ null):
  for (const key of ['collectArtifacts', 'packedProjections', 'memSaver', 'narPrefixCache', 'compactKv'] as const) {
    if (p[key] !== undefined) set(key, normalizeAceStepMemSaver(p[key]))
  }
  return deepFreezeAceStep(out)
}

/** Result of `audio:generate` — the generated .wav under data/output/<sessionId>/. */
export interface AudioGenerationResult {
  path: string
  name: string
}

/** Audio conversion target formats (plans/save-audio-as-format.md). */
export type AudioConvertFormat = 'mp3' | 'flac' | 'ogg' | 'm4a'

/** Renderer → main payload for `masks:save` (inpaint / outpaint / paint dialog Save). */
export interface MaskSaveRequest {
  /** 'paint' carries the MERGED background+strokes image in `maskPng` (brush
   *  colors preserved, no initPng); saveMask writes it like any mask PNG. */
  kind: 'inpaint' | 'outpaint' | 'paint'
  /** PNG data URL — painted = opaque, unpainted = transparent alpha (paint:
   *  the merged image, opaque strokes over the background) */
  maskPng: string
  /** PNG data URL — outpaint only: the padded init image */
  initPng?: string
}

/** Result of `masks:save` — absolute paths under data/tmp/masks. */
export interface MaskSaveResult {
  maskPath: string
  initPath?: string
}

/** Renderer → main payload for `resize:save` (ResizeCropOverlay Save). */
export interface ResizeSaveRequest {
  /** PNG data URL — the cropped / resized result (the ORIGINAL file is never touched) */
  png: string
}

/** Result of `resize:save` — the absolute path of the processed PNG under data/tmp/resize. */
export interface ResizeSaveResult {
  path: string
}

/** Renderer → main payload for `upscale:start` (image upscaler). */
export interface UpscaleRequest {
  sessionId: string
  /** absolute path of the source image (must exist) */
  path: string
  /** CatalogEntry.name of the upscaler model */
  model: string
  /** provider key of the upscaler model (hub.json) — disambiguates a basename
   *  collision across provider subdirectories */
  provider?: string
  /** the catalog group key, e.g. 'esregan' — the family-scoped dir */
  diffusionType?: string
  /** ESRGAN tile size (--upscale-tile-size); absent/invalid → 128 (the sd-cli default) */
  tileSize?: number
}

/** Result of `upscale:start` — the upscaled image under data/output/<sessionId>/. */
export interface UpscaleResult {
  path: string
  name: string
}

export interface GenProgress {
  sessionId: string
  messageId: string
  /**
   * `converting` — the vid_gen `.avi` output is being re-encoded to `.mp4`
   * after sd-cli exited (post-processing, not sampling). The renderer keeps
   * the busy indicator up and shows a "Converting…" hint; no step update.
   */
  status: 'running' | 'done' | 'stopped' | 'error' | 'converting' | 'progress'
  step?: number
  totalSteps?: number
  image?: ChatImage
  /** short toast-friendly failure line; the full detail lands in data/logs/latest.log */
  error?: string
  /** short free-form status line (e.g. "Extracting video frames…"); shown
   * alongside the busy indicator on the 'progress' status; no step update */
  message?: string
  /** total generation time in ms (spawn → done, incl. any ffmpeg conversion);
   *  emitted only on the terminal 'done' status */
  durationMs?: number
}

/**
 * Shape returned by `gen:state` — per-session in-flight generation probe.
 * The renderer rehydrates its per-session busy state from it after a session
 * switch or a dev reload (plans/session-switch-busy-state.md).
 */
export interface GenStateInfo {
  /** true while the session has a generation in flight (sampling or the .avi → .mp4 conversion) */
  running: boolean
  /** true while the post-generation .avi → .mp4 conversion runs (the "Converting…" label) */
  converting: boolean
  /** the in-flight assistant message id (absent when idle) */
  messageId?: string
}

// ---------- platform ----------
export interface PlatformInfo {
  os: 'win32' | 'darwin' | 'linux'
  gpu: 'nvidia' | 'amd' | 'none' | 'unknown'
  gpuDetail?: string
  runtimeKey: RuntimeKey
  /**
   * LLM runtime platform key (llama.cpp build vocabulary — separate from the
   * sd-cli `runtimeKey`), e.g. 'windows_x64_cuda12'. Undefined when the
   * platform has no LLM runtime (the Enhance feature reports that).
   */
  llmRuntimeKey?: string
  /**
   * audio.cpp runtime platform key (audio.cpp build vocabulary — separate
   * from both the sd-cli `runtimeKey` and the llama.cpp one), e.g.
   * 'windows_cuda13' (a `_dep` cudart companion key rides alongside it).
   * Undefined when the platform has no audio.cpp runtime (the music feature
   * reports that).
   */
  audioRuntimeKey?: string
}

// ---------- runtime ----------
export interface RuntimeVersionInfo {
  version: string
  /** true if extracted and sd-cli binary present */
  installed: boolean
  /** true if download is currently in progress */
  downloading: boolean
  /** bytes downloaded so far (while downloading) */
  downloadedBytes: number
  totalBytes: number
  /** absolute path to sd-cli binary when installed */
  binary?: string
}

/** Result of `audio:checkUpdates` (Settings → Audio Runtime → Check). */
export interface AudioRuntimeCheckResult {
  /** true when the remote config differed from the active one and was written */
  updated: boolean
  /** versions present in the remote config but not in the previous one */
  newVersions: string[]
  /** versions present in the previous config but not in the remote one */
  removedVersions: string[]
}

/** Row shape for one audio.cpp runtime version in the Settings → Audio Runtime list. */
export interface AudioRuntimeVersionInfo {
  version: string
  /** true if extracted and the audiocpp_cli binary is present */
  installed: boolean
  /** true if a download is currently in progress for this version */
  downloading?: boolean
  /** bytes downloaded so far (while downloading) */
  downloadedBytes?: number
  totalBytes?: number
  /** absolute path to audiocpp_cli binary when installed */
  binary?: string
}

export interface ModelFile {
  name: string
  size: number
  modifiedAt: number
  /**
   * provider key of the directory the file was found in (models.list()
   * classification; e.g. 'unsloth') — undefined for flat / family-root-stray
   * placements. Lets the renderer delete / label a row by its exact location.
   */
  provider?: string
  /**
   * diffusionType (family) of the directory the file was found in
   * (models.list() classification; e.g. 'flux_1') — undefined for legacy
   * per-provider and flat placements.
   */
  diffusionType?: string
}

export interface DownloadProgress {
  downloadedBytes: number
  totalBytes: number
  /**
   * Current phase of the operation. `downloading` while fetching bytes;
   * `extracting` while unpacking a runtime archive (runtime downloads only).
   */
  phase?: 'downloading' | 'extracting'
}

// ---------- downloads registry ----------
/** Lifecycle status of a persisted model download entry. */
export type DownloadStatus = 'pending' | 'downloading' | 'failed'

/**
 * Message carried by the error that rejects a download promise when the user
 * cancels (or pauses) it. Main throws it (`DownloadAbortError`); the renderer
 * matches on the message — Electron IPC preserves `message` but not the error
 * class — to suppress misleading "download failed" toasts for a deliberate
 * cancel.
 */
export const DOWNLOAD_ABORTED_MESSAGE = 'Download aborted'

/**
 * A persisted model download record (data/downloads.json). Keyed by `url` in
 * the registry; carries no byte counts — live progress is tracked separately
 * via `models:progress` events.
 */
export interface DownloadEntry {
  type: ModelType
  url: string
  /** resolved provider key, stored as 'default' when the caller omitted it */
  provider: string
  /** file name (basename of the URL path) */
  name: string
  /** epoch ms when the entry was (re)queued; drives retry ordering */
  startedAt: number
  status: DownloadStatus
  /** true when the caller requested a force-redownload */
  force?: boolean
  /** error message, present while status === 'failed' */
  error?: string
}

/**
 * Shape returned by `downloads:list` and carried on the `downloads:changed`
 * push event.
 */
export interface DownloadsListResult {
  models: DownloadEntry[]
  /** runtime row for the selected runtime version */
  runtime: {
    version: string
    installed: boolean
    downloading: boolean
    phase?: 'downloading' | 'extracting'
  }
  /** audio.cpp runtime row for the selected audio version (undefined when none) */
  audioRuntime?: {
    version: string
    installed: boolean
    downloading: boolean
    phase?: 'downloading' | 'extracting'
  }
  paused: boolean
}

// ---------- configurations/llm_runtime.json ----------
/**
 * Shape of `configurations/llm_runtime.json`: llama.cpp release archives per
 * platform. `releases` maps a build key (e.g. 'b12207') -> platform key ->
 * archive URL. Platform keys follow `<os>_<arch>_<gpu>`; a `*_lib` companion
 * key (e.g. `windows_x64_cuda12_lib`) carries the cudart DLLs and is
 * extracted into the SAME directory as the main archive.
 */
export interface LlmRuntimeConfig {
  /** "last updated" marker carried by the file as-is */
  updatedOn: string
  /** build key (e.g. 'b12207') -> platform key -> archive URL */
  releases: Record<string, Record<string, string>>
}

/**
 * audio.cpp runtime config (configurations/audio_runtime.json) — the same
 * shape as `LlmRuntimeConfig`: `releases` maps a semver-ish version key
 * (e.g. '0.9.8') -> platform key -> archive URL. A `*_dep` companion key
 * (e.g. `windows_cuda13_dep`) carries the CUDA runtime DLLs and is extracted
 * into the SAME directory as the main archive.
 */
export interface AudioRuntimeConfig {
  /** "last updated" marker carried by the file as-is */
  updatedOn: string
  /** version key (e.g. '0.9.8') -> platform key -> archive URL */
  releases: Record<string, Record<string, string>>
}

/** Shape returned by `audio:status` (the audio runtime install row). */
export interface AudioStatusInfo {
  /** selected audio.cpp version key (e.g. '0.9.8'); undefined when the platform has no key */
  version?: string
  /** true when the audiocpp_cli binary is installed on disk */
  installed: boolean
  /** the resolved platform key (e.g. 'windows_cuda13'); undefined when the platform has no key */
  platformKey?: string
}

/** Result of `llm:enhance` — the enhanced prompt text. */
export interface LlmEnhanceResult {
  text: string
}

/** Shape returned by `llm:status` (Settings → Language Models row + Enhance gating). */
export interface LlmStatusInfo {
  /** selected llama.cpp build key (e.g. 'b12207'); undefined when the platform has no key */
  version?: string
  /** true when the llama-cli binary is installed on disk */
  installed: boolean
  /** the resolved platform key (e.g. 'windows_x64_cuda12'); undefined when the platform has no key */
  platformKey?: string
  /** true when the effective default LLM model file is installed on disk */
  modelInstalled: boolean
}

// ---------- init pipeline ----------
export type InitStage = 'platform' | 'runtime' | 'ffmpeg' | 'llm' | 'audio' | 'catalog' | 'done'

export interface InitStatus {
  stage: InitStage
  message: string
  platform?: PlatformInfo
  downloadedBytes?: number
  totalBytes?: number
  /** 'downloading' while fetching, 'extracting' while unpacking the runtime archive */
  phase?: 'downloading' | 'extracting'
}

/** Full init state, pulled by the renderer on mount to catch up on missed events. */
export interface InitState extends InitStatus {
  ready: boolean
}

// ---------- logging ----------
/** Renderer console levels forwarded over `logs:forward`. */
export type LogLevel = 'log' | 'info' | 'warn' | 'error' | 'debug'

/** Shape returned by `logs:get` (Settings → Logs, read on demand). */
export interface LogsInfo {
  /** decoded tail of data/logs/latest.log (at most the last 1 MB) */
  content: string
  /** full file size in bytes (content may be a shorter tail) */
  size: number
}

// ---------- tokens (data/hub-tokens.json) ----------
/** A token entry returned by the tokens:list IPC. */
export interface TokenEntry {
  /** Full key (e.g. "huggingface:unsloth/Qwen-Image-2.1-GGUF" or "huggingface:*") */
  key: string
  /**
   * Masked token — first 4 chars + "…" + last 4 chars (e.g. "hf_x…abcd");
   * 8 bullets when the token is ≤12 chars. Raw token values NEVER reach the
   * renderer through the list.
   */
  maskedToken: string
  /** "exact", "partial-wildcard", or "full-wildcard" */
  patternType: 'exact' | 'partial-wildcard' | 'full-wildcard'
  /** Source name extracted from the key (e.g. "huggingface") */
  source: string
  /** Repo pattern extracted from the key (e.g. "unsloth/Qwen-Image-2.1-GGUF" or "*" or "unsloth/*") */
  repoPattern: string
}

/** Payload for tokens:add. */
export interface TokenEntryInput {
  /** Source name (e.g. "huggingface") */
  source: string
  /** Repo pattern (e.g. "unsloth/Qwen-Image-2.1-GGUF", "unsloth/*", or "*") */
  repoPattern: string
  /** Token value (e.g. "hf_xxxxxxxxxxxx") */
  token: string
}

/** Result of a tokens:add or tokens:update operation. */
export interface TokenEntryResult {
  key: string
  maskedToken: string
}

/**
 * Result of a tokens:importFile operation. `errors` and `skipped` are
 * mutually exclusive: an entry with a specific problem is counted in
 * `errors` (and NOT in `skipped`); `skipped` counts only entries ignored
 * without a message (blank/non-string token values).
 */
export interface TokenImportResult {
  added: number
  updated: number
  errors: string[]
  skipped: number
}

/**
 * Result of a sessions:export operation (plans/session-export.md). The export
 * writes a verbatim session.json, a files/ mirror of every referenced file
 * under dataRoot(), and a manifest.json; `dir` is the created bundle folder,
 * `copiedCount` the number of files copied into it (output-dir + referenced),
 * and `manifestPath` the absolute path of the written manifest.
 */
export interface SessionExportResult {
  dir: string
  copiedCount: number
  manifestPath: string
}
