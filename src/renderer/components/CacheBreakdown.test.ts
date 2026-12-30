import React, { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { CacheBreakdown } from './CacheBreakdown'
import { cacheSelection, type CacheCoverage } from '../utils/cache-coverage'

const noop = () => {}
const entry = (name: string) => ({ name, sizeKB: 50, path: '/Users/test/Library/Caches/' + name, isDir: true })
const quick = [entry('Alpha'), entry('Beta')]
const coverage: CacheCoverage = {
  total: 300, totals: { quick: 100, check: 0, keep: 200 }, limitedProjects: false, partial: false, running: 100,
  lines: [
    { bucket: 'keep', name: 'Open app', locked: true, sizeKB: 100, reason: 'Quit to recheck.', entries: [], unavailable: [entry('Busy')] },
    { bucket: 'quick', name: 'App caches', sizeKB: 100, reason: 'Can be rebuilt.', entries: quick, unavailable: [] },
    ...['Swift', 'CocoaPods'].map(name => ({ bucket: 'keep' as const, name, sizeKB: 50, reason: 'Active projects.',
      entries: [entry(name)], unavailable: [] })),
  ],
}
function render(paths: string[], premium = true) {
  const selected = new Set(paths)
  return renderToStaticMarkup(createElement(CacheBreakdown, {
    coverage, selected, choices: cacheSelection(coverage, selected, new Map()), premium,
    onBack: noop, onReview: noop, onChoose: noop, onRefresh: noop, onUpgrade: noop,
  }))
}

describe('cache breakdown', () => {
  beforeAll(() => { vi.stubGlobal('React', React) })
  afterAll(() => vi.unstubAllGlobals())
  it('orders the groups, explains a shared reason once and keeps locked items out of selection', () => {
    const page = render([quick[0].path])
    expect(page).toMatch(/Recommended.*Better to keep.*Unavailable/)
    expect(page.match(/Active projects\./g)).toHaveLength(1)
    expect(page.match(/role="checkbox"/g)).toHaveLength(3)
    expect(page).toContain('aria-checked="mixed"')
    expect(page).toContain('50 KB</strong> · 1 selected')
    expect(page).toContain('Quit to recheck.')
    expect(page).not.toContain('Show more')
  })
  it('supports clearing and restoring suggestions, with review gated by Premium', () => {
    expect(render([])).toMatch(/Nothing selected.*Use recommended.*disabled="".*Review caches/)
    const preview = render(quick.map(item => item.path), false)
    expect(preview).toContain('Unlock Premium review')
    expect(preview).not.toContain('Review caches')
  })
})
