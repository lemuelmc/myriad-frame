/**
 * Myriad Frame — Electron + Vue 3 desktop front-end for sd-cli (stable-diffusion.cpp).
 * Author: Lemuel Raganas
 * License: Apache License 2.0 — permissive; allows use, modification, and distribution
 * (commercial or private) provided the license notice and copyright are preserved.
 */

import { spawn } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync
} from 'node:fs'
import { basename, join } from 'node:path'
import extractZip from 'extract-zip'
import { loadFfmpegConfig } from './config'
import { dataRoot } from './data'
import { downloadFile } from './download'
import { createSettingsService } from './settings'

/**
 * ffmpeg bundling + AVI → MP4 conversion (plans/ffmpeg-video-conversion.md).
 *
 * The bundled sd-cli runtime has no ffmpeg muxer, so vid_gen runs emit
 * Motion-JPEG `.avi` files that Chromium cannot play inline. This service:
 * - downloads a per-OS static `ffmpeg` build at launch (init pipeline) into
 *   `data/bin/ffmpeg/` — downloaded once per machine, NOT shipped in the
 *   installer; `ensureFfmpeg()` doubles as the lazy fallback in the
 *   conversion path for users whose launch download failed.
 * - re-encodes generated `.avi` clips to H.264 `.mp4` via `convertToMp4()`
 *   so the chat panel can play them inline.
 */

/** data/bin/ffmpeg — the live ffmpeg install dir (survives app updates). */
export function ffmpegRoot(): string {
  return join(dataRoot(), 'bin', 'ffmpeg')
}

/** Find the ffmpeg binary inside ffmpegRoot(). */
export function findFfmpegBinary(): string | undefined {
  const root = ffmpegRoot()
  if (!existsSync(root)) return undefined
  const candidates = process.platform === 'win32' ? ['ffmpeg.exe'] : ['ffmpeg']
  for (const name of candidates) {
    const p = join(root, name)
    if (existsSync(p)) return p
  }
  return undefined
}

/** data/tmp/ffmpeg — staged download + extraction dir (wiped each launch). */
function tmpRoot(): string {
  return join(dataRoot(), 'tmp', 'ffmpeg')
}

/**
 * Resolve the platform key for the ffmpeg config: `<platform>_<arch>` first
 * (e.g. `macos_arm64`), then the generic platform key (`macos`). Returns
 * undefined when neither key exists (unknown platform).
 *
 * `process.platform` yields Node names ('win32' | 'darwin' | 'linux') while
 * the config keys use the human names ('windows' | 'macos' | 'linux') —
 * mapped here so the lookup actually matches `configurations/ffmpeg.json`.
 */
function platformKey(): string | undefined {
  const cfg = loadFfmpegConfig()
  const os =
    process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : process.platform === 'linux' ? 'linux' : undefined
  if (!os) return undefined
  const arch = process.arch // 'x64' | 'arm64' | ...
  const specific = `${os}_${arch}`
  if (cfg.platforms[specific]) return specific
  if (cfg.platforms[os]) return os
  return undefined
}

/**
 * Recursively search `dir` for the ffmpeg binary (the gyan.dev zip nests a
 * versioned folder like `ffmpeg-7.x-essentials_build/bin/ffmpeg.exe`).
 */
function findBinaryIn(dir: string): string | undefined {
  const candidates = process.platform === 'win32' ? ['ffmpeg.exe'] : ['ffmpeg']
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return undefined
  }
  for (const name of candidates) {
    const p = join(dir, name)
    if (existsSync(p) && statSync(p).isFile()) return p
  }
  for (const entry of entries) {
    const sub = join(dir, entry)
    if (!statSync(sub).isDirectory()) continue
    const found = findBinaryIn(sub)
    if (found) return found
  }
  return undefined
}

