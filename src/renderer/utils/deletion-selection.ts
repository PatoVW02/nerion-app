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

/** A removed directory covers stale child selections as well as itself. */
export function isCoveredByRemovedPath(itemPath: string, removedPaths: string[]): boolean {
  return removedPaths.some((removedPath) => isSameOrDescendantPath(itemPath, removedPath))
}
