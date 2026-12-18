/**
 * Myriad Frame — Electron + Vue 3 desktop front-end for sd-cli (stable-diffusion.cpp).
 * Author: Lemuel Raganas
 * License: Apache License 2.0 — permissive; allows use, modification, and distribution
 * (commercial or private) provided the license notice and copyright are preserved.
 */

import { ChildProcess, spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { ACE_STEP_ROUTE_ELIGIBILITY } from '@shared/types'
import type { AceMusicSamplingValues, AceStepSamplingValues, AudioGenerationRequest, Yue2SamplingValues } from '@shared/types'
import { dirname } from 'node:path'
import { dataRoot } from './data'

/** data/output — the shared output root (sdcli.ts's outputDir convention). */
function outputDir(): string {
  return join(dataRoot(), 'output')
}

/**
 * Audio.cpp generation service (plans/audio-cpp-text-to-music.md Phase 6a):
 * builds the `audiocpp_cli` argument list for the ACE-Step `text2music` task
 * route and spawns/monitors/stops the child process. Mirrors the sdcli.ts
 * spawn/monitor/stop shape (stdout line parsing → progress, stderr tail on
 * failure, taskkill /T on Windows).
 *
 * D1: the ACE-Step GGUF package is SELF-CONTAINED — the spawn emits NO
 * companion flags (VAE / planner-LM / embedding stay on disk for future
 * non-GGUF routes; the audio runtime loads everything from the package).
 *
 * Flag set (plan §Phase 6a — verify against `audiocpp_cli --task gen --family
 * ace_step --help` from the downloaded runtime before relying on it):
 *   --task gen --family ace_step --task-route text2music --model <gguf>
 *   --backend <cpu|cuda|vulkan|metal> --text <prompt> [--lyrics <lyrics>]
 *   [--duration-seconds n] (--duration-seconds -1 = planner auto) [--seed n]
 *   --out <file.wav>
 *
 * `--seed` is ALWAYS emitted (with a fresh random value when the request
 * carries none — ace_step.md documents "random if omitted", but always-emit
 * keeps reproducibility + the fixed/random UI toggle honest).
 */

export interface AudioCppPaths {
  /** The self-contained ACE-Step GGUF package (the `--model` argument). */
  model: string
  /** The `--backend` token derived from the platform runtime key. */
  backend: string
  /** Absolute output .wav path (the `--out` argument). */
  output: string
}

/**
 * Map an audio-runtime platform key (configurations/audio_runtime.json) to
 * the `--backend` token the CLI accepts (`cpu|cuda|vulkan|metal|best`):
 * `windows_cuda*` → cuda, `*_vulkan` → vulkan, `*_cpu` → cpu, `macos_arm` →
 * metal. AMD-native builds use `hip` (`rocm` is an accepted alias) — not
 * reachable in v1 since platform.ts maps amd → windows_vulkan, but recorded
 * for future AMD-native keys. UNKNOWN keys fall back to `best` (the CLI's
 * own auto-selection).
 */
export function audioBackendFor(platformKey: string | undefined): string {
  if (!platformKey) return 'best'
  if (/^windows_cuda/.test(platformKey)) return 'cuda'
  if (/_vulkan$/.test(platformKey)) return 'vulkan'
  if (/_cpu$/.test(platformKey)) return 'cpu'
  if (platformKey === 'macos_arm') return 'metal'
  return 'best'
}

/** A fresh random seed (same shape the sd-cli random mode emits). */
function randomSeed(): number {
  return Math.floor(Math.random() * 0x80000000)
}

/**
 * audio_task choice name → CLI `--task-route` token (ace_step.md §Common
 * Options: the CLI route spellings differ from the app-side choice names for
 * text2music and cover_no_fsq; the rest are identity). UNKNOWN/malformed
 * values fall back to text2music with a logged warning — a bad --task-route
 * token fails the whole spawn opaquely, so it must never go out verbatim.
 * (Same behavior v1 shipped with, which hardcoded text2music.)
 */
const ACE_STEP_ROUTE_MAP: Record<string, string> = {
  text_to_music: 'text2music',
  cover_no_fsq: 'cover-nofsq'
}
const ACE_STEP_ROUTES = ['text2music', 'complete', 'extract', 'cover', 'cover-nofsq', 'repaint', 'lego']

/** Resolve the request's sampling.task choice to a CLI route token. */
export function aceStepRouteFor(task: string | null | undefined): string {
  if (typeof task === 'string' && task.trim()) {
    const mapped = ACE_STEP_ROUTE_MAP[task.trim()] ?? task.trim()
    if (ACE_STEP_ROUTES.includes(mapped)) return mapped
    console.warn(`[audiocpp] unknown ACE-Step task route '${task}' — falling back to text2music`)
  }
  return 'text2music'
}

/** True when the route REQUIRES a source audio file (ace_step.md per-route
 *  tables). `audio_codes` substitution is applied by the caller (Phase 4's
 *  audioRequired = routeRequiresAudio && !audioCodes). */
export function routeRequiresAudio(route: string): boolean {
  return ['complete', 'extract', 'cover', 'cover-nofsq', 'repaint', 'lego'].includes(route)
}

/** True when optionKey (an ACE_STEP_ROUTE_ELIGIBILITY key) is eligible for
 *  the resolved route — the shared D3a gating helper (the dialog reads the
 *  same map, so emission rules and visibility rules can never drift). */
function eligible(route: string, optionKey: string): boolean {
  const list = ACE_STEP_ROUTE_ELIGIBILITY[optionKey]
  if (!list) return true
  return list === 'all' || list.includes(route)
}

/** The emit-when-set helper trio (D1b) shared by both family builders. NO arg
 *  is pre-quoted for the spawn: `spawn()` passes the args directly to the
 *  child with no shell involved, so any quote characters embedded in a value
 *  would reach the CLI verbatim (the bool parser rejects `"true"` — quotes
 *  included). Pasteable-logged command lines are the logger's job: quoteArg()
 *  there adds quotes for display only. */
interface ArgPushHelpers {
  pushFlag: (flag: string, v: unknown, ok: (x: unknown) => boolean, render: (x: unknown) => string) => void
  pushReq: (key: string, v: unknown, ok: (x: unknown) => boolean, render: (x: unknown) => string) => void
  pushSess: (key: string, v: unknown, ok: (x: unknown) => boolean, render: (x: unknown) => string) => void
}

/** Build the emit-when-set helper trio bound to `args`, with the family's
 *  session-option prefix ('ace_step.' for ACE-Step, '' for ACE Music — the
 *  prefix parameterization is the ONLY intended difference between the two
 *  families' session options). */
function makeArgHelpers(args: string[], sessPrefix: string): ArgPushHelpers {
  // numbers use != null (never truthiness — lmTopK 0 / shift 0 / repaintStart 0
  // are legitimate values), strings require a non-empty trim.
  const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
  const str = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''
  const pushFlag: ArgPushHelpers['pushFlag'] = (flag, v, ok, render) => {
    if (ok(v)) args.push(flag, render(v))
  }
  const pushReq: ArgPushHelpers['pushReq'] = (key, v, ok, render) => {
    if (ok(v)) args.push('--request-option', `${key}=${render(v)}`)
  }
  const pushSess: ArgPushHelpers['pushSess'] = (key, v, ok, render) => {
    if (ok(v)) args.push('--session-option', `${sessPrefix}${key}=${render(v)}`)
  }
  return { pushFlag, pushReq, pushSess }
}

/** The `num`/`str` predicates exported for both builders' guards. */
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const str = (v: unknown): v is string => typeof v === 'string' && v.trim() !== ''

/** True when the request's diffusionType selects the ACE Music family (the
 *  legacy `ace_step1_5` spelling ≡ `ace_step_1_5`; `ace_music` has no alt
 *  spelling). Anything else falls through to the ACE-Step builder. */
function isAceMusicFamily(diffusionType: string | null | undefined): boolean {
  return typeof diffusionType === 'string' && diffusionType.trim() === 'ace_music'
}

/**
 * Family dispatch for the audiocpp_cli argument list (plans/
 * ace-music-sampling-support.md D1 + plans/yue2-support.md D1): three-way —
 * `ace_music` → buildAceMusicArgs(), `yue2` → buildYue2Args(), anything else
 * → buildAceStepArgs() (behavior unchanged). NO arg is pre-quoted for the
 * spawn — see makeArgHelpers.
 */
export function buildAudioArgs(req: AudioGenerationRequest, paths: AudioCppPaths): string[] {
  if (isAceMusicFamily(req.diffusionType)) return buildAceMusicArgs(req, paths)
  if (typeof req.diffusionType === 'string' && req.diffusionType.trim() === 'yue2') {
    return buildYue2Args(req, paths)
  }
  return buildAceStepArgs(req, paths)
}

/**
 * Full descriptor→flag emission (plans/ace-step-sampling-support.md Phase 3):
 * direct flags + `--request-option k=v` + `--session-option ace_step.k=v`,
 * ALL route-gated via ACE_STEP_ROUTE_ELIGIBILITY and ALL emitted under the
 * UNIFORM emit-when-set rule (D1b — null/absent ⇒ omit; a set value emits
 * as-is, even equal to the sampling.json default; NO default-comparison
 * suppression anywhere, no suppress-list). Route-dependent CLI defaults
 * (cfg 7.0 extract, shift 3.0) live in the CLI, never in an app lookup (D1c).
 */
function buildAceStepArgs(req: AudioGenerationRequest, paths: AudioCppPaths): string[] {
  const s: AceStepSamplingValues = req.sampling ?? {}
  const route = aceStepRouteFor(s.task)
  const args: string[] = [
    '--task', 'gen',
    '--family', 'ace_step',
    '--task-route', route,
    '--model', paths.model,
    '--backend', paths.backend,
    '--text', req.prompt ?? ''
  ]
  // Sampling-driven `--backend` override (sampling.json `backend` descriptor):
  // 'auto' = the app-side detection already baked into paths.backend (the
  // handler resolves it via audioBackendFor on the runtime platform key);
  // 'best' = let audio.cpp auto-select (a real CLI token, emitted verbatim);
  // anything else is emitted as-is. The override REPLACES the detected token
  // in place (no duplicate --backend flag).
  const backendChoice = typeof s.backend === 'string' ? s.backend.trim() : ''
  if (backendChoice && backendChoice !== 'auto') {
    const backendIdx = args.indexOf('--backend')
    if (backendIdx >= 0) args[backendIdx + 1] = backendChoice
    else args.push('--backend', backendChoice)
  }
  // emit-when-set helpers (D1b) — the 'ace_step.' session-option prefix is the
  // only family difference (makeArgHelpers).
  const { pushFlag, pushReq, pushSess } = makeArgHelpers(args, 'ace_step.')

  // Optional lyrics (singable words) — emitted only when non-empty.
  const lyrics = req.lyrics?.trim()
  if (lyrics) args.push('--lyrics', lyrics)

  // ---------- source audio / timbre reference (virtual channel keys) ----------
  // text2music IGNORES source audio — never emit --audio even if a stale path
  // is set; other routes emit only when a path is present (the handler's
  // route validation enforces the requirement before spawn; this is the
  // emission-side gate).
  if (route !== 'text2music' && str(req.audioInputPath)) {
    args.push('--audio', req.audioInputPath as string)
  }
  if (eligible(route, 'audioReference') && str(req.audioReferencePath)) {
    pushReq('reference_audio', req.audioReferencePath, str, (x) => x as string)
  }

  // ---------- common diffusion options (all routes) ----------
  pushFlag('--num-inference-steps', s.steps, num, (x) => String(x))
  pushFlag('--guidance-scale', s.cfg, num, (x) => String(x))
  pushReq('sampler_mode', s.sampler, str, (x) => x as string)
  pushReq('shift', s.shift, num, (x) => String(x))
  pushReq('negative_prompt', s.negative, str, (x) => x as string)

  // ---------- metadata (text2music / complete) ----------
  if (eligible(route, 'bpm')) pushReq('bpm', s.bpm, num, (x) => String(x))
  if (eligible(route, 'keyscale')) pushReq('keyscale', s.keyscale, str, (x) => x as string)
  if (eligible(route, 'timeSignature')) pushReq('timesignature', s.timeSignature, str, (x) => x as string)
  if (eligible(route, 'language')) pushFlag('--language', s.language, str, (x) => x as string)

  // ---------- route-specific ----------
  if (eligible(route, 'trackName')) pushFlag('--track-name', s.trackName, str, (x) => x as string)
  if (eligible(route, 'completeTrackClasses')) {
    pushReq('complete_track_classes', s.completeTrackClasses, str, (x) => x as string)
  }
  if (eligible(route, 'repaintStart')) pushFlag('--repaint-start', s.repaintStart, num, (x) => String(x))
  if (eligible(route, 'repaintEnd')) pushFlag('--repaint-end', s.repaintEnd, num, (x) => String(x))
  if (eligible(route, 'repaintMode')) pushFlag('--repaint-mode', s.repaintMode, str, (x) => x as string)
  if (eligible(route, 'repaintStrength')) pushFlag('--repaint-strength', s.repaintStrength, num, (x) => String(x))
  if (eligible(route, 'coverStrength')) pushReq('audio_cover_strength', s.coverStrength, num, (x) => String(x))
  if (eligible(route, 'coverNoiseStrength')) pushReq('cover_noise_strength', s.coverNoiseStrength, num, (x) => String(x))

  // ---------- planner LM + planner perf (text2music / complete / lego) ----------
  if (eligible(route, 'lmTemperature')) pushReq('lm_temperature', s.lmTemperature, num, (x) => String(x))
  if (eligible(route, 'lmGuidanceScale')) pushReq('lm_guidance_scale', s.lmGuidanceScale, num, (x) => String(x))
  // lmTopK: numeric-zero guard — a resolved 0 is the DISABLED sentinel; only
  // != null explicit tests decide emission (the normalizer keeps 0 distinct
  // from null, and emit-when-set emits 0 as-is per D1b).
  if (eligible(route, 'lmTopK')) pushReq('lm_top_k', s.lmTopK, num, (x) => String(x))
  if (eligible(route, 'lmTopP')) pushReq('lm_top_p', s.lmTopP, num, (x) => String(x))
  if (eligible(route, 'lmRepetitionPenalty')) pushReq('lm_repetition_penalty', s.lmRepetitionPenalty, num, (x) => String(x))
  if (eligible(route, 'audioCodes')) pushReq('audio_codes', s.audioCodes, str, (x) => x as string)
  if (eligible(route, 'plannerPrefixBucketing') && s.plannerPrefixBucketing != null) {
    pushSess('planner_prefix_bucketing', s.plannerPrefixBucketing, (x) => x !== null && x !== 'none', (x) => (x === true ? 'true' : 'false'))
  }
  if (eligible(route, 'plannerFusedProjections')) {
    pushSess('planner_fused_projections', s.plannerFusedProjections, (x) => x != null, (x) => String(x))
  }
  if (eligible(route, 'plannerF16Decode')) pushSess('planner_f16_decode', s.plannerF16Decode, (x) => x != null, (x) => String(x))
  if (eligible(route, 'plannerIndependentCfgPrefill')) {
    pushSess('planner_independent_cfg_prefill', s.plannerIndependentCfgPrefill, (x) => x != null, (x) => String(x))
  }

  // ---------- performance / session options (all routes; uniform D1b rule) ----------
  // Weight-type guards: the runtime's tensor-storage parser rejects 'native'
  // (and the 'none' sentinel) with "unsupported tensor storage type" — omit
  // those so the CLI's own default applies (the documented native default is
  // the storage the model loads with anyway).
  // dit_attention: the runtime accepts ONLY auto | eager | flash — a 'none'
  // sentinel (the sampling.json default) is normalized to null upstream, and
  // the guard below is defense-in-depth so it can never reach the CLI.
  // perf_mode: the runtime accepts ONLY off | cuda_perf — same 'none'-sentinel
  // treatment (the CLI default 'off' applies when omitted).
  const wtOk = (x: unknown): boolean => str(x) && (x as string) !== 'native' && (x as string) !== 'none'
  const sentOk = (x: unknown): boolean => str(x) && (x as string) !== 'none'
  pushSess('weight_type', s.weightType, wtOk, (x) => x as string)
  pushSess('dit_attention', s.ditAttention, sentOk, (x) => x as string)
  pushSess('perf_mode', s.perfMode, sentOk, (x) => x as string)
  pushSess('planner_weight_type', s.plannerWeightType, wtOk, (x) => x as string)
  pushSess('text_encoder_weight_type', s.textEncoderWeightType, wtOk, (x) => x as string)
  pushSess('vae_weight_type', s.vaeWeightType, wtOk, (x) => x as string)
  pushSess('vae_tile_frames', s.vaeTileFrames, num, (x) => String(x))
  pushSess('vae_tile_overlap_frames', s.vaeTileOverlapFrames, num, (x) => String(x))
  if (s.memSaver != null) pushSess('mem_saver', s.memSaver, (x) => x != null, (x) => (x === true ? 'true' : 'false'))

  // ---------- LoRA (music-local single-adapter pick, D6) ----------
  // The handler resolves the adapter path from session.inputs.musicLora and
  // OMITS the flag when the saved path no longer exists on disk (stale-path
  // handling — never hard-fails); it hands the resolved pick over via the
  // optional `musicLora` / `musicLoraScale` request fields below. Emission
  // here is plain emit-when-set (lora_scale emits ONLY when a path emitted).
  const loraPath = req.musicLora
  const loraScale = req.musicLoraScale
  if (str(loraPath)) {
    pushSess('lora', loraPath, str, (x) => x as string)
    if (num(loraScale)) pushSess('lora_scale', loraScale, num, (x) => String(x))
  }

  // ---------- duration + seed (top-level request fields, existing v1 rule) ----------
  // Duration in seconds — a positive finite value is honored as-is; anything
  // else (null/undefined/0/negative/non-finite) emits -1, the planner-AUTO
  // sentinel confirmed in ace_step.md §Text To Music. Source-locked routes
  // ignore it per the CLI's own semantics (Risk #17 — no emission guard).
  const duration =
    typeof req.durationSeconds === 'number' && Number.isFinite(req.durationSeconds) && req.durationSeconds > 0
      ? Math.floor(req.durationSeconds)
      : -1
  args.push('--duration-seconds', String(duration))
  // Always emit a seed — the request's fixed one when valid, else a fresh
  // random value (reproducibility + UI-toggle parity, per plan Risks item 6).
  args.push(
    '--seed',
    String(
      typeof req.seed === 'number' && Number.isFinite(req.seed) && req.seed >= 0
        ? Math.floor(req.seed)
        : randomSeed()
    )
  )
  args.push('--out', paths.output)

  // ---------- route-conditional guards (defense-in-depth; the handler
  // validates first with user-facing messages) ----------
  if (route === 'repaint' && !(num(s.repaintStart) && num(s.repaintEnd))) {
    throw new Error('The repaint route requires a repaint window (start + end seconds).')
  }
  if (routeRequiresAudio(route) && !str(req.audioInputPath) && !str(s.audioCodes)) {
    throw new Error(`Route '${route}' requires a source audio file (or supplied audio codes).`)
  }
  return args
}

/**
 * ACE Music V1 Flash argument list (plans/ace-music-sampling-support.md
 * Phase 3): `--task gen --family ace_music` — NO --task-route (single task),
 * lyrics/duration/language/steps/sampler/loop_depth/stream keys/generate_score
 * go through `--request-option k=v`, session options carry NO family prefix,
 * and
 * `--mode streaming` is the only mode echo (offline is the CLI default — a
 * `--mode offline` echo would be a no-op). Uniform emit-when-set (D1b) —
 * EXCEPTIONS, never "unified":
 * - decoder_implicit_gemm guards with != null and emits BOTH `true` and
 *   `false` literally (its CLI default is TRUE, so `false` is meaningful —
 *   folding it into the emit-when-true group would silently drop the user's
 *   explicit false).
 * - duration_sec is the RAW positive float (never floored — the range starts
 *   at 0.08) and is OMITTED when unset (no `-1` auto sentinel for this family).
 * - `native` is a VALID weight type here — the ACE-Step wtOk native-rejection
 *   guard is deliberately NOT reused.
 * - bpm / keyscale / timesignature are NEVER emitted (confirmed
 *   ACE-Step-exclusive metadata — Phase 1).
 */
function buildAceMusicArgs(req: AudioGenerationRequest, paths: AudioCppPaths): string[] {
  const s: AceMusicSamplingValues = req.sampling ?? {}
  const args: string[] = [
    '--task', 'gen',
    '--family', 'ace_music',
    '--model', paths.model,
    '--backend', paths.backend,
    '--text', req.prompt ?? ''
  ]
  // Sampling-driven `--backend` override (same replace-in-place pattern as
  // the ACE-Step builder): 'auto' = the app-side detection already baked into
  // paths.backend; 'best'/explicit tokens replace the detected token in place.
  const backendChoice = typeof s.backend === 'string' ? s.backend.trim() : ''
  if (backendChoice && backendChoice !== 'auto') {
    const backendIdx = args.indexOf('--backend')
    if (backendIdx >= 0) args[backendIdx + 1] = backendChoice
    else args.push('--backend', backendChoice)
  }
  const { pushReq, pushSess } = makeArgHelpers(args, '')
  const streaming = s.mode === 'streaming'

  // ---------- request options (Quick Start order first: lyrics / duration_sec,
  // then language → num_inference_steps → sampler_mode → loop_depth → stream_*
  // → generate_score per ace_music.md's table order — cosmetic only) ----------
  const lyrics = req.lyrics?.trim()
  if (lyrics) pushReq('lyrics', lyrics, str, (x) => x as string)
  // duration_sec: RAW positive float — a floored 0.5 would become 0 and fail
  // the CLI's ≥0.08 check; OMIT when unset (the CLI default 30 applies; no
  // -1 sentinel exists for this family).
  if (num(req.durationSeconds) && (req.durationSeconds as number) > 0) {
    args.push('--request-option', `duration_sec=${String(req.durationSeconds)}`)
  }
  pushReq('language', s.language, str, (x) => x as string)
  pushReq('num_inference_steps', s.steps, num, (x) => String(x))
  pushReq('sampler_mode', s.sampler, str, (x) => x as string)
  pushReq('loop_depth', s.loopDepth, num, (x) => String(x))
  // streaming-only (defense-in-depth — the CLI ignores them in offline mode,
  // but gating keeps the logged command line honest):
  if (streaming) {
    pushReq('stream_chunk_policy', s.streamChunkPolicy, str, (x) => x as string)
    pushReq('stream_frames_per_event', s.streamFramesPerEvent, num, (x) => String(x))
  }
  // generate_score emits ONLY when true (false is the CLI default):
  if (s.generateScore === true) pushReq('generate_score', true, () => true, () => 'true')

  // ---------- mode: --mode streaming only (offline is the CLI default) ----------
  if (streaming) args.push('--mode', 'streaming')

  // ---------- session options (NO family prefix) ----------
  // Weight types: 'native' is VALID for ACE Music — only 'none'/empty omits.
  pushSess('llm_weight_type', s.llmWeightType, str, (x) => x as string)
  pushSess('dit_weight_type', s.ditWeightType, str, (x) => x as string)
  pushSess('text_encoder_weight_type', s.textEncoderWeightType, str, (x) => x as string)
  pushSess('vae_weight_type', s.vaeWeightType, str, (x) => x as string)
  // Booleans defaulting FALSE emit only when true:
  if (s.memSaver === true) pushSess('mem_saver', true, () => true, () => 'true')
  if (s.packedProjections === true) pushSess('packed_projections', true, () => true, () => 'true')
  if (s.pipelineOverlap === true) pushSess('pipeline_overlap', true, () => true, () => 'true')
  if (s.decoderDirectOutputConv === true) pushSess('decoder_direct_output_conv', true, () => true, () => 'true')
  // decoder_implicit_gemm: the inverse-default EXCEPTION — CLI default TRUE,
  // so `false` is a meaningful value. Guard != null and emit BOTH literals;
  // do NOT fold into the emit-when-true group above.
  if (s.decoderImplicitGemm != null) {
    pushSess('decoder_implicit_gemm', s.decoderImplicitGemm, (x) => x != null, (x) => (x === true ? 'true' : 'false'))
  }
  pushSess('kv_cache_alignment', s.kvCacheAlignment, num, (x) => String(x))
  pushSess('perf_mode', s.perfMode, str, (x) => x as string)
  pushSess('decoder_tile_frames', s.decoderTileFrames, num, (x) => String(x))
  // exec_plan: free-text JSON STRING emitted verbatim — one
  // --session-option exec_plan=<json> arg, NO re-quoting (the doc's shell
  // quotes exist for the SHELL only; spawn() passes args directly).
  pushSess('exec_plan', s.execPlan, str, (x) => x as string)

  // ---------- seed + output ----------
  // Always emit a seed — the request's fixed one when valid, else a fresh
  // random value (same rule as ACE-Step).
  args.push(
    '--seed',
    String(
      typeof req.seed === 'number' && Number.isFinite(req.seed) && req.seed >= 0
        ? Math.floor(req.seed)
        : randomSeed()
    )
  )
  // Streaming saves the completed result to --out — always present.
  args.push('--out', paths.output)
  return args
}

/**
 * Yue2-3B argument list (plans/yue2-support.md Phase 5):
 * `--task gen --family yue2` — NO --task-route (single task), lyrics via the
 * top-level `--lyrics` flag (optional — instrumental runs omit it; NO --text —
 * the style prompt rides `--request-option style=`), request options carry the
 * sampling knobs + ABC/semantic conditioning, session options carry the
 * `yue2.`-prefixed weight types / perf / LoRA keys. NO --threads (the CLI
 * default is a reasonable machine-aware value — the plan deliberately omits it).
 * Uniform emit-when-set (D1b) with the family's documented exceptions:
 * - `native` IS a VALID weight type (ACE Music precedent — the ACE-Step
 *   wtOk native-rejection does NOT apply; only 'none'/empty omits).
 * - `--seed` is ALWAYS emitted (the CLI default is a FIXED 1234; the value is
 *   clamped below 2^53 — the doc's [0, 2^63) range exceeds JS safe integers,
 *   so a precision-lost value must never reach the CLI).
 * - `--out` stays LAST (parity with both shipped builders).
 * - abc/abc_file are emitted ONLY when cot=melody|full (D8/Risk 7 — the
 *   handler already validated; this gate keeps the logged line honest).
 * - `--out-dir` when collectArtifacts (D9/A4 — artifactsDir override else the
 *   session output dir; the ONLY source of --out-dir, so no probe finds
 *   artifacts when it is absent).
 */
function buildYue2Args(req: AudioGenerationRequest, paths: AudioCppPaths): string[] {
  const s: Yue2SamplingValues = req.sampling ?? {}
  const args: string[] = [
    '--task', 'gen',
    '--family', 'yue2',
    '--model', paths.model,
    '--backend', paths.backend
  ]
  // Sampling-driven `--backend` override (same replace-in-place pattern as
  // both shipped builders): 'auto' = the app-side detection baked into
  // paths.backend; explicit tokens replace the detected token in place.
  const backendChoice = typeof s.backend === 'string' ? s.backend.trim() : ''
  if (backendChoice && backendChoice !== 'auto') {
    const backendIdx = args.indexOf('--backend')
    if (backendIdx >= 0) args[backendIdx + 1] = backendChoice
    else args.push('--backend', backendChoice)
  }
  const { pushReq, pushSess } = makeArgHelpers(args, 'yue2.')
  const cotMelodyOrFull = s.cot === 'melody' || s.cot === 'full'

  // Optional lyrics (primary text input — instrumental runs omit the flag).
  const lyrics = req.lyrics?.trim()
  if (lyrics) args.push('--lyrics', lyrics)

  // ---------- request options (style → sampling knobs → artifacts → ABC/
  // semantic conditioning; emission order is cosmetic — grouped per yue2.md's
  // tables: Request → Sampling → Session) ----------
  // Style: the handler maps req.prompt → sampling.style (ipc.ts), but as a
  // defensive fallback the builder also falls back to req.prompt directly —
  // the CLI REQUIRES a non-empty style, and the prompt box IS the style
  // surface in the yue2 composer (plans/yue2-support.md Phase 6).
  const style = str(s.style) ? (s.style as string) : (str(req.prompt) ? (req.prompt as string) : '')
  if (style) pushReq('style', style, str, (x) => x as string)
  pushReq('cot', s.cot, str, (x) => x as string)
  pushReq('num_inference_steps', s.steps, num, (x) => String(x))
  pushReq('guidance_scale', s.cfg, num, (x) => String(x))
  pushReq('lyrics_guidance_scale', s.lyricsGuidanceScale, num, (x) => String(x))
  // export_semantic: INDEPENDENT of collectArtifacts (A1) — controls ONLY the
  // flag; the 'none' sentinel is already null upstream.
  if (s.exportSemantic === 'true' || s.exportSemantic === 'false') {
    pushReq('export_semantic', s.exportSemantic, str, (x) => x as string)
  }
  pushReq('stop_after', s.stopAfter, str, (x) => x as string)
  // ABC + semantic sampling knobs (A7 ranges validated handler-side).
  pushReq('abc_temperature', s.abcTemperature, num, (x) => String(x))
  pushReq('abc_top_p', s.abcTopP, num, (x) => String(x))
  pushReq('abc_top_k', s.abcTopK, num, (x) => String(x))
  pushReq('abc_repetition_penalty', s.abcRepetitionPenalty, num, (x) => String(x))
  pushReq('abc_penalty_window', s.abcPenaltyWindow, num, (x) => String(x))
  pushReq('abc_min_tokens', s.abcMinTokens, num, (x) => String(x))
  pushReq('abc_max_tokens', s.abcMaxTokens, num, (x) => String(x))
  pushReq('semantic_temperature', s.semanticTemperature, num, (x) => String(x))
  pushReq('semantic_top_p', s.semanticTopP, num, (x) => String(x))
  pushReq('semantic_top_k', s.semanticTopK, num, (x) => String(x))
  pushReq('semantic_repetition_penalty', s.semanticRepetitionPenalty, num, (x) => String(x))
  pushReq('semantic_penalty_window', s.semanticPenaltyWindow, num, (x) => String(x))
  pushReq('semantic_min_tokens', s.semanticMinTokens, num, (x) => String(x))
  pushReq('semantic_max_tokens', s.semanticMaxTokens, num, (x) => String(x))
  // ABC conditioning — GATED on cot=melody|full (D8/Risk 7 — meaningless and
  // rejected with cot=off; the handler already validated, this is the
  // emission-side gate so the logged line can't drift). abc and abc_file are
  // mutually exclusive (the one-at-a-time UI + handler enforce it).
  if (cotMelodyOrFull) {
    pushReq('abc', req.abcText, str, (x) => x as string)
    pushReq('abc_file', req.abcFilePath, str, (x) => x as string)
  }
  // semantic prefix (inline OR file — A3; the handler enforces the mutual
  // exclusion + the B1 cot coupling before spawn).
  pushReq('semantic_prefix', req.semanticPrefixText, str, (x) => x as string)
  if (!str(req.semanticPrefixText)) {
    pushReq('semantic_prefix_file', req.semanticPrefixFilePath, str, (x) => x as string)
  }
  pushReq('nar_noise_file', req.narNoiseFilePath, str, (x) => x as string)

  // ---------- session options (yue2. prefix) ----------
  // Weight types: 'native' is VALID for yue2 — only 'none'/empty omits (the
  // normalizer folds 'none' → null, so a plain str guard suffices).
  pushSess('weight_type', s.weightType, str, (x) => x as string)
  pushSess('model_weight_type', s.modelWeightType, str, (x) => x as string)
  pushSess('vae_weight_type', s.vaeWeightType, str, (x) => x as string)
  // VAE component pick (D5): the descriptor value f16|f32 maps to the
  // fan-out basename yue2-vae-<x>.gguf (the file must exist in the family dir
  // beside the GGUF — the handler probes it before spawn).
  if (s.vaeGguf === 'f16' || s.vaeGguf === 'f32') {
    pushSess('vae_gguf', `yue2-vae-${s.vaeGguf}.gguf`, str, (x) => x as string)
  }
  pushSess('attention', s.attention, str, (x) => x as string)
  pushSess('perf_mode', s.perfMode, str, (x) => x as string)
  // Booleans defaulting FALSE emit only when true:
  if (s.packedProjections === true) pushSess('packed_projections', true, () => true, () => 'true')
  if (s.memSaver === true) pushSess('mem_saver', true, () => true, () => 'true')
  if (s.narPrefixCache === true) pushSess('nar_prefix_cache', true, () => true, () => 'true')
  if (s.compactKv === true) pushSess('compact_kv', true, () => true, () => 'true')
  // Integer knobs (all default null = omit):
  pushSess('kv_cache_alignment', s.kvCacheAlignment, num, (x) => String(x))
  pushSess('vae_tile_frames', s.vaeTileFrames, num, (x) => String(x))
  pushSess('attention_tile_rows', s.attentionTileRows, num, (x) => String(x))
  pushSess('model_weight_context_mb', s.modelWeightContextMb, num, (x) => String(x))
  pushSess('vae_weight_context_mb', s.vaeWeightContextMb, num, (x) => String(x))
  pushSess('ar_prefill_graph_arena_mb', s.arPrefillGraphArenaMb, num, (x) => String(x))
  pushSess('ar_decode_graph_arena_mb', s.arDecodeGraphArenaMb, num, (x) => String(x))
  pushSess('nar_graph_arena_mb', s.narGraphArenaMb, num, (x) => String(x))
  pushSess('vae_graph_arena_mb', s.vaeGraphArenaMb, num, (x) => String(x))
  pushSess('nar_window_frames', s.narWindowFrames, num, (x) => String(x))
  pushSess('nar_overlap_frames', s.narOverlapFrames, num, (x) => String(x))
  // AR/NAR LoRA (A6 — absolute paths; the handler resolves stale paths and
  // OMITS them; scales emit when finite (0 = disabled) alongside a path).
  if (str(s.arLora)) {
    pushSess('ar_lora', s.arLora, str, (x) => x as string)
    if (num(s.arLoraScale)) pushSess('ar_lora_scale', s.arLoraScale, num, (x) => String(x))
  }
  if (str(s.narLora)) {
    pushSess('nar_lora', s.narLora, str, (x) => x as string)
    if (num(s.narLoraScale)) pushSess('nar_lora_scale', s.narLoraScale, num, (x) => String(x))
  }

  // ---------- artifact collection (D9/A4): the ONLY --out-dir source ----------
  if (s.collectArtifacts === true) {
    const outDir = str(req.artifactsDir) ? (req.artifactsDir as string) : dirname(paths.output)
    mkdirSync(outDir, { recursive: true })
    args.push('--out-dir', outDir)
  }

  // ---------- seed + output ----------
  // Always emit a seed — the CLI default is a FIXED 1234, so random mode must
  // keep emitting one (the sd-cli fixed-42 precedent). yue2.md's range is
  // [0, 2^63) — EXCEEDS JS safe integers, so clamp above Number.MAX_SAFE_INTEGER
  // explicitly (never send a precision-lost integer).
  args.push(
    '--seed',
    String(
      typeof req.seed === 'number' && Number.isFinite(req.seed) && req.seed >= 0
        ? Math.floor(Math.min(req.seed, Number.MAX_SAFE_INTEGER))
        : randomSeed()
    )
  )
  args.push('--out', paths.output)
  return args
}

/** The wav output path for a run: data/output/<sessionId>/music-<ts>.wav. */
export function newMusicOutputPath(sessionId: string): string {
  const dir = join(outputDir(), sessionId)
  mkdirSync(dir, { recursive: true })
  return join(dir, `music-${Date.now()}.wav`)
}

export interface AudioGenCallbacks {
  onProgress: (step: number, totalSteps: number) => void
  onLog?: (line: string) => void
  onDone: (audioPath: string) => void
  onError: (message: string) => void
}

export interface RunningAudioGen {
  child: ChildProcess
  stopped: boolean
}

// Generation-progress lines: audio.cpp prints sampling progress in a shape
// similar to sd-cli (`N / M` step counters). Confirmed from a real run during
// the flag-verification pass; until then the regex is deliberately loose —
// a plain `N / M` pair on the line is enough to advance the indicator.
const stepRe = /(\d+)\s*\/\s*(\d+)/

export interface AudioCppService {
  generate: (
    binary: string,
    req: AudioGenerationRequest,
    paths: AudioCppPaths,
    cb: AudioGenCallbacks
  ) => RunningAudioGen
  stop: (gen: RunningAudioGen) => void
}

export function createAudioCppService(): AudioCppService {
  function generate(
    binary: string,
    req: AudioGenerationRequest,
    paths: AudioCppPaths,
    cb: AudioGenCallbacks
  ): RunningAudioGen {
    const args = buildAudioArgs(req, paths)
    // Debug aid (the sdcli.ts:601 pattern): log the complete command line so
    // audio issues can be diagnosed from the main-process console. Args
    // containing whitespace are wrapped in double quotes — except ones that
    // already start and end with a quote — so the logged line can be pasted
    // back into a shell as-is.
    const quoteArg = (a: string): string =>
      /\s/.test(a) && !(a.startsWith('"') && a.endsWith('"')) ? `"${a}"` : a
    console.log(`[audiocpp_cli] ${[binary, ...args.map(quoteArg)].join(' ')}`)
    const child = spawn(binary, args, {
      cwd: dataRoot(),
      env: { ...process.env },
      windowsHide: true
    })
    const gen: RunningAudioGen = { child, stopped: false }

    let stdoutBuf = ''
    let stderrBuf = ''
    let lastStep = -1

    const emitStep = (line: string): void => {
      const m = line.match(stepRe)
      if (m) {
        const step = Number(m[1])
        const total = Number(m[2])
        if (step !== lastStep && total > 0) {
          lastStep = step
          cb.onProgress(step, total)
        }
      }
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBuf += chunk.toString('utf-8')
      let idx: number
      while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
        const line = stdoutBuf.slice(0, idx).trim()
        stdoutBuf = stdoutBuf.slice(idx + 1)
        if (!line) continue
        cb.onLog?.(line)
        emitStep(line)
      }
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBuf += chunk.toString('utf-8')
    })

    child.on('error', (err) => {
      cb.onError(`Failed to start audiocpp_cli: ${err.message}`)
    })

    child.on('close', (code) => {
      // flush remaining stdout
      if (stdoutBuf.trim()) {
        emitStep(stdoutBuf)
        stdoutBuf = ''
      }
      if (gen.stopped) return // stop is handled by the caller
      if (code === 0) {
        if (existsSync(paths.output)) {
          cb.onDone(paths.output)
          return
        }
        cb.onError('audiocpp_cli finished but no output .wav was found.')
        return
      }
      const tail = (stderrBuf || stdoutBuf).slice(-2000).trim()
      cb.onError(`audiocpp_cli exited with code ${code}${tail ? `: ${tail}` : ''}`)
    })

    return gen
  }

  function stop(gen: RunningAudioGen): void {
    if (gen.stopped) return
    gen.stopped = true
    const kill = (): void => {
      try {
        gen.child.kill('SIGKILL')
      } catch {
        /* ignore */
      }
    }
    try {
      if (process.platform === 'win32') {
        // taskkill /T kills the whole process tree on Windows
        spawn('taskkill', ['/pid', String(gen.child.pid), '/T', '/F'], { windowsHide: true })
      } else {
        gen.child.kill('SIGTERM')
        setTimeout(() => {
          if (!gen.child.killed) kill()
        }, 3000).unref()
      }
    } catch {
      kill()
    }
  }

  return { generate, stop }
}