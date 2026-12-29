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

// Shrink the gutter with the tile. Auto measures the clickable area left
// after painting the same gutter in the DOM and on the canvas.
export function tileGap(rect: MapRect) {
  return Math.min(3, rect.w * .04, rect.h * .04)
}

const DETAIL_STEPS = 20
const TILE_LENGTH = 60
const TILE_WIDTH = 32
const TARGET_AREA = TILE_LENGTH * TILE_WIDTH

// Null follows the folder and viewport. A numeric override, including zero,
// stays at the requested setting even when a scan batch changes the sizes.
export function mapLayout(entries: readonly DiskEntry[], width: number, height: number, detail: number | null = null) {
  const count = entries.length
  const total = entries.reduce((sum, entry) => sum + entry.sizeKB, 0)
  if (width <= 0 || height <= 0 || !total) return { blocks: [] as MapRect[], total, detail: 0, at: () => -1 }

  // Blend each file's actual share with its share at maximum detail. Both
  // are increasing functions of bytes, so order and ties survive zooming.
  // The displayed sizes and percentages always use the original entries.
  const smallest = entries[count - 1].sizeKB
  const uniform = entries[0].sizeKB === smallest
  const weights = new Float64Array(count)
  let expanded: Float64Array | undefined
  function expandedShares() {
    if (expanded) return expanded
    expanded = new Float64Array(count)
    let sum = 0
    for (let i = 0; i < count; i++) {
      expanded[i] = entries[i].sizeKB ** .15
      sum += expanded[i]
    }
    for (let i = 0; i < count; i++) expanded[i] /= sum
    return expanded
  }
  function layout(level: number) {
    if (!level) {
      for (let i = 0; i < count; i++) weights[i] = entries[i].sizeKB / total
    } else {
      const shares = expandedShares()
      const actual = (1 - level) / total
      for (let i = 0; i < count; i++) weights[i] = actual * entries[i].sizeKB + level * shares[i]
    }
    return { ...pack(weights, width, height), total, detail: level }
  }
  if (uniform) return layout(0)
  if (detail !== null) return layout(Math.min(1, Math.max(0, detail)))

  // In a dense folder a full-size target for every entry is impossible.
  // Aim for a quarter of the average tile area, retaining most of the
  // original scale. Use one layout, even for tens of thousands of entries.
  if (count > MAP_CONTROLS) {
    const target = Math.min(TARGET_AREA / (width * height), .25 / count)
    const raw = smallest / total
    if (raw >= target) return layout(0)
    const gain = expandedShares()[count - 1] - raw
    return layout(gain > 0 ? Math.min(.35, Math.ceil((target - raw) / gain * DETAIL_STEPS) / DETAIL_STEPS) : 0)
  }

  // Aim for a 60 × 32 tile in either orientation, up to a quarter of
  // the average area available per item if the window is crowded.
  // Test real shapes. A long thin strip can have ample area and still be
  // hard to hit. Repacking can change axes, so a binary search can skip fits.
  const room = Math.min(1, Math.sqrt(width * height / (count * 4 * TARGET_AREA)))
  let best = layout(0)
  let bestFit = -1
  for (let i = 0; i <= DETAIL_STEPS; i++) {
    const candidate = i === 0 ? best : layout(i / DETAIL_STEPS)
    let fit = 1
    for (const box of candidate.blocks) {
      const gap = 2 * tileGap(box)
      const length = Math.max(box.w, box.h) - gap
      const thickness = Math.min(box.w, box.h) - gap
      fit = Math.min(fit, length / (TILE_LENGTH * room), thickness / (TILE_WIDTH * room))
    }
    if (fit >= 1) return candidate
    if (fit > bestFit) {
      best = candidate
      bestFit = fit
    }
  }
  return best
}

// Squarify the complete, size-sorted folder. Keep fractional edges until
// paint so tiny entries still contribute their share.
function pack(sizes: Float64Array, width: number, height: number) {
  const blocks: MapRect[] = []
  const bands: Band[] = []
  const count = sizes.length
  const aspect = 1.4
  const fullWidth = width / aspect
  const scale = fullWidth * height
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

  return { blocks, at }
}
