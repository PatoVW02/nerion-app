import type { ScanRow } from '../../shared/contracts'
import { potentialStorageFile } from '../../shared/storage-guide'
import type { createCleanupCollector } from '../../shared/cleanup-candidates'
import type { DiskEntry } from '../types'
import { isSameOrDescendantPath, normalizeUiPath, pathParent } from './path'

const largestFirst = (a: DiskEntry, b: DiskEntry) => b.sizeKB - a.sizeKB

class ScanChild implements DiskEntry {
  constructor(
    private readonly prefix: string,
    readonly name: string,
    readonly sizeKB: number,
    readonly isDir: boolean,
    readonly hardlinkDuplicate: boolean,
    readonly latestChange?: number,
  ) {}

  get path() { return this.prefix + this.name }
}

// Ordinary files only need two adjacent slots, name and size. Directories,
// links and alternate spellings of the same Windows folder keep their metadata.
class Folder {
  readonly rows: (string | number | DiskEntry)[] = []
  view?: DiskEntry[]

  constructor(readonly prefix: string) {}

  read(forCleanup = false): DiskEntry[] {
    if (!forCleanup && this.view) return this.view
    const entries: DiskEntry[] = []
    for (let i = 0; i < this.rows.length; i++) {
      const item = this.rows[i]
      if (typeof item === 'string') {
        const size = this.rows[++i] as number
        if (!forCleanup || potentialStorageFile(item)) {
          entries.push(new ScanChild(this.prefix, item, size, false, false))
        }
      } else if (typeof item !== 'number' && (!forCleanup || item.isDir || potentialStorageFile(item.name))) {
        entries.push(item)
      }
    }
    if (entries.length > 1) entries.sort(largestFirst)
    if (!forCleanup) this.view = entries
    return entries
  }
}

/** Keep the full tree. Expand and sort file lists only for folders in use. */
export class ScanTree implements ReadonlyMap<string, DiskEntry[]> {
  private readonly folders = new Map<string, Folder>()
  private prefix = ''
  private bucket?: Folder

  add([name, sizeKB, isDir, hardlinkDuplicate, prefix, latestChange]: ScanRow) {
    if (typeof prefix === 'string' && prefix !== this.prefix) {
      this.prefix = prefix
      const key = normalizeUiPath(prefix)
      this.bucket = this.folders.get(key)
      if (!this.bucket) this.folders.set(key, this.bucket = new Folder(prefix))
    }
    const bucket = this.bucket
    if (!bucket) throw new Error('Missing folder in scan batch')
    bucket.view = undefined
    if (!isDir && !hardlinkDuplicate && this.prefix === bucket.prefix) bucket.rows.push(name, sizeKB)
    else bucket.rows.push(new ScanChild(bucket.prefix === this.prefix ? bucket.prefix : this.prefix,
      name, sizeKB, isDir, hardlinkDuplicate, latestChange))
  }

  get size() { return this.folders.size }
  has(key: string) { return this.folders.has(key) }
  get(key: string) { return this.folders.get(key)?.read() }
  keys() { return this.folders.keys() }
  *entries(): MapIterator<[string, DiskEntry[]]> {
    for (const [key, folder] of this.folders) yield [key, folder.read()]
  }
  *values(): MapIterator<DiskEntry[]> {
    for (const folder of this.folders.values()) yield folder.read()
  }
  [Symbol.iterator]() { return this.entries() }
  forEach(fn: (value: DiskEntry[], key: string, map: ReadonlyMap<string, DiskEntry[]>) => void, thisArg?: unknown) {
    for (const [key, folder] of this.folders) fn.call(thisArg, folder.read(), key, this)
  }

  collect(collector: ReturnType<typeof createCleanupCollector>) {
    for (const [key, folder] of this.folders) {
      // Apply the same candidate filter as considerFolder, before expansion.
      const entries = folder.read(!collector.includesAllFiles(key))
      for (const entry of entries) collector.consider(entry)
    }
  }

  snapshot(paths: string[]) {
    const view = new Map<string, DiskEntry[]>()
    for (const path of paths) {
      const key = normalizeUiPath(path)
      const list = this.get(key)
      if (list) view.set(key, list)
    }
    return view
  }

  finish() {
    this.bucket = undefined
    this.prefix = ''
    return this
  }

  // Only a removed item's parent needs a new list. Drop all descendant
  // buckets without expanding the millions of unrelated files.
  without(paths: Set<string>): ScanTree {
    const parents = new Set([...paths].map(pathParent))
    const next = new ScanTree()
    for (const [key, folder] of this.folders) {
      let removed = false
      for (const path of paths) {
        if (isSameOrDescendantPath(key, path)) { removed = true; break }
      }
      if (removed) continue
      if (!parents.has(key)) next.folders.set(key, folder)
      else {
        const replacement = new Folder(folder.prefix)
        const remaining = folder.read().filter(item => !paths.has(normalizeUiPath(item.path)))
        for (const item of remaining) replacement.rows.push(item)
        replacement.view = remaining
        next.folders.set(key, replacement)
      }
    }
    return next
  }
}
