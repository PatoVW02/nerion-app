import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ScanSummaryV1 } from '../../shared/contracts'
import { createPace, remainingTime, ScanTotals } from './scan-progress'

const a = 'a'.repeat(64)
const b = 'b'.repeat(64)
const summary: ScanSummaryV1 = {
  protocolVersion: 1, event: 'summary', scanId: 'sample', rootId: null,
  complete: true, cancelled: false, fatalError: null, issueCount: 0, entryCount: 1000,
  rootsRequested: 2, rootsCompleted: 2, securityAnalysis: 'disabled', suspiciousCount: 0,
}

function storage() {
  let saved = ''
  vi.stubGlobal('localStorage', {
    getItem: () => saved,
    setItem: (_key: string, value: string) => { saved = value },
  })
  return () => saved
}

function previousScan(change: Partial<ScanSummaryV1> = {}) {
  const scan = new ScanTotals()
  scan.update({ keys: [a, b], finished: [950, 50] })
  scan.remember({ ...summary, ...change })
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('estimated work', () => {
  it('weights roots by items, independent of order, and adjusts for changed roots', () => {
    const read = storage()
    previousScan()
    expect(Object.keys(JSON.parse(read())[0]).sort()).toEqual(['day', 'items', 'key'])
    const next = new ScanTotals()
    next.update({ keys: [b, a], finished: [] })
    expect(next.expected).toBe(1000)
    next.update({ keys: [b, a], finished: [0] })
    expect(next.expected).toBe(950)
    next.update({ keys: [a], finished: [], volumeItems: 123 })
    expect(next.expected).toBe(950)
  })

  it('uses a rough startup disk count only without a previous scan', () => {
    storage()
    const scan = new ScanTotals()
    scan.update({ keys: [a], finished: [], volumeItems: 12500 })
    expect(scan.expected).toBe(12500)
  })

  it('can estimate after a new root finishes and the remaining work is known', () => {
    storage()
    previousScan()
    const scan = new ScanTotals()
    const keys = ['c'.repeat(64), b]
    scan.update({ keys, finished: [] })
    expect(scan.expected).toBeNull()
    scan.update({ keys, finished: [80] })
    expect(scan.expected).toBe(130)
  })

  it('learns from a normal deep scan that skipped locked locations', () => {
    storage()
    previousScan({ complete: false, issueCount: 7 })
    const scan = new ScanTotals()
    scan.update({ keys: [a], finished: [] })
    expect(scan.expected).toBe(950)
  })

  it.each([{ cancelled: true }, { fatalError: 'Failed' }, { rootsCompleted: 1 }, { entryCount: 101 }])(
    'does not remember invalid results %o', change => {
      const read = storage()
      previousScan(change)
      expect(read()).toBe('')
    },
  )

  it('ignores old and malformed data and works if storage is blocked', () => {
    storage()
    vi.useFakeTimers()
    previousScan()
    vi.advanceTimersByTime(31 * 86400000)
    const old = new ScanTotals()
    old.update({ keys: [a], finished: [] })
    expect(old.expected).toBeNull()
    vi.stubGlobal('localStorage', { getItem: () => 'broken' })
    expect(() => previousScan()).not.toThrow()
    vi.stubGlobal('localStorage', undefined)
    expect(() => previousScan()).not.toThrow()
  })
})

describe('live pace', () => {
  it('uses elapsed seconds, not the number of timer callbacks', () => {
    const tick = createPace()
    expect(tick(0, null, 0)).toEqual({ percent: null, label: 'Estimating…' })
    expect(tick(100, 1000, 1)).toEqual({ percent: 10, label: 'About 10 sec left' })
    expect(tick(500, 1000, 5)).toEqual({ percent: 50, label: 'About 5 sec left' })
    expect(tick(600, 2000, 6).percent).toBe(50)
    expect(createPace()(100, 1000, 1).percent).toBe(10)
  })

  it('withdraws stale times and never reports completion before the final batch', () => {
    const tick = createPace()
    expect(tick(500, 1000, 5).percent).toBe(50)
    expect(tick(500, 1000, 10).label).toBe('Estimating…')
    expect(tick(999, 1000, 14)).toEqual({ percent: 99, label: 'A few seconds left' })
    expect(tick(1000, 1000, 15).percent).toBeNull()
    expect(tick(1100, 1000, 16).percent).toBeNull()
  })

  it('rounds to simple units instead of promising an exact countdown', () => {
    expect(remainingTime(18)).toBe('About 20 sec left')
    expect(remainingTime(63)).toBe('About 1 min left')
    expect(remainingTime(3750)).toBe('About 1 hr left')
  })
})
