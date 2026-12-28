import { describe, expect, it } from 'vitest'
import { ScanTree } from './scan-tree'
import { quickScanRoots } from './scan-state'
import { buildCleanableTree } from './buildTree'

describe('scan display', () => {
  it('publishes stable, sorted visible folders and keeps the full final tree', () => {
    const tree = new ScanTree()
    tree.add(['small', 1, false, false, '/a/'])
    tree.add(['large', 20, true, false])
    tree.add(['child', 20, false, false, '/a/large/'])
    tree.add(['a', 21, true, false, '/'])
    const first = tree.snapshot(['/a'])
    tree.add(['another', 20, true, false, '/a/'])
    expect([...first.keys()]).toEqual(['/a'])
    expect(first.get('/a')?.map(e => e.name)).toEqual(['large', 'small'])
    expect(tree.snapshot(['/a/large']).get('/a/large')?.[0].name).toBe('child')
    const final = tree.finish()
    expect(final.size).toBe(3)
    expect(final.get('/a')?.map(e => e.name)).toEqual(['large', 'another', 'small'])
    expect(final.get('/')?.[0].sizeKB).toBe(21)
  })

  it('keeps original paths and hard-link flags on both platforms', () => {
    const tree = new ScanTree()
    tree.add(['Cache.bin', 0, false, true, 'C:\\Users\\Sam\\'])
    tree.add(['ñ.txt', 4, false, false, '/tmp/a\\b/'])
    expect(tree.snapshot(['c:/users/sam']).get('c:/users/sam')?.[0]).toMatchObject({
      name: 'Cache.bin', path: 'C:\\Users\\Sam\\Cache.bin', hardlinkDuplicate: true,
    })
    expect(tree.snapshot(['/tmp/a\\b']).get('/tmp/a\\b')?.[0].name).toBe('ñ.txt')
  })

  it('keeps labels, paths and totals for wide folders regardless of insertion order', () => {
    const logs = Array.from({ length: 1500 }, (_, i) => ({
      path: '/home/Logs/event-' + i, sizeKB: i + 1, name: 'event-' + i, isDir: false,
    }))
    const [folder] = buildCleanableTree(logs, '/home', new Set(logs.map(e => e.path)))
    expect(folder.children).toHaveLength(1500)
    expect(folder.totalKB).toBe(1500 * 1501 / 2)
    expect(folder.children[0]).toMatchObject({ label: 'event-1499', path: '/home/Logs/event-1499' })
  })

  it('does not double count nested or aliased Quick Scan roots', () => {
    const roots = quickScanRoots(['Caches', '/home/Library', '/home/Library/', 'Logs', 'Downloads', '/elsewhere'], '/home', 'macos')
    expect(roots.map(r => r.path)).toEqual(['/home/Library', '/home/Downloads', '/elsewhere'])
    expect(quickScanRoots(['Temp', 'AppData Local Temp'], 'C:\\Users\\Sam', 'windows')).toHaveLength(1)
    expect(quickScanRoots([], '/home', 'macos')).toEqual([])
  })
})
