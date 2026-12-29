import type { DiskEntry } from '../types'
import { isSameOrDescendantPath, normalizeUiPath, pathParent } from './path'

// Only count the topmost selection. An included child must not inflate the
// amount or appear as a second review target under its containing folder.
export function collapseOverlappingEntries(entries: DiskEntry[]): DiskEntry[] {
  const keyed = new Map(entries.map(entry => [normalizeUiPath(entry.path), entry]))
  return [...keyed.values()].filter(entry => !selectedParent(entry.path, keyed))
}

export function selectedParent(path: string, selected: { has: (key: string) => boolean }) {
  let cursor = normalizeUiPath(path)
  while (cursor && pathParent(cursor) !== cursor) {
    cursor = pathParent(cursor)
    if (selected.has(cursor)) return cursor
  }
  return null
}

// Index complete path segments once per selection, even across Quick Scan
// roots. This is display state only. No parent becomes a deletion target.
export function selectedAncestors(paths: ReadonlySet<string>): Set<string> {
  const parents = new Set<string>()
  for (const path of paths) {
    let cursor = normalizeUiPath(path)
    while (cursor) {
      const parent = pathParent(cursor)
      if (parent === cursor || parents.has(parent)) break
      parents.add(parent)
      cursor = parent
    }
  }
  return parents
}

/** A removed directory covers stale child selections as well as itself. */
export function isCoveredByRemovedPath(itemPath: string, removedPaths: string[]): boolean {
  return removedPaths.some((removedPath) => isSameOrDescendantPath(itemPath, removedPath))
}
