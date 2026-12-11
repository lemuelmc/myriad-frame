/**
 * Myriad Frame — Electron + Vue 3 desktop front-end for sd-cli (stable-diffusion.cpp).
 * Author: Lemuel Raganas
 * License: Apache License 2.0 — permissive; allows use, modification, and distribution
 * (commercial or private) provided the license notice and copyright are preserved.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { promisify } from 'node:util'
import type { PlatformInfo, RuntimeKey } from '@shared/types'

const pExecFile = promisify(execFile)

function run(cmd: string, args: string[], timeoutMs = 8000): Promise<string> {
  return pExecFile(cmd, args, { timeout: timeoutMs, windowsHide: true }).then(
    (r) => r.stdout
  )
}

/** Windows: check NVIDIA via nvidia-smi, then WMI video controllers for AMD. */
async function detectWindowsGpu(): Promise<{ gpu: PlatformInfo['gpu']; detail?: string }> {
  // NVIDIA
  try {
    const out = await run('nvidia-smi', ['--query-gpu=name', '--format=csv,noheader'])
    const first = out.split(/\r?\n/).map((s) => s.trim()).find(Boolean)
    if (first) return { gpu: 'nvidia', detail: first }
  } catch {
    // nvidia-smi not available
  }
  // WMI video controllers
  try {
    const out = await run(
      'powershell',
      ['-NoProfile', '-Command', 'Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name'],
      15000
    )
    const names = out
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
    const nvidia = names.find((n) => /nvidia|geforce|quadro|rtx|gtx/i.test(n))
    if (nvidia) return { gpu: 'nvidia', detail: nvidia }
    const amd = names.find((n) => /amd|radeon|rx \d/i.test(n))
    if (amd) return { gpu: 'amd', detail: amd }
    if (names.length > 0) return { gpu: 'none', detail: names.join(', ') }
    return { gpu: 'unknown' }
  } catch {
    return { gpu: 'unknown' }
  }
}

