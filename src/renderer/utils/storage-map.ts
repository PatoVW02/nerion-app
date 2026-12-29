import type { DiskEntry } from '../types'

// Geometry is in CSS pixels. Leave enough room for a useful label, a size
// and an independent control. Never squeeze the tail into unclickable strips.
export const MAP_GAP = 6
const MIN_WIDTH = 118
const MIN_HEIGHT = 68
const LIMIT = 120
const ASPECT = 1.58
export type MapRect = { x: number; y: number; w: number; h: number }

// Keep the group the user opened even if later batches move the boundary.
// Siblings share a parent, so only multi-folder Quick Scan needs full paths.
export function smallerItemFilter(entries: readonly DiskEntry[], start: number, virtualRoot: boolean) {
  const key = (entry: DiskEntry) => virtualRoot ? entry.path : entry.name
  const members = new Set<string>()
  for (let i = start; i < entries.length; i++) members.add(key(entries[i]))
  return (entry: DiskEntry) => members.has(key(entry))
}

export function share(size: number, total: number) {
  if (!size || !total) return '0%'
  if (size === total) return '100%'
  const percent = size / total * 100
  if (percent < .1) return '<0.1%'
  if (percent >= 99.95) return '>99.9%'
  return Number(percent.toFixed(1)) + '%'
}

// Squarify in a slightly narrower coordinate space to prefer rectangles
// that can accommodate filenames. Input is already ordered largest first.
function pack(weights: number[], count: number, width: number, height: number): MapRect[] | null {
  const fullWidth = (width + MAP_GAP) / ASPECT
  const fullHeight = height + MAP_GAP
  const area = fullWidth * fullHeight
  let sum = 0
  for (let i = 0; i < count; ++i) sum += weights[i]
  const sizes = weights.slice(0, count).map(value => value / sum * area)
  if (count > 1 && sizes[count - 1] * ASPECT < (MIN_WIDTH + MAP_GAP) * (MIN_HEIGHT + MAP_GAP)) return null
  const rects: MapRect[] = []
  let x = 0, y = 0
  while (rects.length < count) {
    const horizontal = fullWidth - x >= fullHeight - y
    const side = horizontal ? fullHeight - y : fullWidth - x
    const first = rects.length
    let end = first, row = 0, ratio = Infinity
    while (end < count) {
      const next = row + sizes[end]
      const thickness = next / side
      const worst = Math.max(sizes[first] / (thickness * thickness), thickness * thickness / sizes[end])
      if (worst > ratio) break
      ratio = worst
      row = next
      end++
    }
    const thickness = row / side
    let offset = 0
    for (let i = first; i < end; ++i) {
      const length = sizes[i] / thickness
      const left = (horizontal ? x : x + offset) * ASPECT
      const top = horizontal ? y + offset : y
      const right = left + (horizontal ? thickness : length) * ASPECT
      const bottom = top + (horizontal ? length : thickness)
      const w = Math.round(right) - Math.round(left) - MAP_GAP
      const h = Math.round(bottom) - Math.round(top) - MAP_GAP
      if (count > 1 && (w < MIN_WIDTH || h < MIN_HEIGHT)) return null
      rects.push({ x: Math.round(left), y: Math.round(top), w, h })
      offset += length
    }
    if (horizontal) x += thickness
    else y += thickness
  }
  return rects
}

export type StorageLayout = {
  blocks: MapRect[]
  shelfHeight: number
  previews: number
  remaining: number
}

// Keep the measured sizes separate from the layout weights. The detail
// slider changes only relative tile area. The drawer always contains every
// remaining item, including entries beyond the old 1,500-block cutoff.
export function mapLayout(entries: readonly DiskEntry[], width: number, height: number, detail: number): StorageLayout {
  width = Math.floor(width)
  height = Math.floor(height)
  const n = entries.length
  if (!n || width < 1 || height < 1) return { blocks: [], shelfHeight: 0, previews: 0, remaining: n }
  const power = 1 - Math.max(0, Math.min(detail, 1))
  const limit = Math.min(n, LIMIT, Math.max(1, Math.floor((width + MAP_GAP) * (height + MAP_GAP) /
    ((MIN_WIDTH + MAP_GAP) * (MIN_HEIGHT + MAP_GAP)))))
  const weights = entries.slice(0, limit).map(entry => Math.pow(Math.max(1, entry.sizeKB), power))
  if (n <= limit) {
    const all = pack(weights, n, width, height)
    if (all) return { blocks: all, shelfHeight: 0, previews: 0, remaining: 0 }
  }
  // Keep a visible, separate row for small items instead of inventing area
  // for them. On a short split view, offer the same list in one button.
  const shelfHeight = height >= 218 ? 105 : height >= 120 ? 44 : height >= 94 ? 34 : height
  const room = height - shelfHeight
  let blocks: MapRect[] = []
  if (room > 0) {
    for (let count = Math.min(limit, n - 1); count > 0; --count) {
      const fits = pack(weights, count, width, room)
      if (fits) { blocks = fits; break }
    }
  }
  const remaining = n - blocks.length
  const previews = shelfHeight === 105 && room > 0
    ? Math.min(remaining, Math.max(1, Math.floor((width + MAP_GAP) / 177))) : 0
  return { blocks, shelfHeight, previews, remaining }
}
