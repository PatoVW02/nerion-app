import { inDownloads } from '../../shared/downloads'
import type { AppPlatform } from '../../shared/platform'
import { resolveQuickFolderPath, isAppleMetadata, isCriticalPath, isDevDependency } from '../../shared/policy'
import { requiresStorageReview } from '../../shared/storage-guide'
import type { DiskEntry, ScanSummaryV1 } from '../types'
import { selectedAncestors, selectedParent } from './deletion-selection'
import { normalizeUiPath } from './path'
import { temporaryFiles } from './scan-overview'

// A finding can be a tiny file in a large cache. Selecting its parent would
// bypass the separate, explicit Security review. Compare whole path segments.
export function securityExclusions(findings: readonly { path: string }[], home: string | null, platform: AppPlatform) {
  const paths = new Set(findings.map(item => normalizeUiPath(item.path)))
  const root = home && platform === 'macos' ? normalizeUiPath(home) + '/Library/Caches/' : null
  if (root) for (const path of paths) {
    if (path.startsWith(root)) paths.add(root + path.slice(root.length).split('/')[0])
  }
  const ancestors = selectedAncestors(paths)
  return (path: string) => {
    if (!paths.size) return false
    const key = normalizeUiPath(path)
    return ancestors.has(key) || paths.has(key) || !!selectedParent(key, paths)
  }
}

export function standardCleanup(entries: DiskEntry[], platform: AppPlatform, home: string | null,
  summary: ScanSummaryV1 | null, isPartial: (key: string) => boolean, findings: { path: string }[]) {
  const temporary = temporaryFiles(entries, platform, home, summary, isPartial, findings)
  const location = resolveQuickFolderPath(platform === 'windows' ? 'Temp' : 'Caches', home, platform)
  if (!location) return { temporary, systemEntries: entries }
  const root = normalizeUiPath(location) + '/'
  const allowed = new Set(temporary.map(entry => entry.path))
  // The other standard groups, such as logs and Xcode, have their own scope.
  const systemEntries = entries.filter(e => !normalizeUiPath(e.path).startsWith(root) || allowed.has(e.path))
  return { temporary, systemEntries }
}

export function standardChildren(parents: DiskEntry[], tree: ReadonlyMap<string, DiskEntry[]>,
  cleanable: ReadonlyMap<string, DiskEntry>, removed: ReadonlySet<string>, overlapsReview: (path: string) => boolean,
  home: string | null, platform: AppPlatform) {
  const children: DiskEntry[] = []
  for (const entry of parents) {
    if (!entry.isDir) continue
    for (const child of tree.get(normalizeUiPath(entry.path)) ?? []) {
      if (child.sizeKB <= 0 || child.hardlinkDuplicate || cleanable.has(child.path) || removed.has(child.path) ||
          isDevDependency(child, platform) || isCriticalPath(child.path, platform, home) || overlapsReview(child.path) ||
          requiresStorageReview(child.path, child.isDir, home, platform) || isAppleMetadata(child, platform)) continue
      children.push(child)
    }
  }
  return children
}

export type ScanSelection = { scan: Set<string>; automatic: Set<string> }
export type ChangeSelection = (update: (previous: Set<string>) => Set<string>) => void

export function initialSelection(system: DiskEntry[], projects: { caches: DiskEntry[] }[], home: string | null, platform: AppPlatform) {
  const scan = new Set<string>()
  if (home) {
    for (const entry of system) if (!inDownloads(entry.path, home, platform)) scan.add(entry.path)
    for (const project of projects) for (const entry of project.caches) {
      if (!inDownloads(entry.path, home, platform)) scan.add(entry.path)
    }
  }
  return { scan, automatic: scan }
}

// Once unchecked, selecting the same file again is a manual choice.
export function changeSelection(previous: ScanSelection, update: Parameters<ChangeSelection>[0]): ScanSelection {
  const scan = update(previous.scan)
  if (scan === previous.scan) return previous
  return { scan, automatic: new Set([...previous.automatic].filter(path => scan.has(path))) }
}
