import { describe, expect, it } from 'vitest'
import type { ScanEntryV1 } from '../shared/contracts'
import { crossRootAccounting } from './scan-hardlinks'

function entry(path: string, isDir = false): ScanEntryV1 {
  return {
    protocolVersion: 1, event: 'entry', scanId: 's', rootId: 'r', path, name: 'item',
    isDir, allocatedBytes: isDir ? 12288 : 4096, sizeKB: isDir ? 12 : 4,
    device: isDir ? null : '1', inode: isDir ? null : '2', hardlinkDuplicate: false,
  }
}

describe('multi-root accounting', () => {
  it('corrects only enclosing directories, once, without modifying reusable entries', () => {
    const seen = new Set<string>()
    const first = crossRootAccounting('/a', 'macos', seen)
    const second = crossRootAccounting('/b', 'macos', seen)
    expect(first(entry('/a/f')).sizeKB).toBe(4)
    const cached = entry('/b/log/child/link')
    expect(second(cached)).toMatchObject({ allocatedBytes: 0, sizeKB: 0, hardlinkDuplicate: true })
    expect(cached.sizeKB).toBe(4)
    second({ ...cached, hardlinkDuplicate: true, sizeKB: 0, allocatedBytes: 0 })
    expect(second(entry('/b/log/child', true)).sizeKB).toBe(8)
    expect(second(entry('/b/log-old', true)).sizeKB).toBe(12)
    expect(second(entry('/b/log', true)).sizeKB).toBe(8)
    expect(second({ ...cached, device: '3' }).sizeKB).toBe(4)
    expect(second({ ...cached, device: null, inode: null }).sizeKB).toBe(4)
    expect(seen.size).toBe(2)
  })

  it('normalizes Windows casing only for comparisons', () => {
    const apply = crossRootAccounting('C:\\Foo', 'windows', new Set(['1:2']))
    expect(apply(entry('C:\\Foo\\Bar\\File')).hardlinkDuplicate).toBe(true)
    expect(apply(entry('C:\\FOO\\bar', true))).toMatchObject({ sizeKB: 8, path: 'C:\\FOO\\bar' })
  })
})
