import { execFile } from 'node:child_process'
import { lstat, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { cacheApps, type AppActivity, type CacheActivity, type CacheApp } from '../shared/cache-activity'

const execute = promisify(execFile)
const limits = { timeout: 1200, maxBuffer: 16384, encoding: 'utf8' as const }

export function parseAppUse(output: string, bundle: string): number | null {
  const id = /^kMDItemCFBundleIdentifier\s*=\s*"([^"]+)"\s*$/m.exec(output)?.[1]
  const date = /^kMDItemLastUsedDate\s*=\s*(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) ([+-]\d\d)(\d\d)\s*$/m.exec(output)
  if (id !== bundle || !date) return null
  const seconds = Date.parse(date[1] + 'T' + date[2] + date[3] + ':' + date[4]) / 1000
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : null
}

export function parseRunning(value: string): boolean | null {
  const line = value.trim()
  return !line ? false : line.startsWith('ASN:') ? true : null
}

export async function appRunning(key: CacheApp): Promise<boolean | null> {
  try {
    const result = await execute('/usr/bin/lsappinfo', ['find', 'bundleID=' + cacheApps[key].id], limits)
    return result.stderr.trim() ? null : parseRunning(result.stdout)
  } catch { return null }
}

async function activityFor(key: CacheApp): Promise<AppActivity> {
  const { id, names } = cacheApps[key]
  const running = await appRunning(key)
  let lastUsed: number | null = null
  for (const base of ['/Applications', join(homedir(), 'Applications')]) {
    for (const name of names) {
      const app = join(base, name + '.app')
      try {
        if (!(await lstat(app)).isDirectory()) continue
        const result = await execute('/usr/bin/mdls', ['-name', 'kMDItemCFBundleIdentifier', '-name', 'kMDItemLastUsedDate', app], limits)
        const used = parseAppUse(result.stdout, id)
        if (used !== null) lastUsed = Math.max(lastUsed ?? 0, used)
      } catch { /* The app may be outside standard locations or unindexed. */ }
    }
  }
  return { running, lastUsed }
}

export function isDerivedFolder(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 255 && /^[^./\\\x00-\x1f][^/\\\x00-\x1f]*-[a-z]{28}$/.test(value)
}

async function workspaceFor(folder: string): Promise<string | null> {
  // Xcode's metadata is the link. Never guess a checkout from the display name
  // or open the destination from the plist. Only match it against scanned rows.
  const file = join(homedir(), 'Library/Developer/Xcode/DerivedData', folder, 'info.plist')
  try {
    const stats = await lstat(file)
    if (!stats.isFile() || stats.size > 128 * 1024 || await realpath(file) !== file) return null
    const { stdout } = await execute('/usr/bin/plutil', ['-extract', 'WorkspacePath', 'raw', '-o', '-', file], limits)
    const target = stdout.trim()
    return /^\/[^\0\r\n]+\.(xcworkspace|xcodeproj)$/.test(target) && !target.split('/').some(p => p === '..' || p === '.')
      ? target : null
  } catch { return null }
}

export async function readCacheActivity(value: unknown): Promise<CacheActivity> {
  const result: CacheActivity = { apps: {}, workspaces: [] }
  if (process.platform !== 'darwin' || !value || typeof value !== 'object') return result
  const { apps, derived } = value as Record<string, unknown>
  if (!Array.isArray(apps) || !Array.isArray(derived)) return result
  const tasks: (() => Promise<void>)[] = []
  for (const key of Object.keys(cacheApps) as CacheApp[]) {
    if (apps.slice(0, 12).includes(key)) tasks.push(async () => { result.apps[key] = await activityFor(key) })
  }
  for (const folder of new Set(derived.slice(0, 48).filter(isDerivedFolder))) {
    tasks.push(async () => {
      const path = await workspaceFor(folder)
      if (path) result.workspaces.push({ folder, path })
    })
  }
  const deadline = Date.now() + 4000
  async function worker() {
    while (tasks.length && Date.now() < deadline) await tasks.shift()!()
  }
  await Promise.all([worker(), worker()])
  return result
}
