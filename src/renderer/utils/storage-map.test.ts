import { describe, expect, it } from 'vitest'
import type { DiskEntry } from '../types'
import { mapLayout, share, smallerItemFilter, MAP_GAP } from './storage-map'

function items(...sizes: number[]): DiskEntry[] {
  return sizes.map((sizeKB, i) => ({ path: '/test/' + i, name: String(i), sizeKB, isDir: i % 2 === 0 }))
}

describe('storage map', () => {
  it('keeps the open group through new batches, using current sizes and dropping removed items', () => {
    const before = items(600, 20, 10)
    const included = smallerItemFilter(before, 1, false)
    const changed = { ...before[2], sizeKB: 88 }
    const after = [{ ...before[0], name: 'new', path: '/test/new' }, before[0], changed]
    expect(after.filter(included)).toEqual([changed])
  })
  it('distinguishes same-name folders when Quick Scan refreshes its root rows', () => {
    const sameName = ['/a/cache', '/b/cache'].map(path => ({ path, name: 'cache', sizeKB: 9, isDir: true }))
    const included = smallerItemFilter(sameName, 1, true)
    expect(sameName.map(item => ({ ...item })).filter(included)).toEqual([sameName[1]])
  })
  it('keeps actual area proportions without raising the minimum or capping the largest', () => {
    const data = items(800, 200)
    const layout = mapLayout(data, 1000, 460, 0)
    expect(layout.remaining).toBe(0)
    const area = layout.blocks.map(b => (b.w + MAP_GAP) * (b.h + MAP_GAP))
    expect(area[0] / area[1]).toBeCloseTo(4, 1)
    expect(share(800, 1000)).toBe('80%')
    expect(share(1, 100000)).toBe('<0.1%')
    expect(share(99999, 100000)).toBe('>99.9%')
  })
  it('gives the smallest items a readable row and lets detail bring them back into the map', () => {
    const data = items(100000, 200, 1)
    const layout = mapLayout(data, 800, 540, 0)
    expect(layout.blocks).toHaveLength(1)
    expect(layout.remaining).toBe(2)
    expect(layout.previews).toBe(2)
    expect(mapLayout(data, 800, 540, 1).remaining).toBe(0)
    expect(data.map(e => e.sizeKB)).toEqual([100000, 200, 1])
  })
  it('accounts for every entry past the original block limit with bounded work', () => {
    const data = Array.from({ length: 35000 }, (_, i) => ({ path: '/' + i, isDir: true, name: String(i), sizeKB: 35000 - i }))
    const { blocks, remaining, previews } = mapLayout(data, 1280, 768, .6)
    expect(blocks.length).toBeLessThan(120)
    expect(remaining).toBe(data.length - blocks.length)
    expect(previews).toBeLessThan(remaining)
    expect(data.slice(blocks.length).at(-1)?.sizeKB).toBe(1)
  })
  it('works without a visible canvas or results', () => {
    expect(mapLayout([], 800, 600, 0).blocks).toEqual([])
    expect(mapLayout(items(1), 0, 0, 0).blocks).toEqual([])
    expect(mapLayout(items(81, 1), 270, 90, 0).shelfHeight).toBe(90)
    expect(mapLayout(items(81, 1), 270, 100, 0).blocks).toHaveLength(1)
  })
  it('keeps labels and independent controls in bounds across narrow, short and desktop maps', () => {
    const data = Array.from({ length: 130 }, (_, i) => ({ name: String(i), path: '/d/' + i, sizeKB: 170000 / (i + 1), isDir: true }))
    for (const [w, h] of [[209, 210], [230, 531], [480, 160], [700, 508], [800, 618], [1250, 791]]) {
      for (const detail of [0, .4, 1]) {
        const { blocks, remaining, previews, shelfHeight } = mapLayout(data, w, h, detail)
        expect(blocks.length + remaining).toBe(data.length)
        expect(previews).toBeLessThanOrEqual(remaining)
        for (const [i, b] of blocks.entries()) {
          expect(b.w >= 118 && b.h >= 68 && b.x >= 0 && b.y >= 0).toBe(true)
          expect(b.x + b.w <= w && b.y + b.h <= h - shelfHeight).toBe(true)
          expect(blocks.slice(0, i).every(a => a.x + a.w <= b.x || b.x + b.w <= a.x ||
            a.y + a.h <= b.y || b.y + b.h <= a.y)).toBe(true)
        }
      }
    }
  })
})