/** Linux: NVIDIA via /proc/driver/nvidia, otherwise lspci for any GPU. */
async function detectLinuxGpu(): Promise<{ gpu: PlatformInfo['gpu']; detail?: string }> {
  if (existsSync('/proc/driver/nvidia/version')) {
    let detail = 'NVIDIA'
    try {
      const { readFileSync } = await import('node:fs')
      detail = readFileSync('/proc/driver/nvidia/version', 'utf-8').trim().split('\n')[0]
    } catch {
      /* ignore */
    }
    return { gpu: 'nvidia', detail }
  }
  try {
    const out = await run('lspci', [], 15000)
    const gpuLine = out
      .split(/\r?\n/)
      .find((l) => /vga|3d controller|display/i.test(l))
    if (gpuLine) {
      if (/nvidia|geforce|quadro/i.test(gpuLine)) return { gpu: 'nvidia', detail: gpuLine.trim() }
      if (/amd|radeon/i.test(gpuLine)) return { gpu: 'amd', detail: gpuLine.trim() }
      return { gpu: 'unknown', detail: gpuLine.trim() }
    }
    return { gpu: 'none' }
  } catch {
    // lspci not available; try /sys
    try {
      const { readdirSync } = await import('node:fs')
      const pci = readdirSync('/sys/bus/pci/devices')
      for (const d of pci) {
        try {
          const { readFileSync } = await import('node:fs')
          const cls = readFileSync(`/sys/bus/pci/devices/${d}/class`, 'utf-8').trim()
          if (cls.startsWith('0x03')) return { gpu: 'unknown', detail: d }
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore */
    }
    return { gpu: 'none' }
  }
}

export function runtimeKeyFor(os: PlatformInfo['os'], gpu: PlatformInfo['gpu']): RuntimeKey {
  switch (os) {
    case 'win32':
      if (gpu === 'nvidia') return 'windows_cuda12'
      if (gpu === 'amd') return 'windows_vulkan'
      return 'windows_cpu'
    case 'darwin':
      return 'macos_silicon'
    case 'linux':
      if (gpu === 'nvidia' || gpu === 'amd') return 'linux_vulkan'
      return 'linux_cpu'
  }
}

/**
 * LLM runtime platform key (llama.cpp build vocabulary — separate from the
 * sd-cli `runtimeKeyFor` above; the two key sets differ). Mirrors the
 * sd-cli mapping where the vocabularies overlap (AMD on Windows → Vulkan,
 * consistent with `runtimeKeyFor`; the `windows_x64_rocm` LLM key stays
 * available for a future setting). Returns undefined when the platform has
 * no LLM runtime — the Enhance feature reports that non-fatally.
 */
export function llmRuntimeKeyFor(
  os: PlatformInfo['os'],
  gpu: PlatformInfo['gpu'],
  arch: string
): string | undefined {
  switch (os) {
    case 'win32':
      if (arch === 'arm64') return gpu === 'nvidia' || gpu === 'amd' ? 'windows_arm64_vulkan' : 'windows_arm64_cpu'
      if (gpu === 'nvidia') return 'windows_x64_cuda12'
      if (gpu === 'amd') return 'windows_x64_vulkan'
      return 'windows_x64_cpu'
    case 'darwin':
      return arch === 'arm64' ? 'macos_silicon' : 'macos_intel'
    case 'linux':
      if (arch === 'arm64') {
        return gpu === 'nvidia' || gpu === 'amd' ? 'ubuntu_arm64_vulkan' : 'ubuntu_arm64_cpu'
      }
      if (gpu === 'nvidia') return 'ubuntu_x64_cuda12'
      if (gpu === 'amd') return 'ubuntu_x64_rocm'
      return 'ubuntu_x64_cpu'
  }
}

/**
 * audio.cpp runtime platform key (audio.cpp build vocabulary — separate from
 * both the sd-cli `runtimeKey` and the llama.cpp key sets; the three key sets
 * differ). Mirrors the sd-cli mapping where the vocabularies overlap (AMD on
 * Windows/Linux → Vulkan, consistent with `runtimeKeyFor`). CUDA variant
 * choice: `windows_cuda13` is preferred when the detected driver supports it,
 * else `windows_cuda12` (both are real binary builds; a `_dep` cudart
 * companion key rides alongside either — see audio-runtime.ts). Linux has no
 * published CUDA build (the cuda13/cuda12 keys are Windows-only), so nvidia on
 * Linux maps to `linux_vulkan`. Returns undefined when the platform has no
 * audio.cpp runtime — the music feature reports that non-fatally.
 */
export function audioRuntimeKeyFor(
  os: PlatformInfo['os'],
  gpu: PlatformInfo['gpu'],
  arch: string,
  cudaVersion?: 'cuda13' | 'cuda12'
): string | undefined {
  switch (os) {
    case 'win32':
      if (arch === 'arm64') return undefined
      if (gpu === 'nvidia') return cudaVersion === 'cuda12' ? 'windows_cuda12' : 'windows_cuda13'
      if (gpu === 'amd') return 'windows_vulkan'
      return 'windows_cpu'
    case 'darwin':
      return arch === 'arm64' ? 'macos_arm' : 'macos_cpu'
    case 'linux':
      if (arch === 'arm64') return undefined
      if (gpu === 'nvidia' || gpu === 'amd') return 'linux_vulkan'
      return 'linux_cpu'
  }
}

export async function detectPlatform(): Promise<PlatformInfo> {
  const os: PlatformInfo['os'] =
    process.platform === 'win32' || process.platform === 'darwin' || process.platform === 'linux'
      ? process.platform
      : 'linux'
  let gpu: PlatformInfo['gpu'] = 'unknown'
  let detail: string | undefined

  if (os === 'win32') {
    const r = await detectWindowsGpu()
    gpu = r.gpu
    detail = r.detail
  } else if (os === 'darwin') {
    gpu = 'unknown' // treated as silicon
    detail = 'Apple Silicon'
  } else if (os === 'linux') {
    const r = await detectLinuxGpu()
    gpu = r.gpu
    detail = r.detail
  }

  const runtimeKey = runtimeKeyFor(os, gpu)
  const llmRuntimeKey = llmRuntimeKeyFor(os, gpu, process.arch)
  // v1: no driver-version detection here (detectWindowsGpu only detects the
  // vendor), so nvidia Windows defaults to the cuda13 build — the newest
  // published line. A future driver probe can pass cudaVersion='cuda12'.
  const audioRuntimeKey = audioRuntimeKeyFor(os, gpu, process.arch)
  return { os, gpu, gpuDetail: detail, runtimeKey, llmRuntimeKey, audioRuntimeKey }
}
