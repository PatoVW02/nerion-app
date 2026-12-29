// Selection never affects the order. Within each tier use the visible size.
export type CleanupPriority = 'suggested' | 'check' | 'keep'
const rank = { suggested: 0, check: 1, keep: 2 }
export function byPriority(a: CleanupPriority, b: CleanupPriority) {
  return rank[a] - rank[b]
}

// A category we haven't checked yet belongs after even a measured zero.
type Measured = { priority: CleanupPriority; amount?: number }
export function byAmount(a: Measured, b: Measured) {
  return Number(a.amount == null) - Number(b.amount == null) ||
    byPriority(a.priority, b.priority) || (b.amount ?? -1) - (a.amount ?? -1)
}
type Sized = { sizeKB: number; id?: string; path?: string }
export function bySize(a: Sized, b: Sized) {
  return b.sizeKB - a.sizeKB || (a.id ?? a.path ?? '').localeCompare(b.id ?? b.path ?? '')
}
export function byEntrySize(a: { entry: Sized }, b: { entry: Sized }) {
  return bySize(a.entry, b.entry)
}
