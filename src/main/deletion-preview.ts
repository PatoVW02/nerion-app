import { lstat, opendir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { CleanupPreview, CleanupPreviewItem } from '../shared/contracts'
import { isContentOnlyProtectedRoot, isCriticalPath } from '../shared/policy'
import { inspectRemovalTarget, ProtectedTarget, validCleanupPath } from './removal-guard'
import { allocatedBytesForStats, isAlreadyInTrash } from './deletion'

const platform = process.platform === 'win32' ? 'windows' : 'macos'
type Metadata = Awaited<ReturnType<typeof lstat>>
type Budget = { left: number; until: number; linkIDs: Map<string, number> }

// Never read file contents or follow links. Avoid another full scan when the
// user reviews a large folder. A partial sum must never replace its scan size.
async function measure(item: CleanupPreviewItem, stats: Metadata, budget: Budget, home: string) {
  let remaining = 640
  const links = new Map<string, { seen: number; count: number; bytes: number }>()
  async function visit(path: string, info: Metadata, depth: number): Promise<number> {
    if (depth && (stats.dev !== info.dev || isCriticalPath(path, platform, home) || path.includes('\ufffd') ||
        !(info.isSymbolicLink() || info.isFile() || info.isDirectory()))) throw new ProtectedTarget('Contains a protected item')
    if (info.isSymbolicLink()) return 0
    const bytes = allocatedBytesForStats(info, platform)
    if (info.isFile() && info.nlink > 1) {
      const key = info.dev + ':' + info.ino
      const found = links.get(key)
      if (found) found.seen++
      else links.set(key, { seen: 1, count: Number(info.nlink), bytes })
      return 0
    }
    if (!info.isDirectory()) return bytes
    if (depth > 20 || budget.left < 1 || Date.now() > budget.until) throw new Error('Use scan size')
    let sum = depth === 0 && item.contentsOnly ? 0 : bytes
    for await (const child of await opendir(path)) {
      if (--remaining < 0 || --budget.left < 0 || Date.now() > budget.until) throw new Error('Use scan size')
      const name = join(path, child.name)
      sum += await visit(name, await lstat(name), depth + 1)
    }
    return sum
  }
  let bytes = await visit(item.path, stats, 0)
  for (const [identity, link] of links) {
    if (link.seen === link.count) bytes += link.bytes
    else {
      const id = budget.linkIDs.get(identity) ?? budget.linkIDs.size
      budget.linkIDs.set(identity, id)
      item.shared ??= []
      item.shared.push({ id, ...link })
    }
  }
  item.allocatedBytes = bytes
}

export async function previewCleanup(paths: unknown, deleteImmediately: boolean, home = homedir()): Promise<CleanupPreview> {
  if (!Array.isArray(paths) || !paths.every(p => validCleanupPath(p, platform))) {
    throw new Error('Invalid cleanup selection.')
  }
  const budget = { left: 4096, until: Date.now() + 1500, linkIDs: new Map<string, number>() }
  const items: CleanupPreviewItem[] = []
  for (const path of new Set<string>(paths)) {
    const contentsOnly = isContentOnlyProtectedRoot(path, platform, home)
    const alreadyInTrash = isAlreadyInTrash(path, platform, home)
    const item: CleanupPreviewItem = {
      path, contentsOnly, alreadyInTrash, disposition: 'unavailable',
    }
    items.push(item)
    if (!contentsOnly && isCriticalPath(path, platform, home)) {
      item.problem = 'Protected location'
      continue
    }
    let stats: Metadata
    try {
      stats = await inspectRemovalTarget(path, platform, home, contentsOnly)
      if (stats.isSymbolicLink()) item.link = true
    } catch (error) {
      item.problem = error instanceof ProtectedTarget ? error.message :
        (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'Already missing' : 'Cannot verify access'
      continue
    }
    item.directory = stats.isDirectory()
    item.disposition = deleteImmediately || alreadyInTrash ? 'permanent' : 'trash'
    try {
      await measure(item, stats, budget, home)
    } catch (error) {
      // Only budget exhaustion permits a fallback to scan data.
      if (!(error instanceof Error && error.message === 'Use scan size')) {
        item.disposition = 'unavailable'
        item.problem = error instanceof ProtectedTarget ? error.message : 'Cannot check every item in this folder'
      }
    }
  }
  return { deleteImmediately, items }
}

export function checkReviewedMode(expected: unknown, current: boolean) {
  if (expected !== current) throw new Error('Cleanup settings changed. Close this review and open it again.')
}
