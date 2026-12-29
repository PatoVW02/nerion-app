import type { DiskEntry } from '../types'

export type MapRect = { x: number; y: number; w: number; h: number }
type Band = { x: number; y: number; first: number; end: number; column: boolean }

// Dense maps use a canvas for the tail so DOM work stays bounded. Every
// entry still has its own rectangle in the same coordinate space.
export const MAP_CONTROLS = 120

export function share(size: number, total: number) {
  if (!size || !total) return '0%'
  if (size === total) return '100%'
  const percent = size / total * 100
  if (percent < .1) return '<0.1%'
  if (percent >= 99.95) return '>99.9%'
  return Number(percent.toFixed(1)) + '%'
}

// Squarify the complete, size-sorted folder. Keep fractional edges until
// paint so tiny entries still contribute their share. Detail compresses
// size differences but always gives larger files more room.
export function mapLayout(entries: readonly DiskEntry[], width: number, height: number, detail: number) {
  const blocks: MapRect[] = []
  const bands: Band[] = []
  const count = entries.length
  const total = entries.reduce((sum, entry) => sum + entry.sizeKB, 0)
  if (width <= 0 || height <= 0 || !total) return { blocks, total, at: () => -1 }
  const aspect = 1.4
  const fullWidth = width / aspect
  const area = fullWidth * height
  const power = 1 - .85 * Math.min(1, Math.max(0, detail))
  const sizes = new Float64Array(count)
  let weight = 0
  for (let i = 0; i < count; i++) {
    sizes[i] = power === 1 ? entries[i].sizeKB : entries[i].sizeKB ** power
    weight += sizes[i]
  }
  const scale = area / weight
  let x = 0, y = 0
  while (blocks.length < count) {
    const column = fullWidth - x >= height - y
    const side = column ? height - y : fullWidth - x
    const first = blocks.length
    let end = first, row = 0, ratio = Infinity
    while (end < count) {
      const next = row + sizes[end] * scale
      const thickness = next / side
      const worst = Math.max(sizes[first] * scale / (thickness * thickness), thickness * thickness / (sizes[end] * scale))
      if (end > first && worst > ratio) break
      ratio = worst
      row = next
      end++
    }
    const thickness = end === count ? (column ? fullWidth - x : height - y) : row / side
    let offset = 0
    for (let i = first; i < end; i++) {
      const length = i === end - 1 ? side - offset : sizes[i] * scale / thickness
      blocks.push({
        x: (column ? x : x + offset) * aspect, y: column ? y + offset : y,
        w: (column ? thickness : length) * aspect, h: column ? length : thickness,
      })
      offset += length
    }
    if (column) x += thickness
    else y += thickness
    bands.push({ x: x * aspect, y, first, end, column })
  }

  // Each row or column moves one edge of the remaining rectangle inward.
  // Find the strip and then the entry without scanning thousands of files
  // on every pointer movement.
  function at(px: number, py: number) {
    if (px < 0 || py < 0 || px >= width || py >= height) return -1
    let lo = 0, hi = bands.length - 1
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (px < bands[mid].x || py < bands[mid].y) hi = mid
      else lo = mid + 1
    }
    const band = bands[lo]
    lo = band.first
    hi = band.end - 1
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      const box = blocks[mid]
      if (band.column ? py < box.y + box.h : px < box.x + box.w) hi = mid
      else lo = mid + 1
    }
    return lo
  }

  return { blocks, total, at }
}
