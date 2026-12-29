import type { DiskEntry } from '../renderer/types'
import type { AppPlatform } from './platform'
import { automaticCleanupRoots, isAppleMetadata, resolveQuickFolderPath, isCleanable, isCriticalPath, isDevDependency, normalizePathForPlatform } from './policy'
import { isCacheGuide, potentialStorageFile, storageGuide, withCaution, type Caution, type StorageGuide } from './storage-guide'

export interface StorageSuggestion {
  entry: DiskEntry
  guide: StorageGuide
  caution?: Caution
}

// Shared by the streaming background scanner and the foreground scan tree.
// The native scanner reports parents after their children. Cached entries can
// arrive in another order, so resolve overlap only once all markers are known.
export function createCleanupCollector(
  platform: AppPlatform, home: string | null, quickPaths: string[] | null, root: string | null,
) {
  const key = (value: string) => platform === 'windows'
    ? normalizePathForPlatform(value, platform).replace(/\\/g, '/').toLowerCase()
    : normalizePathForPlatform(value, platform)
  const prefixes = (quickPaths ?? (root ? [root] : null))?.map(key)
  // The caller limits coverage. The same location has the same cleanup policy
  // whether the scanner started in that directory or several levels above it.
  const direct = new Set(automaticCleanupRoots(home, platform).map(key))
  for (const location of ['Downloads', platform === 'windows' ? 'Recycle Bin' : 'Trash']) {
    const path = resolveQuickFolderPath(location, home, platform)
    if (path) direct.add(key(path))
  }

  const downloadRoot = home ? key(home + '/Downloads') : null
  const downloads = new Map<string, DiskEntry>()
  const candidates = new Map<string, StorageSuggestion>()
  const regular = new Map<string, DiskEntry>()
  const blocked = new Map<string, Caution>()
  const warnings = new Map<string, Caution>()
  const parents = new Set<string>()
  const dependencyRoots = new Set<string>()

  function consider(entry: DiskEntry) {
    const { path, name, isDir } = entry
    // Most scanner events are ordinary files, which are never suggestions.
    const slash = path.lastIndexOf('/')
    const parent = path.slice(0, platform === 'windows' ? Math.max(slash, path.lastIndexOf('\\')) : slash)
    const directChild = direct.has(platform === 'windows' ? parent.replace(/\\/g, '/').toLowerCase() : parent)
    if (!isDir && !directChild && !potentialStorageFile(name)) return
    if (isAppleMetadata(entry, platform)) return
    const item = key(path)
    if (direct.has(item)) return
    if (prefixes && !prefixes.some(p => item === p || item.startsWith(p.endsWith('/') ? p : p + '/'))) return
    const guide = storageGuide(path, isDir, home, platform)
    if (guide && isCacheGuide(guide)) {
      if (entry.sizeKB > 0) candidates.set(item, { entry, guide })
      return
    }
    // File age and location never imply consent. Downloaded folders are
    // never one-click targets, even when a narrower scan reports one child.
    if (downloadRoot && directChild && item.slice(0, item.lastIndexOf('/')) === downloadRoot) {
      if (!isDir && !guide && !name.startsWith('.') && !entry.hardlinkDuplicate && entry.sizeKB > 0) {
        downloads.set(item, entry)
      }
      if (!isDir) return
      if (!isDevDependency(entry, platform)) {
        parents.add(item)
        return
      }
    }
    const dev = isDevDependency(entry, platform)
    if (guide && (!dev || guide.kind !== 'dependency')) {
      // Do not hide a credential, database or distribution inside a larger selection.
      if (guide.kind === 'keep' && (!isDir || /^(?:\.git|\.ssh|\.aws|\.gnupg|\.env|\.secrets)$|\.(xcarchive|dsym|avd|xcodeproj|xcworkspace)$/i.test(name)))
        blocked.set(item,
          /\.(xcarchive|dsym|ipa|apk|aab|zip|tgz|tar\.gz)$/i.test(name) ? 'symbols' :
          /\.(db|sqlite\d*|sqlite-wal|sqlite-shm|realm|qcow2)$/i.test(name) ? 'database' :
          /\.(avd|xcodeproj|xcworkspace)$/i.test(name) ? 'project' : 'credentials')
      return
    }
    if (dev) dependencyRoots.add(item)
    if (entry.sizeKB > 0 && (directChild || dev || isCleanable(entry, platform, home)) && !isCriticalPath(path, platform, home))
      regular.set(item, entry)
  }

  // Foreground rows already share a parent. Avoid reconstructing paths for
  // ordinary files outside the four direct-content locations.
  const includesAllFiles = (folder: string) => direct.has(key(folder))
  function considerFolder(folder: string, entries: DiskEntry[]) {
    const includeFiles = includesAllFiles(folder)
    for (const entry of entries) {
      if (includeFiles || entry.isDir || potentialStorageFile(entry.name)) consider(entry)
    }
  }

  function protectedByReview(item: string) {
    if (parents.has(item) || warnings.has(item)) return true
    for (let p = item; p; p = p.slice(0, Math.max(0, p.lastIndexOf('/')))) {
      if (candidates.has(p) || blocked.has(p)) return true
    }
    return false
  }

  function finish() {
    for (const item of candidates.keys()) {
      for (let i = item.lastIndexOf('/'); i > 0; i = item.lastIndexOf('/', i - 1)) {
        const ancestor = item.slice(0, i)
        if (parents.has(ancestor)) break
        parents.add(ancestor)
      }
    }
    for (const [item, caution] of blocked) {
      for (let i = item.lastIndexOf('/'); i > 0; i = item.lastIndexOf('/', i - 1)) {
        const ancestor = item.slice(0, i)
        if (!warnings.has(ancestor)) warnings.set(ancestor, caution)
      }
    }
    // An enclosing cache folder must not bypass the dependency opt-in.
    const enclosesDependency = new Set<string>()
    for (const item of dependencyRoots) {
      for (let i = item.lastIndexOf('/'); i > 0; i = item.lastIndexOf('/', i - 1)) {
        const ancestor = item.slice(0, i)
        if (dependencyRoots.has(ancestor)) break
        if (regular.has(ancestor)) enclosesDependency.add(ancestor)
      }
    }
    for (const path of enclosesDependency) {
      regular.delete(path)
      parents.add(path)
    }
    const allCleanable = new Map<string, DiskEntry>()
    for (const [path, entry] of regular) {
      if (protectedByReview(path)) continue
      let nested = false
      for (let i = path.lastIndexOf('/'); i > 0; i = path.lastIndexOf('/', i - 1)) {
        const ancestor = path.slice(0, i)
        if (regular.has(ancestor) && !protectedByReview(ancestor)) { nested = true; break }
      }
      if (!nested) allCleanable.set(entry.path, entry)
    }
    const manual = [...candidates].filter(([p]) => !parents.has(p) && !blocked.has(p))
      .map(([p, item]) => {
        const caution = warnings.get(p)
        return caution ? { ...item, caution, guide: withCaution(item.guide, caution)! } : item
      }).sort((a, b) => b.entry.sizeKB - a.entry.sizeKB)
    return { allCleanable, downloads: [...downloads.values()], manual, cautionFor: (path: string) => warnings.get(key(path)), overlapsReview: (path: string) => protectedByReview(key(path)) }
  }

  return { consider, considerFolder, includesAllFiles, finish }
}
