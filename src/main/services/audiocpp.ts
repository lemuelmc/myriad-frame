/**
 * Myriad Frame — Electron + Vue 3 desktop front-end for sd-cli (stable-diffusion.cpp).
 * Author: Lemuel Raganas
 * License: Apache License 2.0 — permissive; allows use, modification, and distribution
 * (commercial or private) provided the license notice and copyright are preserved.
 */

import { ChildProcess, spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { AudioGenerationRequest } from '@shared/types'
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
 * Build the audiocpp_cli argument list. The prompt / lyrics are quoted the
 * same way sdcli.ts's quotePrompt does (the logged command line must be
 * pasteable into a shell).
 */
export function buildAudioArgs(req: AudioGenerationRequest, paths: AudioCppPaths): string[] {
  const quotePrompt = (s: string): string => `"${s.replace(/(["\\$`])/g, '\\$1')}"`
  const args: string[] = [
    '--task', 'gen',
    '--family', 'ace_step',
    '--task-route', 'text2music',
    '--model', paths.model,
    '--backend', paths.backend,
    '--text', quotePrompt(req.prompt ?? '')
  ]
  // Optional lyrics (singable words) — emitted only when non-empty.
  const lyrics = req.lyrics?.trim()
  if (lyrics) args.push('--lyrics', quotePrompt(lyrics))
  // Duration in seconds — a positive finite value is honored as-is; anything
  // else (null/undefined/0/negative/non-finite) emits -1, the planner-AUTO
  // sentinel confirmed in ace_step.md §Text To Music.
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