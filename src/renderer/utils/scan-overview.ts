import type { AppPlatform } from '../../shared/platform'
import { isDevDependency, resolveQuickFolderPath } from '../../shared/policy'
import type { DiskEntry, ScanSummaryV1 } from '../types'
import type { ReviewRequest } from './cleanup-review'
import { normalizeUiPath, pathParent } from './path'

export type ResultsView = 'overview' | 'map'

export function defaultScanPath(home: string | null, platform: AppPlatform) {
  if (platform === 'macos') return '/'
  return home?.match(/^[a-z]:[\\/]/i)?.[0] ?? home ?? ''
}

export function scanLocation(path: string) {
  if (path === '/') return 'Startup disk'
  return path
}

export function scanStatus(summary: ScanSummaryV1 | null) {
  if (summary?.fatalError) return 'failed'
  if (!summary || summary.cancelled) return 'cancelled'
  return summary.complete ? 'complete' : 'partial'
}

// This shortcut only narrows the existing Smart Clean candidates. Never infer
// eligibility from a folder's display name, age, or the space it occupies.
export function temporaryFiles(system: DiskEntry[], platform: AppPlatform, home: string | null,
  summary: ScanSummaryV1 | null, isPartial: (key: string) => boolean, findings: { path: string }[]) {
  const root = resolveQuickFolderPath(platform === 'windows' ? 'Temp' : 'Caches', home, platform)
  if (!root || !summary || summary.cancelled || summary.fatalError) return []
  const parent = normalizeUiPath(root)
  const flagged = new Set<string>()
  for (const finding of findings) {
    const path = normalizeUiPath(finding.path)
    if (path.startsWith(parent + '/')) flagged.add(path.slice(parent.length + 1).split('/')[0])
  }
  return system.filter(entry => {
    const key = normalizeUiPath(entry.path)
    return entry.sizeKB > 0 && !entry.hardlinkDuplicate && pathParent(key) === parent &&
      !isDevDependency(entry, platform) && !flagged.has(key.slice(parent.length + 1)) && !isPartial(key)
  })
}

export function temporaryReview(entries: DiskEntry[], windows: boolean): ReviewRequest {
  const title = windows ? 'Temporary files' : 'App caches'
  const why = windows ? 'Found in your temporary folder. Keep files from work still in progress.'
    : 'These are in your app cache folder. Apps may need to recreate or download them again.'
  return { source: 'overview', entries, hints: new Map(entries.map(entry => [entry.path, { title, why }])) }
}

// Keep just the visible few. A deep scan can have thousands of siblings.
export function largestEntries(entries: DiskEntry[], limit = 4) {
  const largest: DiskEntry[] = []
  for (const entry of entries) {
    if (entry.sizeKB <= 0 || entry.hardlinkDuplicate) continue
    const before = largest.findIndex(item => item.sizeKB < entry.sizeKB)
    if (before >= 0) largest.splice(before, 0, entry)
    else if (largest.length < limit) largest.push(entry)
    if (largest.length > limit) largest.pop()
  }
  return largest
}