/** Extract `archive` (zip or tar.xz) into `destDir`. */
async function extractArchive(archive: string, kind: 'zip' | 'tar.xz', destDir: string): Promise<void> {
  if (kind === 'zip') {
    await extractZip(archive, { dir: destDir })
    return
  }
  // tar.xz — Node has no built-in xz support, so shell out to `tar -xf`
  // (macOS ships bsdtar, Linux ships GNU tar; Windows never hits this path
  // because its archive is a zip).
  await new Promise<void>((resolve, reject) => {
    const child = spawn('tar', ['-xf', archive, '-C', destDir], {
      windowsHide: true
    })
    let stderr = ''
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf-8')
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`tar extraction failed (exit ${code}): ${stderr.slice(-500).trim()}`))
    })
  })
}

/**
 * Ensure the ffmpeg binary is installed at `ffmpegRoot()/ffmpeg(.exe)`.
 * Returns the binary path. Downloads + extracts when missing (staged into
 * `data/tmp/ffmpeg/` with `fresh: true`); a module-level in-flight promise
 * dedupes concurrent callers (the init pipeline and a first conversion can
 * race) so the archive is never downloaded twice.
 */
export async function ensureFfmpeg(
  onProgress?: (downloadedBytes: number, totalBytes: number) => void
): Promise<string> {
  const existing = findFfmpegBinary()
  if (existing) return existing

  if (!inflight) {
    inflight = installFfmpeg(onProgress).finally(() => {
      inflight = undefined
    })
  }
  return inflight
}

let inflight: Promise<string> | undefined

async function installFfmpeg(
  onProgress?: (downloadedBytes: number, totalBytes: number) => void
): Promise<string> {
  const key = platformKey()
  if (!key) throw new Error(`No ffmpeg download configured for platform ${process.platform}`)
  const entry = loadFfmpegConfig().platforms[key]
  if (!entry.url) throw new Error(`No ffmpeg build published for ${key} (empty url)`)

  const root = ffmpegRoot()
  const tmp = tmpRoot()
  const archivePath = join(tmp, `ffmpeg-${key}.${entry.archive === 'zip' ? 'zip' : 'tar.xz'}`)

  // 1. Download the static build into the staged tmp dir (fresh: the launch
  //    wipe already cleaned it, but a lazy retry after a failed extraction
  //    must never resume a stale partial).
  mkdirSync(tmp, { recursive: true })
  await downloadFile(entry.url, archivePath, {
    fresh: true,
    onProgress: (downloadedBytes, totalBytes) => onProgress?.(downloadedBytes, totalBytes)
  })

  // 2. Extract into a clean per-attempt dir (a kill mid-extraction cannot
  //    leave a partial tree behind — the next attempt starts over).
  const extractDir = join(tmp, `extract-${Date.now()}`)
  mkdirSync(extractDir, { recursive: true })
  try {
    await extractArchive(archivePath, entry.archive, extractDir)

    // 3. Locate the binary (mirrors nest a versioned folder) and move it to
    //    its live location.
    const found = findBinaryIn(extractDir)
    if (!found) {
      throw new Error(`ffmpeg extracted but binary not found in ${extractDir}`)
    }
    mkdirSync(root, { recursive: true })
    const dest = join(root, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')
    rmSync(dest, { force: true })
    renameSync(found, dest)

    // 4. POSIX: make it executable. macOS: best-effort quarantine removal so
    //    Gatekeeper does not block the first spawn (ignore failure).
    if (process.platform !== 'win32') {
      chmodSync(dest, 0o755)
      if (process.platform === 'darwin') {
        try {
          spawn('xattr', ['-d', 'com.apple.quarantine', dest], { windowsHide: true })
        } catch {
          /* best-effort */
        }
      }
    }
  } finally {
    // 5. Cleanup: the extraction dir and the staged archive are always
    //    removed, even when extraction failed (the next attempt re-downloads).
    rmSync(extractDir, { recursive: true, force: true })
    rmSync(archivePath, { force: true })
  }

  const binary = findFfmpegBinary()
  if (!binary) throw new Error(`ffmpeg install finished but binary not found in ${root}`)
  return binary
}

/**
 * Re-encode a Motion-JPEG `.avi` clip to H.264 `.mp4` so Chromium can play it
 * inline in a `<video>` element. ALWAYS re-encodes — not a stream-copy remux:
 * Chromium cannot decode MJPEG, so a lossless `-c:v copy` would produce an
 * `.mp4` it can demux but not play. `yuv420p` is required for Chromium decode
 * and `+faststart` moves the moov atom to the front so playback starts
 * immediately. The vid_gen clips are short (seconds), so the encode is
 * near-instant. All three configured mirrors ship libx264.
 *
 * Never deletes the source; the caller decides (keeps the failure path
 * simple and testable). Returns the `.mp4` path.
 */
export async function convertToMp4(input: string): Promise<string> {
  const binary = await ensureFfmpeg()
  const output = input.slice(0, input.length - 4) + '.mp4'

  // Debug aid (Settings → Application → Debug): log the full command line so
  // ffmpeg conversion issues can be diagnosed from the main-process console.
  if (createSettingsService().get().debug) {
    const quoteArg = (a: string): string =>
      /\s/.test(a) && !(a.startsWith('"') && a.endsWith('"')) ? `"${a}"` : a
    console.log(`[ffmpeg] ${[binary, ...[
      '-y', '-i', input, '-c:v', 'libx264', '-preset', 'veryfast',
      '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', output
    ].map(quoteArg)].join(' ')}`)
  }

  await new Promise<void>((resolve, reject) => {
    const child = spawn(
      binary,
      [
        '-y',
        '-i', input,
        '-c:v', 'libx264',
        '-preset', 'veryfast',
        '-crf', '18',
        '-pix_fmt', 'yuv420p',
        '-movflags', '+faststart',
        output
      ],
      { windowsHide: true }
    )
    let stderr = ''
    child.stderr?.on('data', (chunk: Buffer) => {
      // Keep only the tail — ffmpeg's progress spam would grow unbounded.
      stderr = (stderr + chunk.toString('utf-8')).slice(-4000)
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`ffmpeg conversion failed (exit ${code}): ${stderr.slice(-500).trim()}`))
    })
  })
  return output
}

