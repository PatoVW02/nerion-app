import * as path from 'node:path'
import type { ScanEntryV1 } from '../shared/contracts'
import type { AppPlatform } from '../shared/platform'
import { pathComparisonKey } from '../shared/path-utils'

// Each scanner already accounts for links within its root. For additional
// roots, accumulate a correction only along the affected ancestor chain.
// Both the walker and verified replays deliver directories after their children.
export function crossRootAccounting(root: string, platform: AppPlatform, seen: Set<string>) {
  const { dirname } = platform === 'windows' ? path.win32 : path.posix
  const key = (p: string) => pathComparisonKey(p, platform)
  const rootKey = key(root)
  const adjustments = new Map<string, number>()
  return (entry: ScanEntryV1): ScanEntryV1 => {
    if (entry.isDir) {
      if (!adjustments.size) return entry
      const directory = key(entry.path)
      const correction = adjustments.get(directory)
      if (!correction) return entry
      adjustments.delete(directory)
      const allocatedBytes = Math.max(0, entry.allocatedBytes - correction)
      return { ...entry, allocatedBytes, sizeKB: Math.ceil(allocatedBytes / 1024) }
    }
    if (!entry.device || !entry.inode || entry.hardlinkDuplicate) return entry
    const identity = entry.device + ':' + entry.inode
    if (!seen.has(identity)) {
      seen.add(identity)
      return entry
    }
    let parent = dirname(key(entry.path))
    while (parent !== rootKey) {
      const next = dirname(parent)
      if (next === parent) break
      adjustments.set(parent, (adjustments.get(parent) ?? 0) + entry.allocatedBytes)
      parent = next
    }
    // Never mutate the cached entry. Its size still counts on a standalone scan.
    return { ...entry, allocatedBytes: 0, sizeKB: 0, hardlinkDuplicate: true }
  }
}
