import { createCleanupCollector } from '../../shared/cleanup-candidates'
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

describe('compact folder views', () => {
  it('retains stable results when more siblings arrive after nested batches', () => {
    const tree = new ScanTree()
    tree.add(['normal', 0, false, false, '/dir/'])
    const snapshot = tree.snapshot(['/dir']).get('/dir')!
    tree.add(['item', 4, false, false, '/dir/sub/'])
    tree.add(['sub', 4, true, false, '/dir/', 88])
    tree.add(['link', 0, false, true])
    tree.add(['other', 4, false, false])
    tree.finish()
    expect(snapshot.map(e => e.name)).toEqual(['normal'])
    expect(tree.get('/dir')!.map(e => e.name)).toEqual(['sub', 'other', 'normal', 'link'])
    expect(tree.get('/dir')![0]).toMatchObject({ path: '/dir/sub', latestChange: 88 })
    const updated = tree.without(new Set(['/dir/sub', '/dir/normal']))
    expect(updated.has('/dir/sub')).toBe(false)
    expect(updated.get('/dir')!.map(e => e.name)).toEqual(['other', 'link'])
    expect(updated.get('/dir')![1].hardlinkDuplicate).toBe(true)
    expect(tree.get('/dir/sub')![0].path).toBe('/dir/sub/item')
    expect(tree.get('/dir')).toHaveLength(4)
  })

  it('preserves native spellings when Windows folders share a lookup key', () => {
    const tree = new ScanTree()
    tree.add(['one', 1, false, false, 'C:\\Apps\\'])
    tree.add(['two', 2, false, false, 'c:\\apps\\'])
    expect(tree.finish().get('c:/apps')!.map(e => e.path)).toEqual(['c:\\apps\\two','C:\\Apps\\one'])
  })
})

it('feeds Smart Clean the same choices and cautions as visiting every entry', () => {
  const tree = new ScanTree()
  const home = '/Users/test'
  const cache = home + '/Library/Caches/'
  tree.add(['one', 18, false, false, cache])
  tree.add(['tool', 30, true, false, cache, 70])
  tree.add(['state.db', 4, false, false, cache + 'tool/'])
  tree.add(['normal', 12, false, false])
  tree.add(['app.pkg', 5, false, false, home + '/Downloads/'])
  tree.add(['link.pkg', 0, false, true])
  tree.add(['web', 120, true, false, home + '/', 41])
  tree.add(['node_modules', 111, true, false, home + '/web/', 40])
  tree.add(['file.js', 20, false, false, home + '/web/node_modules/'])
  tree.add(['token.key', 10, false, false])
  tree.finish()
  function collect(compact: boolean) {
    const collector = createCleanupCollector('macos', home, null, '/')
    if (compact) tree.collect(collector)
    else for (const [folder, entries] of tree) collector.considerFolder(folder, entries)
    const result = collector.finish()
    return {
      selected: [...result.allCleanable.keys()],
      downloads: result.downloads.map(e => e.path),
      manual: result.manual.map(e => [e.entry.path, e.guide.kind, e.caution]),
      cautions: [cache + 'tool', home + '/web/node_modules'].map(result.cautionFor),
    }
  }
  const compact = collect(true)
  expect(compact).toEqual(collect(false))
  expect(compact.downloads).toEqual([home + '/Downloads/app.pkg'])
  expect(compact.cautions[1]).toBe('credentials')
})