/**
 * Extract a video into numbered PNG frames using the bundled ffmpeg.
 * Frames are written to `framesDir/%06d.png` in source order.
 * Without `fps`, `-fps_mode passthrough` preserves the source frame rate
 * (no duplication / dropping). With `fps` set, `-vf fps=<n>` pins the
 * extraction rate instead (VACE control-video extraction: the guide's V2V
 * examples extract at 8 fps).
 */
export async function extractFrames(videoPath: string, framesDir: string, options?: { fps?: number }): Promise<void> {
  const binary = await ensureFfmpeg()
  mkdirSync(framesDir, { recursive: true })
  const fpsArgs = options?.fps != null && Number.isFinite(options.fps) && options.fps > 0
    ? ['-vf', `fps=${options.fps}`]
    : ['-fps_mode', 'passthrough']
  // Debug aid (same pattern as convertToMp4)
  if (createSettingsService().get().debug) {
    const quoteArg = (a: string): string =>
      /\s/.test(a) && !(a.startsWith('"') && a.endsWith('"')) ? `"${a}"` : a
    console.log(`[ffmpeg] ${[binary, ...[
      '-i', videoPath, ...fpsArgs, join(framesDir, '%06d.png')
    ].map(quoteArg)].join(' ')}`)
  }
  await new Promise<void>((resolve, reject) => {
    const child = spawn(binary, [
      '-i', videoPath,
      ...fpsArgs,
      join(framesDir, '%06d.png')
    ], { windowsHide: true })
    let stderr = ''
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-4000)
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`ffmpeg frame extraction failed (exit ${code}): ${stderr.slice(-500).trim()}`))
    })
  })
}

/** Supported audio conversion targets (plans/save-audio-as-format.md). */
export type AudioFormat = 'mp3' | 'flac' | 'ogg' | 'm4a'

/** Vorbis quality ladder: kbps → -q:a (the conventional VBR mapping). */
const VORBIS_Q: Record<number, number> = { 128: 5, 192: 6, 256: 7, 320: 8 }

