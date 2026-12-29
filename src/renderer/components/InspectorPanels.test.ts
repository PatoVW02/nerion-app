import React, { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { reviewCaches, visibleCacheGroups, type CacheGroup, type CacheItem } from '../utils/cache-groups'
import { reviewProjects } from '../utils/project-dependencies'
import { byAmount } from '../utils/cleanup-order'
import { categories, CleanOverview, type CategoryRow } from './CleanOverview'
import { smartReview } from '../utils/cleanup-review'
import { BuildCacheGroups, CacheRow } from './BuildCacheGroups'
import { MapItem, type MapActions } from './MapItems'
import { selectedAncestors } from '../utils/deletion-selection'
import { SmartCleanPanel } from './SmartCleanPanel'
import { DeveloperProjects } from './DeveloperProjects'
import { Downloads } from './Downloads'
import { InfoPanel } from './InfoPanel'
import { AnalysisAnswer } from './ItemGuidance'

const noop = () => {}
const homeDir = '/Users/example'
const entry = { path: homeDir + '/.gradle/caches/9.4.1/transforms', name: 'transforms', isDir: true, sizeKB: 800 }
const cache: CacheItem = {
  entry, guide: { kind: 'build', title: 'Gradle build cache', impact: 'Builds may take longer.' },
  evidence: {
    kind: 'pinned', versionName: 'Gradle 9.4.1', reason: 'A project uses this Gradle version.',
    matches: ['North', 'South', 'East'].map(name => {
      const root = homeDir + '/Development/' + name
      return { file: root + '/gradle.properties', owner: { id: root, root, name, marker: 'Git', changed: Date.now() / 1000 - 60 } }
    }),
  },
}
function gradle(item: CacheItem, days = 90, now = Date.now()) {
  return reviewCaches([{ id: 'gradle', type: 'tool', name: 'Gradle', items: [item],
    availableKB: item.blocked ? 0 : item.entry.sizeKB, sizeKB: item.entry.sizeKB, cacheDate: item.changed ?? null }], days, now)
}
const actions = { selected: new Set<string>(), onToggle: noop, onReveal: noop, onInfo: noop }
const info = {
  entry, homeDir, protection: null, settingsOpen: false, scanComplete: true,
  paired: false, escapeEnabled: true, isSelected: false, isPremium: false,
  onClose: noop, onToggleSelect: noop, onUpgrade: noop,
}

describe('Storage map selections', () => {
  beforeAll(() => { vi.stubGlobal('React', React) })
  afterAll(() => { vi.unstubAllGlobals() })

  it.each(['row', 'block'] as const)('shows the mixed state on a %s while protecting locked parents', layout => {
    const render = (selectedPaths: Set<string>, locked = false) => {
      const actions: MapActions = {
        selectedPaths, partialPaths: selectedAncestors(selectedPaths), homeDir, tones: new Map(), active: null,
        onNavigate: noop, onInfo: noop, onContextMenu: noop, onToggleSelect: noop, highlight: noop,
        protectionFor: () => locked ? { kind: 'locked', title: 'Locked', reason: 'Protected' } : null,
      }
      return renderToStaticMarkup(createElement(MapItem, { layout, entry, actions }))
    }
    const child = entry.path + '/log'
    const partial = render(new Set([child]))
    expect(partial).toContain('aria-pressed="mixed"')
    expect(partial).toContain('lucide-minus')
    expect(partial).not.toContain('Deselect transforms')
    const locked = render(new Set([child]), true)
    expect(locked).toContain('aria-pressed="mixed"')
    expect(locked).toContain('disabled=""')
    expect(locked).toContain('map-protected')
    expect(render(new Set([child, entry.path]))).toContain('aria-pressed="true"')
    expect(render(new Set([entry.path + '2/log']))).toContain('aria-pressed="false"')
  })
})

describe('Smart Clean and Info', () => {
  beforeAll(() => {
    vi.stubGlobal('React', React)
    vi.stubGlobal('navigator', { platform: 'MacIntel' })
  })
  afterAll(() => { vi.unstubAllGlobals() })

  it('orders measured suggestions, checks and keep groups before unmeasured categories', () => {
    const rows: CategoryRow[] = [
      { id: 'projects', priority: 'keep', amount: 9500, description: 'active', selected: 0 },
      { id: 'downloads', priority: 'check', amount: 3000, description: 'review', selected: 0 },
      { id: 'security', priority: 'check', description: 'none', selected: 0 },
      { id: 'caches', priority: 'suggested', amount: 400, description: 'inactive', selected: 0 },
      { id: 'standard', priority: 'suggested', amount: 500, description: 'logs', selected: 0 },
      { id: 'leftovers', priority: 'check', amount: 4000, description: 'manual', selected: 1 },
    ]
    const html = renderToStaticMarkup(createElement(CleanOverview, { rows: rows.sort(byAmount), open: noop, premium: true }))
    expect(rows.map(row => row.id)).toEqual(['standard', 'caches', 'leftovers', 'downloads', 'projects', 'security'])
    for (const key of Object.keys(categories)) expect(html).toContain('data-category="' + key + '"')
    expect(html).not.toContain('lucide-arrow-down')
  })

  it('counts only selectable items and drops unavailable categories, even with saved choices', () => {
    const unavailable = { ...entry, path: homeDir + '/busy-cache', sizeKB: 50000 }
    const blocked = { ...cache, entry: unavailable, blocked: 'Build running.' }
    const finding = { ...entry, path: homeDir + '/locked', id: 'locked', allocatedBytes: 819200,
      category: 'background-item' as const, risk: 'review' as const, summary: '', evidence: [], targetPath: null, recommendedAction: '' }
    const props: React.ComponentProps<typeof SmartCleanPanel> = {
      homeDir, rootPath: homeDir, onInspection: noop, escapeEnabled: false, cacheDays: 90, setCacheDays: noop,
      cacheGroups: gradle(blocked), overlapsReview: () => false, protectionFor: path => path === finding.path
        ? { kind: 'locked', title: 'Locked', reason: 'Managed by macOS.' } : null,
      systemEntries: [], devEntries: [], downloadEntries: [], downloadsPartial: false, projectGroups: [],
      fullTree: new Map(), allCleanable: new Map(), suspiciousFindings: [finding], securityAnalysis: 'complete',
      autoSelectDevDependencies: false, onInfo: noop, onRevealInFinder: noop, onReview: noop, isPremium: true,
      onClose: noop, onUpgrade: noop, confirmedDeletedPaths: new Set(), initialDraft: {
        automatic: new Set(), scan: new Set([entry.path, unavailable.path]), leftovers: new Set(),
        suspicious: new Set([finding.path]), idleDays: 90,
      },
    }
    const hidden = renderToStaticMarkup(createElement(SmartCleanPanel, props))
    expect(hidden).not.toContain('data-category=')
    expect(hidden).toContain('Nothing selected')
    const mixed = reviewCaches([{ id: 'mixed', type: 'tool', name: 'Gradle', items: [blocked, cache],
      sizeKB: 50800, availableKB: 800, cacheDate: null }], 90)
    const groups = [...mixed, ...gradle({ ...blocked, entry: { ...unavailable, path: homeDir + '/other' } })]
    const html = renderToStaticMarkup(createElement(SmartCleanPanel, { ...props, cacheGroups: groups }))
    expect(html.match(/data-category=/g)).toHaveLength(1)
    expect(html).toContain('data-category="caches"')
    expect(html).toContain('>1 group<')
    expect(html.match(/800 KB/g)).toHaveLength(2)
    expect(html.match(/>1 selected</g)).toHaveLength(2)
    const [row] = visibleCacheGroups(groups, 'all', '', props.initialDraft!.scan)
    const open = renderToStaticMarkup(createElement(CacheRow, { ...actions, row, open: true, toggle: noop }))
    expect(open.match(/type="checkbox"/g)).toHaveLength(1)
    expect(open).toContain('Keep for active projects')
    expect(open).not.toMatch(/busy-cache|excluded|disabled=/)
    const preview = renderToStaticMarkup(createElement(SmartCleanPanel, { ...props, isPremium: false, cacheGroups: groups }))
    expect(preview).toContain('Unlock Smart Clean')
    expect(preview).not.toMatch(/checkbox|1 selected/)
  })

  it('includes every cache and project group in the first render', () => {
    const groups = Array.from({ length: 23 }, (_, index): CacheGroup => ({
      id: String(index), type: 'tool', name: 'Tool ' + index, items: [cache], sizeKB: 100 - index,
      availableKB: 100 - index, cacheDate: null,
    }))
    const projects = reviewProjects(groups.map(g => ({
      id: g.id, root: homeDir + '/' + g.name, name: g.name, marker: 'Git', items: [], changed: null, sizeKB: g.sizeKB,
    })), 90)
    for (const html of [
      renderToStaticMarkup(createElement(BuildCacheGroups, { ...actions, groups: reviewCaches(groups, 90), days: 90, setDays: noop })),
      renderToStaticMarkup(createElement(DeveloperProjects, { ...actions, projects, days: 90, onDays: noop, onCaches: noop })),
    ]) {
      expect(html.match(/class="group-heading"/g)).toHaveLength(23)
      expect(html.indexOf('Tool 0')).toBeLessThan(html.indexOf('Tool 22'))
      expect(html).not.toMatch(/Show \d+ more/)
    }
  })

  it('shows the same advice for a fresh Gradle cache in Smart Clean, paired Info, standalone Info and Review', () => {
    const now = Date.now()
    const recent = { ...cache, changed: Math.floor(now / 1000) - 86400 }
    const groups = gradle(recent, 90, now)
    const [row] = visibleCacheGroups(groups, 'all', '', actions.selected)
    const [item] = row.items
    const smart = renderToStaticMarkup(createElement(CacheRow, { ...actions, row, open: true, toggle: noop }))
    expect(smart).toContain('data-tone="keep"')
    expect(smart).toMatch(/<summary><svg[^>]+lucide-chevron-right[^]*?<\/svg>Why this suggestion\?<\/summary>/)
    expect(smart).toContain('>Keep for active projects</span>')
    expect(smart).not.toContain('checked=""')
    for (const paired of [false, true]) {
      const panel = renderToStaticMarkup(createElement(InfoPanel, { ...info, paired, cache: item }))
      for (const html of [smart, panel]) {
        expect(html).toContain('Keep for active projects')
        expect(html).toContain('3 recently changed projects list Gradle 9.4.1.')
        expect(html).toContain('Rebuilding this cache may slow down your next build.')
        expect(html).not.toMatch(/Can be rebuilt|Suggested/)
      }
    }
    const request = smartReview([entry], new Set(), homeDir, [], groups, [], [])
    expect(request.hints?.get(entry.path)).toMatchObject({
      why: expect.stringContaining('recommends keeping'), detail: item.advice.detail, caution: true,
    })
  })

  it('keeps a shorter activity window in standalone Info and avoids treating old links as safe', () => {
    const now = Date.now() + 20 * 86400000
    const [row] = visibleCacheGroups(gradle(cache, 14, now), 'all', '', actions.selected)
    const smart = renderToStaticMarkup(createElement(CacheRow, { ...actions, row, open: true, toggle: noop }))
    const standalone = renderToStaticMarkup(createElement(InfoPanel, { ...info, cache: row.items[0] }))
    for (const html of [smart, standalone]) {
      expect(html).toContain('Check first')
      expect(html).not.toMatch(/Keep for active projects|Suggested|Can be rebuilt/)
    }
    expect(standalone).toContain('A project lists Gradle 9.4.1.')
  })

  it('lists every matching download and preserves the only checked item', () => {
    const rows = Array.from({ length: 30 }, (_, i) => {
      const name = 'Setup ' + i + '.dmg'
      const path = homeDir + '/Downloads/' + name
      return { entry: { path, name, isDir: false, sizeKB: 50 - i },
        file: { kind: 'image' as const, path, stamp: 'test', ageDays: 40 } }
    })
    const html = renderToStaticMarkup(createElement(Downloads, {
      ...actions, rows, checking: false, failed: false, limited: false, onCheck: noop, selected: new Set([rows[29].entry.path]),
    }))
    expect(html.match(/type="checkbox"/g)).toHaveLength(30)
    expect(html.match(/checked=""/g)).toHaveLength(1)
    expect(html).toContain('Setup 29.dmg')
    expect(html).not.toMatch(/Show \d+ more/)
  })

  it('puts the path and file details before advice and offers projects directly', () => {
    const html = renderToStaticMarkup(createElement(InfoPanel, { ...info, cache: gradle(cache)[0].items[0] })).replaceAll('<wbr/>', '')
    expect(html).toContain(entry.path)
    expect(html).toContain('Reading file details')
    expect(html.indexOf('transforms')).toBeLessThan(html.indexOf('>Location<'))
    expect(html.indexOf('>Location<')).toBeLessThan(html.indexOf(entry.path))
    expect(html.indexOf('Reading file details')).toBeLessThan(html.indexOf('Cleanup advice'))
    expect(html).toContain('Keep for active projects')
    expect(html).toContain('Related projects<span>3</span>')
    expect(html).not.toContain('<details')
    expect(html).not.toContain('gradle.properties')
  })

  it('keeps protection, partial scans, links and blocked cache warnings visible without AI', () => {
    const html = renderToStaticMarkup(createElement(InfoPanel, {
      ...info, scanComplete: false, entry: { ...entry, hardlinkDuplicate: true },
      cache: gradle({ ...cache, blocked: 'Build running.' })[0].items[0],
    }))
    expect(html).toContain('Build running.')
    expect(html).not.toMatch(/Scan incomplete|size may be too low/)
    expect(html).toContain('may free no space')
    expect(html).not.toContain('Add to ')
    const locked = renderToStaticMarkup(createElement(InfoPanel, {
      ...info, protection: { kind: 'locked', title: 'Locked', reason: 'Managed by macOS.' },
    }))
    expect(locked).toContain('Managed by macOS.')
    expect(locked).not.toContain('Add to ')
    expect(locked.indexOf('>Location<')).toBeLessThan(locked.indexOf('Managed by macOS.'))
  })

  it('distinguishes missing matches from linked projects and keeps cautions visible', () => {
    const html = renderToStaticMarkup(createElement(InfoPanel, {
      ...info, caution: 'database', cache: gradle({ ...cache, evidence: { kind: 'unknown', reason: 'No match found.', matches: [] } })[0].items[0],
    }))
    expect(html).not.toContain('Related projects')
    expect(html).toContain('No match found.')
    expect(html).toContain('a database or disk image')
    expect(html.indexOf('a database or disk image')).toBeLessThan(html.indexOf('<details'))
    expect(html).not.toContain('Add to ')
  })

  it.each([[], ['README.md', 'package.json']].map(files => ({ files })))('keeps impact, checks and sources in one disclosure for $files', ({ files }) => {
    const explanation = { purpose: 'A Gradle cache.', impact: 'Builds can take longer.', check: 'Check for running builds.' }
    const html = renderToStaticMarkup(createElement(AnalysisAnswer, {
      result: { ok: true, model: 'model-id', explanation, contextFiles: files },
    }))
    expect(html).toContain('<p>A Gradle cache.</p><details>')
    expect(html.match(/<details/g)).toHaveLength(1)
    expect(html).toContain(files.length ? 'Used 2 files' : 'File details only')
    const details = html.split('</summary>')[1]
    for (const text of [...files, explanation.impact, explanation.check]) expect(details).toContain(text)
    expect(html).not.toContain('model-id')
    expect(html.includes('<small>')).toBe(files.length > 0)
  })
})
