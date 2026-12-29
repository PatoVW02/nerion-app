import { describe, expect, it } from 'vitest'
import type { DiskEntry } from '../types'
import { mapLayout, share, tileGap } from './storage-map'

function items(...sizes: number[]): DiskEntry[] {
  return sizes.map((sizeKB, i) => ({ path: '/test/' + i, name: String(i), sizeKB, isDir: i % 2 === 0 }))
}

describe('storage map', () => {
  const project = items(11219763, 674304, 1638, 200, 72, 28, 28, 16, 8, 4, 4, 4, 4)

  it('leaves well-spaced tiles, equal sizes, and an empty viewport alone', () => {
    for (const data of [items(), items(5), items(800, 200), items(24, 24, 24, 24)]) {
      const auto = mapLayout(data, 820, 550)
      expect(auto.detail).toBe(0)
      expect(auto.blocks).toEqual(mapLayout(data, 820, 550, 0).blocks)
    }
    expect(mapLayout(project, 0, 0).blocks).toEqual([])
  })

  it('fits the smallest project files while keeping actual sizes, order, ties and pointer hits', () => {
    const before = project.map(e => e.sizeKB)
    for (const [w, h] of [[325, 580], [384, 595], [782, 594], [1100, 720]]) {
      const auto = mapLayout(project, w, h)
      const actual = mapLayout(project, w, h, 0)
      expect(auto.total).toBe(actual.total)
      expect(auto.detail).toBeGreaterThan(0)
      expect(auto.detail).toBeLessThan(1)
      expect(auto.blocks).toEqual(mapLayout(project, w, h, auto.detail).blocks)
      expect(auto.blocks).toHaveLength(project.length)
      const fits = (b: typeof auto.blocks[number]) => Math.min(b.w, b.h) - 2 * tileGap(b) >= 32 &&
        Math.max(b.w, b.h) - 2 * tileGap(b) >= 60
      expect(auto.blocks.every(fits)).toBe(true)
      expect(mapLayout(project, w, h, auto.detail - .05).blocks.every(fits)).toBe(false)
      const areas = auto.blocks.map(b => b.w * b.h)
      for (const [i, b] of auto.blocks.entries()) {
        expect(auto.at(b.x + b.w / 2, b.y + b.h / 2)).toBe(i)
        if (i === 0) continue
        if (before[i] === before[i - 1]) expect(areas[i]).toBeCloseTo(areas[i - 1], 6)
        else expect(areas[i]).toBeLessThan(areas[i - 1])
      }
    }
    expect(project.map(e => e.sizeKB)).toEqual(before)
  })

  it('responds to panel space and folder contents while respecting manual settings', () => {
    expect(mapLayout(project, 384, 595).detail).toBeGreaterThan(mapLayout(project, 1100, 720).detail)
    // The second tile is 31 px tall after its gap at 595, and 32 px at 620.
    expect(mapLayout(project.slice(0, 2), 384, 595).detail).toBe(.05)
    expect(mapLayout(project.slice(0, 2), 384, 620).detail).toBe(0)
    for (const setting of [0, .37, 1]) {
      expect(mapLayout(project, 384, 595, setting).detail).toBe(setting)
      expect(mapLayout(project.slice(1), 1100, 720, setting).detail).toBe(setting)
    }
  })

  it('measures thin strips, not just tile area', () => {
    const pair = items(1000, 10)
    const exact = mapLayout(pair, 800, 500, 0)
    expect(exact.blocks[1].w * exact.blocks[1].h).toBeGreaterThan(60 * 32)
    expect(mapLayout(pair, 800, 500).detail).toBeGreaterThan(0)
  })

  it('enlarges the tail of a dense folder without flattening the rest', () => {
    const data = Array.from({ length: 35000 }, (_, i) => ({ path: '/' + i, isDir: false, name: String(i), sizeKB: 35000 - i }))
    const auto = mapLayout(data, 1280, 768)
    expect(auto.detail).toBeGreaterThan(0)
    expect(auto.detail).toBeLessThan(.5)
    expect(auto.blocks.length).toBe(data.length)
    const last = auto.blocks.at(-1)!
    expect(last.w * last.h).toBeGreaterThan(1280 * 768 / auto.total)
    expect(auto.at(last.x + last.w / 2, last.y + last.h / 2)).toBe(data.length - 1)
  })

  it('packs the full folder at true proportions including subpixel files', () => {
    const data = items(100000, 200, 1)
    const { blocks, total, at } = mapLayout(data, 800, 540, 0)
    expect(total).toBe(100201)
    expect(blocks).toHaveLength(3)
    for (const [i, b] of blocks.entries()) {
      expect(b.w * b.h).toBeCloseTo(800 * 540 * data[i].sizeKB / total, 6)
      expect(at(b.x + b.w / 2, b.y + b.h / 2)).toBe(i)
    }
    expect(share(800, 1000)).toBe('80%')
    expect(share(1, 100000)).toBe('<0.1%')
    expect(share(99999, 100000)).toBe('>99.9%')
  })

  it('gives smaller files more room in Detail while preserving size order and exact totals', () => {
    const data = items(100000, 200, 1)
    const area = (detail: number) => mapLayout(data, 800, 540, detail).blocks.map(b => b.w * b.h)
    const zoomed = area(1)
    expect(zoomed[2]).toBeGreaterThan(area(0)[2])
    expect(zoomed[0]).toBeGreaterThan(zoomed[1])
    expect(zoomed[1]).toBeGreaterThan(zoomed[2])
    expect(data.map(e => e.sizeKB)).toEqual([100000, 200, 1])
    expect(mapLayout(data, 800, 540, 1).total).toBe(100201)
  })

  it('resolves pointer hits on individual files beyond the interactive tile limit', () => {
    const data = Array.from({ length: 35000 }, (_, i) => ({ path: '/' + i, isDir: true, name: String(i), sizeKB: 35000 - i }))
    const { blocks, at } = mapLayout(data, 1280, 768, .6)
    expect(blocks.length).toBe(data.length)
    const hits = blocks.map(b => at(b.x + b.w / 2, b.y + b.h / 2))
    expect(hits.every((hit, i) => hit === i)).toBe(true)
    expect(at(1280, 768)).toBe(-1)
    expect(at(-1, 0)).toBe(-1)
  })

  it('works without a visible canvas or results', () => {
    expect(mapLayout([], 800, 600, 0).blocks).toEqual([])
    expect(mapLayout(items(1), 0, 0, 0).blocks).toEqual([])
    expect(mapLayout(items(81, 1), 270, 90, 0).blocks).toHaveLength(2)
    expect(mapLayout(items(1), 270, 90, 0).at(100, 50)).toBe(0)
  })

  it('covers narrow, short and desktop maps once with no clipped or overlapping blocks', () => {
    const data = Array.from({ length: 130 }, (_, i) => ({ name: String(i), path: '/d/' + i, sizeKB: 170000 / (i + 1), isDir: true }))
    const epsilon = 1e-7
    for (const [w, h] of [[209, 210], [230, 531], [480, 160], [700, 508], [800, 618], [1250, 791]]) {
      for (const detail of [0, .4, 1]) {
        const { blocks, at } = mapLayout(data, w, h, detail)
        expect(blocks.length).toBe(data.length)
        expect(blocks.reduce((sum, b) => sum + b.w * b.h, 0)).toBeCloseTo(w * h, 5)
        for (const [i, b] of blocks.entries()) {
          expect(b.w > 0 && b.h > 0 && b.x >= 0 && b.y >= 0).toBe(true)
          expect(b.x + b.w <= w + epsilon && b.y + b.h <= h + epsilon).toBe(true)
          expect(at(b.x + b.w / 2, b.y + b.h / 2)).toBe(i)
          expect(blocks.slice(0, i).every(a => a.x + a.w <= b.x + epsilon || b.x + b.w <= a.x + epsilon ||
            a.y + a.h <= b.y + epsilon || b.y + b.h <= a.y + epsilon)).toBe(true)
        }
      }
    }
  })
})
