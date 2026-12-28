import type { ScanRow } from '../../shared/contracts'
import type { DiskEntry } from '../types'
import { normalizeUiPath } from './path'

const largestFirst = (a: DiskEntry, b: DiskEntry) => b.sizeKB - a.sizeKB

// Keep one directory string for siblings. A full path is needed for UI
// selection and file operations, but most files are never opened or selected.
class ScanChild implements DiskEntry {
  constructor(
    private readonly prefix: string,
    readonly name: string,
    readonly sizeKB: number,
    readonly isDir: boolean,
    readonly hardlinkDuplicate: boolean,
  ) {}

  get path() { return this.prefix + this.name }
}

// Keep activity on directory entries only, leaving ordinary file rows small.
class ScanFolder extends ScanChild {
  constructor(prefix: string, name: string, sizeKB: number, readonly latestChange: number) {
    super(prefix, name, sizeKB, true, false)
  }
}

/** Append each row once. While scanning, sort copies only for visible folders. */
export class ScanTree extends Map<string, DiskEntry[]> {
  private prefix = ''
  private bucket?: DiskEntry[]

  add([name, sizeKB, isDir, hardlinkDuplicate, prefix, latestChange]: ScanRow) {
    if (typeof prefix === 'string') {
      this.prefix = prefix
      const key = normalizeUiPath(prefix)
      this.bucket = this.get(key)
      if (!this.bucket) this.set(key, this.bucket = [])
    }
    if (!this.bucket) throw new Error('Missing folder in scan batch')
    this.bucket.push(isDir && latestChange !== undefined
      ? new ScanFolder(this.prefix, name, sizeKB, latestChange)
      : new ScanChild(this.prefix, name, sizeKB, isDir, hardlinkDuplicate))
  }

  snapshot(paths: string[]) {
    const view = new Map<string, DiskEntry[]>()
    for (const path of paths) {
      const key = normalizeUiPath(path)
      const bucket = this.get(key)
      if (bucket && !view.has(key)) view.set(key, bucket.slice().sort(largestFirst))
    }
    return view
  }

  finish() {
    this.bucket = undefined
    this.prefix = ''
    for (const bucket of this.values()) {
      if (bucket.length > 1) bucket.sort(largestFirst)
    }
    return this
  }
}