/** File extension per format (the `.wav` suffix is REPLACED by this). */
const FORMAT_EXT: Record<AudioFormat, string> = {
  mp3: '.mp3',
  flac: '.flac',
  ogg: '.ogg',
  m4a: '.m4a'
}

 /**
 * Extract a single frame from a video as PNG using the bundled ffmpeg.
 * `-ss` before `-i` is fast-seek (lands on nearest decodable frame — fine
 * for a UI preview); `-frames:v 1` grabs one frame only. `-y` since the
 * output path is fresh. Mirrors the extractFrames() spawn/stderr-tail
 * pattern.
 *
 * Seek clamping: the requested time can land PAST the last decodable
 * frame — the container `Duration:` (e.g. 2.0625s at 16 fps) extends
 * ~1/fps beyond the last frame's timestamp (2.00s), and the dialog's
 * `currentTime` can sit at/above the duration. ffmpeg treats a seek past
 * the last frame as a no-op success: exit 0, `frame= 0`, no output file
 * written (verified against the bundled build). So probe the source
 * first and clamp to `duration - 1/fps` (or `duration - 0.001` when fps
 * is unknown), keeping the seek inside the decodable range. As defense
 * in depth, an exit-0 close with a missing/0-byte output now rejects
 * instead of resolving.
 */
 export async function extractFrameAt(videoPath: string, timeSeconds: number, outPath: string): Promise<void> {
   const binary = await ensureFfmpeg()
   let seek = timeSeconds
   try {
     const { durationSec, fps } = await probeVideoMeta(videoPath)
     if (Number.isFinite(durationSec) && durationSec > 0) {
       const margin = fps && fps > 0 ? 1 / fps : 0.001
       seek = Math.max(0, Math.min(seek, durationSec - margin))
     }
   } catch {
     // Probe failure: keep the caller's time and rely on the output
     // verification below (the IPC handler guards the source path).
   }
   // 3 decimals: preserves the caller's precision instead of rounding a
   // near-end seek upward past the last frame (the original toFixed(1)
   // bug: 2.06 -> 2.1 on a 2.06s clip).
   const seekArg = seek.toFixed(3)
   // Debug aid (same pattern as convertToMp4)
   if (createSettingsService().get().debug) {
     const quoteArg = (a: string): string =>
       /\s/.test(a) && !(a.startsWith('"') && a.endsWith('"')) ? `"${a}"` : a
     console.log(`[ffmpeg] ${[binary, ...[
       '-y', '-ss', seekArg, '-i', videoPath, '-frames:v', '1', outPath
     ].map(quoteArg)].join(' ')}`)
   }
   await new Promise<void>((resolve, reject) => {
     // For single-frame extraction from H.264, using -ss before -i is the
     // standard fast-seek approach (lands on the nearest decodable frame).
     const child = spawn(binary, [
       '-y',
       '-ss', seekArg,
       '-i', videoPath,
       '-frames:v', '1',
       outPath
     ], { windowsHide: true })
     let stderr = ''
     child.stderr?.on('data', (chunk: Buffer) => {
       stderr = (stderr + chunk.toString('utf8')).slice(-4000)
     })
     child.on('error', reject)
     child.on('close', (code) => {
       if (code !== 0) {
         reject(new Error(`ffmpeg frame extraction failed (exit ${code}): ${stderr.slice(-500).trim()}`))
         return
       }
       // ffmpeg exits 0 with `frame= 0` and no output file when the seek
       // lands past the last decodable frame — surface that as a failure
       // instead of letting the caller report a phantom success.
       if (!existsSync(outPath) || statSync(outPath).size === 0) {
         reject(new Error(`ffmpeg frame extraction produced no output (seek ${seekArg}s) — request a time before the end of the video`))
         return
       }
       resolve()
     })
   })
 }

/**
 * Parse the `Duration: 00:00:05.00` line from `ffmpeg -i` stderr (stable
 * ffmpeg format). Shared by the video and audio probes so the two parsers
 * cannot drift.
 */
