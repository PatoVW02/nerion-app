import React, { createElement, type ComponentProps } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { DiskEntry, ScanSummaryV1 } from '../types'
import { BottomBar } from './BottomBar'
import { ScanOverview } from './ScanOverview'

const summary: ScanSummaryV1 = {
  protocolVersion: 1, event: 'summary', scanId: 'scan', rootId: null, complete: true,
  cancelled: false, entryCount: 10, issueCount: 0, rootsCompleted: 1, rootsRequested: 1,
  fatalError: null, securityAnalysis: 'disabled', suspiciousCount: 0,
}
const noop = () => {}
function folder(name: string, mb: number): DiskEntry {
  return { name, path: '/' + name, isDir: true, sizeKB: mb * 1024 }
}
function overview(changes: Partial<ComponentProps<typeof ScanOverview>> = {}) {
  return renderToStaticMarkup(createElement(ScanOverview, {
    homeDir: '/Users/demo', scope: 'Startup disk', scanName: 'Deep Scan', scanning: false, scannedCount: 10,
    summary, issues: [], protectedOnly: false, windows: false, premium: true, permanent: false,
    draft: false, cleaning: false, changed: false,
    entries: [folder('Small', 1), folder('Music', 40), folder('Code', 80), folder('Photos', 10), folder('Books', 2)],
    temporary: [folder('Cache', 3), folder('Other', 4)],
    coverage: { total: 10240, totals: { quick: 7168, check: 3072, keep: 0 }, lines: [],
      partial: false, limitedProjects: false, running: 0 },
    onExplore: noop, onMap: noop, onReview: noop, onBreakdown: noop, onRetry: noop, ...changes,
  }))
}

describe('scan overview', () => {
  beforeAll(() => {
    vi.stubGlobal('React', React)
    vi.stubGlobal('navigator', { platform: 'MacIntel' })
  })
  afterAll(() => { vi.unstubAllGlobals() })

  it.each(['Quick Scan', 'Deep Scan'])('leads with the largest items in %s, separate from cache review', scanName => {
    const page = overview({ scanName })
    expect(page).toContain(scanName)
    expect(page).toMatch(/<h1>Top storage items<\/h1>.*View all.*Code.*Music.*Photos.*Books.*7.0 MB.*to review/)
    expect(page).toContain('width:50%')
    expect(page).toContain('10.0 MB in app caches')
    expect(page).toContain('See breakdown')
    expect(page).toContain('Review caches')
    expect(page).not.toMatch(/Small|Smart Clean|outside quick review/)
  })

  it('respects saved choices, the open side panel and preview access', () => {
    const empty = overview({ draft: true, temporary: [] })
    expect(empty).toContain('No caches selected')
    expect(empty).toContain('See breakdown')
    expect(empty).not.toContain('Review caches')
    expect(overview({ premium: false })).not.toContain('Review caches')
    expect(overview({ cleaning: true })).toContain('Top storage items')
    expect(overview({ cleaning: true })).toContain('See breakdown')
    expect(overview({ cleaning: true })).toContain('selected')
    expect(overview({ cleaning: true })).not.toMatch(/Review caches|to review/)
    expect(overview({ coverage: null, temporary: [] })).not.toContain('quick-review')
  })

  it('offers resume in the bottom bar when a saved review is closed', () => {
    const footer = (cleaning: boolean, premium = true) => renderToStaticMarkup(createElement(BottomBar, {
      scanName: 'Deep Scan', view: 'overview', scanning: false, scannedCount: 10, estimatedItems: null,
      draft: true, cleaning, premium, canRescan: true, onView: noop, onScan: noop, onCancelScan: noop,
      onOptions: noop, onSmartClean: noop,
    }))
    expect(footer(false)).toContain('Resume Smart Clean')
    expect(footer(true)).not.toContain('Resume Smart Clean')
    expect(footer(false, false)).toContain('Preview Smart Clean')
  })

  it('keeps permanent deletion visible and labels temporary files on Windows', () => {
    expect(overview({ permanent: true })).toMatch(/<p class="scan-caution">Permanent deletion is on/)
    const windows = overview({ windows: true, coverage: null })
    expect(windows).toContain('Review temporary files')
    expect(windows).toContain('Recycle Bin')
    expect(windows).not.toMatch(/caches|See breakdown/)
  })

  it('keeps access to scan reports and distinguishes locked folders', () => {
    const partial = { ...summary, complete: false, issueCount: 1 }
    expect(overview({ summary: partial })).toContain('Partial results')
    const locked = overview({ summary: partial, protectedOnly: true })
    expect(locked).toContain('Scan report · Locked folders skipped')
    expect(locked).not.toContain('Partial results')
    const failed = overview({ summary: { ...partial, fatalError: 'Drive unavailable' } })
    expect(failed).toMatch(/Scan report.*Scan stopped.*Scan again/)
    expect(failed).not.toContain('Review caches')
  })

  it('offers recovery and avoids stale suggestions during scans and after cleanup', () => {
    expect(overview({ entries: [], temporary: [], coverage: null })).toMatch(/No files found.*Scan again/)
    expect(overview({ entries: [folder('Music', 10)] })).toContain('Open map')
    const cancelled = overview({ summary: { ...summary, complete: false, cancelled: true } })
    expect(cancelled).toMatch(/Scan cancelled.*Scan again/)
    expect(cancelled).not.toContain('Review caches')
    const running = overview({ scanning: true })
    expect(running).toContain('Explore storage map')
    const cleaned = overview({ changed: true })
    expect(cleaned).toMatch(/Cleanup finished.*Scan again/)
    for (const page of [running, cleaned]) expect(page).not.toMatch(/Top storage items|Review caches|See breakdown/)
  })
})
