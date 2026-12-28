import type { ScanIssue } from './contracts'
import { isContentOnlyProtectedRoot, isCriticalPath, isProtectedAppleSystemApp, normalizePathForPlatform } from './policy'
import type { AppPlatform } from './platform'

export type Protection = { kind: 'system' | 'app' | 'personal' | 'root' | 'locked' | 'partial'; title: string; reason: string }
export type ProtectionFor = (path: string) => Protection | null

export function pathProtection(path: string, platform: AppPlatform, home: string | null): Protection | null {
  if (!isCriticalPath(path, platform, home)) return null
  const text = normalizePathForPlatform(path, platform).toLowerCase()
  if (isContentOnlyProtectedRoot(path, platform, home)) return {
    kind: 'root', title: 'Protected folder',
    reason: 'Nerion keeps this folder. Open it to review what’s inside.',
  }
  if (platform === 'macos' && /^\/dev(?:\/|$)/.test(text)) return {
    kind: 'system', title: 'System devices',
    reason: 'macOS uses this folder for devices and open files. Nerion keeps it locked.',
  }
  if (platform === 'macos' && /^\/opt\/(?:homebrew|local)(?:\/|$)/.test(text)) return {
    kind: 'system', title: 'Files used by developer tools',
    reason: 'This folder can hold installed tools and working databases. Use the app that installed them to manage these files.',
  }
  if (platform === 'macos' && /\/library\/developer\/coredevice\/devicefs(?:\/|$)/.test(text)) return {
    kind: 'system', title: 'Paired device data',
    reason: 'Apple’s developer tools use this folder to connect to paired devices. Nerion leaves it alone.',
  }
  if (platform === 'macos' && isProtectedAppleSystemApp(path)) return {
    kind: 'app', title: 'Built-in Apple app',
    reason: 'Nerion protects this app and its contents. Removing parts of it could break macOS features.',
  }
  if (home && (text === home.toLowerCase() || text.startsWith(home.toLowerCase() + (platform === 'windows' ? '\\' : '/')))) {
    return {
      kind: 'personal', title: 'Protected personal data',
      reason: 'Nerion protects this account or folder. Manage these files in the app that uses them.',
    }
  }
  if (platform === 'macos' && /^\/users\//.test(text)) return {
    kind: 'personal', title: 'Another account or shared location',
    reason: 'Nerion leaves other accounts and shared user folders alone.',
  }
  return {
    kind: 'system', title: 'Protected location',
    reason: 'Nerion keeps system folders and drives locked, even when it can scan them.',
  }
}

const locked: Protection = {
  kind: 'locked', title: 'Locked by macOS',
  reason: 'macOS protects this item, or it’s part of another drive. Nerion leaves it alone.',
}
const containsLock: Protection = {
  kind: 'locked', title: 'Contains a protected item',
  reason: 'Open the folder to review other items. Nerion can’t remove the whole folder.',
}
const partial: Protection = {
  kind: 'partial', title: 'Incomplete scan',
  reason: 'Nerion couldn’t check everything here. View the scan report and scan again before removing this folder.',
}

// Index only exceptions and their ancestors, not every scanned file. A gap
// below a parent prevents removing the whole parent, not unaffected siblings.
export function scanProtection(platform: AppPlatform, home: string | null, issues: readonly ScanIssue[],
  flags: readonly string[] = [], unknown = false): ProtectionFor {
  const directly = new Map<string, Protection>()
  const parents = new Map<string, Protection>()
  const key = (path: string) => {
    const normalized = normalizePathForPlatform(path, platform).normalize('NFC').toLowerCase()
    return platform === 'windows' ? normalized.replace(/\\/g, '/') : normalized
  }
  function add(path: string, value: Protection) {
    const name = key(path)
    directly.set(name, value)
    for (let i = name.lastIndexOf('/'); i > 0; i = name.lastIndexOf('/', i - 1)) {
      const parent = name.slice(0, i)
      if (parents.has(parent) && parents.get(parent) !== partial) break
      parents.set(parent, value === locked ? containsLock : value)
    }
  }
  for (const issue of issues) add(issue.path, partial)
  for (const file of flags) add(file, locked)
  return path => {
    const rule = pathProtection(path, platform, home)
    if (rule) return rule
    if (unknown || directly.has('/')) return partial
    if (!directly.size) return null
    const name = key(path)
    const problem = directly.get(name) ?? parents.get(name)
    if (problem) return problem
    for (let i = name.lastIndexOf('/'); i > 0; i = name.lastIndexOf('/', i - 1)) {
      const ancestor = directly.get(name.slice(0, i))
      if (ancestor) return ancestor
    }
    return null
  }
}