function parseDurationSec(stderr: string): number {
  const durMatch = stderr.match(/Duration:\s*(\d+):(\d+):(\d+\.?\d*)/)
  if (!durMatch) {
    throw new Error(`Could not parse duration from ffmpeg stderr: ${stderr.slice(-300).trim()}`)
  }
  const hours = parseInt(durMatch[1], 10)
  const minutes = parseInt(durMatch[2], 10)
  const seconds = parseFloat(durMatch[3])
  return hours * 3600 + minutes * 60 + seconds
}

/**
 * Probe video metadata (duration + optional fps) using `ffmpeg -i`.
 * Parses the `Duration: 00:00:05.00` and the `25 fps` / `25 tbr` stream
 * line from stderr — both are stable ffmpeg formats. Returns `{ durationSec, fps? }`.
 */
export async function probeVideoMeta(videoPath: string): Promise<{ durationSec: number; fps?: number }> {
  const binary = await ensureFfmpeg()
  if (createSettingsService().get().debug) {
    const quoteArg = (a: string): string =>
      /\s/.test(a) && !(a.startsWith('"') && a.endsWith('"')) ? `"${a}"` : a
    console.log(`[ffmpeg] ${[binary, ...['-i', videoPath].map(quoteArg)].join(' ')}`)
  }
  return new Promise((resolve, reject) => {
    const child = spawn(binary, ['-i', videoPath], { windowsHide: true })
    let stderr = ''
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-4000)
    })
    child.on('error', reject)
    child.on('close', () => {
      try {
        // ffmpeg -i exits 1 (no output specified) — that's expected; parse stderr.
        const durationSec = parseDurationSec(stderr)
        // fps is optional — look for `25 fps` or `25 tbr` in the stream line.
        const fpsMatch = stderr.match(/(\d+(?:\.\d+)?)\s+(?:fps|tbr)/)
        const fps = fpsMatch ? parseFloat(fpsMatch[1]) : undefined
        resolve({ durationSec, fps })
      } catch (err) {
        reject(err)
      }
    })
  })
}

/**
 * Probe audio metadata (duration only) using `ffmpeg -i`. A WAV prints the
 * same `Duration:` line as a video, so the shared `parseDurationSec` applies.
 * Used by the Wan2.2 S2V audio-duration → frames suggestion.
 */
export async function probeAudioMeta(audioPath: string): Promise<{ durationSec: number }> {
  const binary = await ensureFfmpeg()
  if (createSettingsService().get().debug) {
    const quoteArg = (a: string): string =>
      /\s/.test(a) && !(a.startsWith('"') && a.endsWith('"')) ? `"${a}"` : a
    console.log(`[ffmpeg] ${[binary, ...['-i', audioPath].map(quoteArg)].join(' ')}`)
  }
  return new Promise((resolve, reject) => {
    const child = spawn(binary, ['-i', audioPath], { windowsHide: true })
    let stderr = ''
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-4000)
    })
    child.on('error', reject)
    child.on('close', () => {
      try {
        resolve({ durationSec: parseDurationSec(stderr) })
      } catch (err) {
        reject(err)
      }
    })
  })
}

/**
 * Extract a downscaled JPEG preview frame at time `t` as a data URL (for
 * the avi scrub preview). `-vf scale=480:-2` keeps the JPEG small so
 * rapid slider moves stay cheap. Returns a `data:image/jpeg;base64,…` URL.
 */
