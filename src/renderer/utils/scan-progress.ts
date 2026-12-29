import type { ScanSummaryV1, ScanWork } from '../../shared/contracts'

const KEY = 'nerion:scan-counts-v1'
const DAY = 86_400_000
const MAX_ROOTS = 64
type Count = { key: string; items: number; day: number }

function readCounts(day: number): Count[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(KEY) || '[]')
    if (!Array.isArray(data)) return []
    return data.slice(-MAX_ROOTS).filter(row => row && typeof row.key === 'string' &&
      /^[a-f0-9]{64}$/.test(row.key) && Number.isSafeInteger(row.items) && row.items >= 0 &&
      Number.isInteger(row.day) && row.day <= day && row.day >= day - 30)
  } catch { return [] }
}

// A root's weight is its item count. Swap predictions for measured counts
// as roots finish so a cache that was cleared contributes only its real work.
export class ScanTotals {
  private readonly day = Math.floor(Date.now() / DAY)
  private readonly counts = new Map(readCounts(this.day).map(row => [row.key, row]))
  private work?: ScanWork
  expected: number | null = null

  update(work: ScanWork) {
    this.work = work
    let total = 0
    for (const [i, key] of work.keys.entries()) {
      const items = work.finished[i] ?? this.counts.get(key)?.items ?? work.volumeItems
      if (items == null) {
        this.expected = null
        return
      }
      total += items
    }
    this.expected = total || null
  }

  remember(summary: ScanSummaryV1) {
    const work = this.work
    // A full disk can have locked locations. A normal end with skips is
    // useful for timing, but interruptions and failed roots are not.
    if (!work || summary.cancelled || summary.fatalError || summary.rootsCompleted !== work.keys.length ||
        work.keys.length !== work.finished.length || summary.entryCount === 0 ||
        work.finished.reduce((n, count) => n + count, 0) !== summary.entryCount) return
    work.keys.forEach((key, i) => {
      this.counts.delete(key)
      this.counts.set(key, { key, items: work.finished[i], day: this.day })
    })
    try { localStorage.setItem(KEY, JSON.stringify([...this.counts.values()].slice(-MAX_ROOTS))) }
    catch { /* Estimates are optional. Storage must never block results. */ }
  }
}

export function remainingTime(seconds: number): string {
  if (seconds < 5) return 'A few seconds left'
  if (seconds < 55) return 'About ' + Math.round(seconds / 5) * 5 + ' sec left'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return 'About ' + minutes + ' min left'
  return 'About ' + Math.round(minutes / 60) + ' hr left'
}

// Measured only on the footer's one-second tick. Never track individual files.
export function createPace() {
  let lastCount = 0
  let lastChange = 0
  let rate = 0
  let highest = 0
  return (count: number, total: number | null, seconds: number) => {
    if (count > lastCount && seconds > lastChange) {
      const current = (count - lastCount) / (seconds - lastChange)
      rate = rate ? rate * .8 + current * .2 : current
      lastChange = seconds
      lastCount = count
    }
    // More items than expected: switch to activity instead of sitting at
    // 99% or inventing a countdown. Only a final summary ends a scan.
    if (!total || count >= total) {
      return { percent: null, label: total ? 'More items found…' : 'Estimating…' }
    }
    highest = Math.max(highest, Math.floor(100 * count / total))
    const pace = seconds > 0 ? (rate + count / seconds) / 2 : 0
    const label = !pace || seconds - lastChange >= 4
      ? 'Estimating…'
      : remainingTime((total - count) / pace)
    return { percent: Math.min(99, highest), label }
  }
}
