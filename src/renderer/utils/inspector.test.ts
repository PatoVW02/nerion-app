import { describe, expect, it } from 'vitest'
import { buildCleanableTree } from './buildTree'
import { dockLayout } from './inspector'
import { collapseOverlappingEntries, selectedParent } from './deletion-selection'

describe('storage inspector sizing', () => {
  it('leaves room for the browser at the minimum window width', () => {
    expect(dockLayout(700, true, 416, 772, .535)).toMatchObject({ tabs: true, paired: false, width: 360 })
    expect(dockLayout(700, false, 416, 772, .535)).toMatchObject({ tabs: false, paired: false, width: 360 })
  })
  it('keeps both columns readable after resizing or switching views', () => {
    for (const width of [1040, 1200, 1440, 1920]) {
      for (const ratio of [0, .53, 1]) {
        const layout = dockLayout(width, true, 440, 990, ratio)
        expect(layout.paired).toBe(true)
        expect(layout.width - layout.clean).toBeGreaterThanOrEqual(332)
        expect(layout.clean).toBeGreaterThanOrEqual(344)
        expect(width - layout.width).toBeGreaterThanOrEqual(340)
      }
    }
    expect(dockLayout(1440, false, 440, 850, .57).width).toBe(440)
  })
})

describe('Smart Clean review targets', () => {
  const entry = (path: string) => ({ name: 'test', path, sizeKB: 100, isDir: true })
  it('counts a whole folder once even when its children were selected first', () => {
    const paths = ['/tmp/a/b/c', '/tmp/a2', '/tmp/a', '/tmp/a/b', '/tmp/a']
    expect(collapseOverlappingEntries(paths.map(entry)).map(e => e.path)).toEqual(['/tmp/a2', '/tmp/a'])
    expect(selectedParent('/tmp/a/b/c', new Set(['/tmp/a']))).toBe('/tmp/a')
  })
  it('preserves native Windows paths and respects UNC shares', () => {
    const paths = ['C:\\Cache', 'c:/cache/temp', '\\\\nas\\projects\\a', '//nas/projects/a/b', '//nas/dev/a']
    expect(collapseOverlappingEntries(paths.map(entry)).map(e => e.path)).toEqual([paths[0], paths[2], paths[4]])
  })
  it('shows the reviewed folder size even if only some children are listed', () => {
    const folder = { ...entry('/cache/apps'), sizeKB: 800 }
    const shown = entry('/cache/apps/one')
    const tree = buildCleanableTree([folder, shown], '/', new Set([folder.path, shown.path]))
    expect(tree[0].totalKB).toBe(folder.sizeKB)
  })
  it('leaves separately selected siblings in review', () => {
    expect(collapseOverlappingEntries(['/a/b', '/a/b-1', '/a/c'].map(entry))).toHaveLength(3)
    expect(collapseOverlappingEntries([])).toEqual([])
  })
})