export async function extractFramePreview(videoPath: string, timeSeconds: number): Promise<string> {
  const binary = await ensureFfmpeg()
  if (createSettingsService().get().debug) {
    const quoteArg = (a: string): string =>
      /\s/.test(a) && !(a.startsWith('"') && a.endsWith('"')) ? `"${a}"` : a
    console.log(`[ffmpeg] ${[binary, ...[
      '-ss', timeSeconds.toFixed(3), '-i', videoPath, '-frames:v', '1', '-vf', 'scale=480:-2', '-f', 'image2', '-'
    ].map(quoteArg)].join(' ')}`)
  }
  return new Promise((resolve, reject) => {
    const child = spawn(binary, [
      '-ss', timeSeconds.toFixed(3),
      '-i', videoPath,
      '-frames:v', '1',
      '-vf', 'scale=480:-2',
      '-f', 'image2',
      '-'
    ], { windowsHide: true })
    let stdoutBuf = Buffer.alloc(0)
    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBuf = Buffer.concat([stdoutBuf, chunk])
    })
    let stderr = ''
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-4000)
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0 && stdoutBuf.length > 0) {
        const b64 = stdoutBuf.toString('base64')
        resolve(`data:image/jpeg;base64,${b64}`)
      } else {
        reject(new Error(`ffmpeg preview extraction failed (exit ${code}): ${stderr.slice(-500).trim()}`))
      }
    })
  })
}

/**
 * Convert a generated `.wav` to MP3 / FLAC / OGG / M4A with the bundled
 * ffmpeg (plans/save-audio-as-format.md). The converted file is written
 * NEXT TO the source (same directory, `.wav` extension replaced) unless
 * `outputDir` is given — then it lands in that folder under the same
 * base name. The source is never deleted. Never overwrites: when the
 * target already exists a `-1`, `-2`, … suffix is appended first, so the
 * output path is always fresh (`-y` is belt-and-suspenders, mirroring
 * convertToMp4).
 *
 * `bitrateKbps` applies to the lossy formats only (MP3 `-b:a`, M4A
 * `-b:a` + `+faststart`, OGG mapped to `-q:a`); FLAC ignores it.
 * Returns the converted file path; rejects with the ffmpeg stderr tail.
 */
export async function convertAudio(
  input: string,
  format: AudioFormat,
  bitrateKbps?: number,
  outputDir?: string
): Promise<string> {
  if (!input.toLowerCase().endsWith('.wav')) {
    throw new Error(`convertAudio: only .wav input is supported (got ${input})`)
  }
  // Output path: replace the .wav extension — same directory as the source,
  // or the user-chosen outputDir when provided.
  const srcName = basename(input)
  const name = srcName.slice(0, srcName.length - 4)
  const ext = FORMAT_EXT[format]
  const dir =
    outputDir && outputDir.trim() !== ''
      ? outputDir
      : input.slice(0, input.length - srcName.length - 1) || '.'
  let output = join(dir, name + ext)
  // Collision: never overwrite — append -1, -2, … until fresh.
  let n = 1
  while (existsSync(output)) {
    output = join(dir, `${name}-${n}${ext}`)
    n += 1
  }

  const binary = await ensureFfmpeg()
  const codecArgs: string[] =
    format === 'mp3'
      ? ['-c:a', 'libmp3lame', '-b:a', `${bitrateKbps ?? 192}k`]
      : format === 'm4a'
        ? ['-c:a', 'aac', '-b:a', `${bitrateKbps ?? 192}k`, '-movflags', '+faststart']
        : format === 'ogg'
          ? ['-c:a', 'libvorbis', '-q:a', String(VORBIS_Q[bitrateKbps ?? 192] ?? 6)]
          : ['-c:a', 'flac']

  await new Promise<void>((resolve, reject) => {
    const args = ['-y', '-i', input, ...codecArgs, output]
    // Debug aid (same pattern as convertToMp4): log the full command line.
    if (createSettingsService().get().debug) {
      const quoteArg = (a: string): string =>
        /\s/.test(a) && !(a.startsWith('"') && a.endsWith('"')) ? `"${a}"` : a
      console.log(`[ffmpeg] ${[binary, ...args.map(quoteArg)].join(' ')}`)
    }
    const child = spawn(binary, args, { windowsHide: true })
    let stderr = ''
    child.stderr?.on('data', (chunk: Buffer) => {
      // Keep only the tail — ffmpeg's progress spam would grow unbounded.
      stderr = (stderr + chunk.toString('utf-8')).slice(-4000)
    })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`ffmpeg audio conversion failed (exit ${code}): ${stderr.slice(-500).trim()}`))
    })
  })
  return output
}

