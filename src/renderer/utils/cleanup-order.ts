// Sort by the number the user actually sees, before taking the first page.
// A category we haven't checked yet belongs after even a measured zero.
export function byAmount(a: { amount?: number }, b: { amount?: number }) {
  return (b.amount ?? -1) - (a.amount ?? -1)
}
type Sized = { sizeKB: number; id?: string; path?: string }
export function bySize(a: Sized, b: Sized) {
  return b.sizeKB - a.sizeKB || (a.id ?? a.path ?? '').localeCompare(b.id ?? b.path ?? '')
}
export function byEntrySize(a: { entry: Sized }, b: { entry: Sized }) {
  return bySize(a.entry, b.entry)
}
