import React, { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { CacheGroup, CacheItem } from '../utils/cache-groups'
import { reviewProjects } from '../utils/project-dependencies'
import { BuildCacheGroups } from './BuildCacheGroups'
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
    kind: 'pinned', reason: 'A project uses this Gradle version.',
    matches: ['North', 'South', 'East'].map(name => {
      const root = homeDir + '/Development/' + name
      return { file: root + '/gradle.properties', owner: { id: root, root, name, marker: 'Git', changed: Date.now() / 1000 - 60 } }
    }),
  },
}
const actions = { selected: new Set<string>(), disabled: false, onToggle: noop, onReveal: noop, onInfo: noop }
const info = {
  entry, homeDir, protection: null, settingsOpen: false, scanComplete: true,
  paired: false, escapeEnabled: true, isSelected: false, isPremium: false,
  onClose: noop, onToggleSelect: noop, onUpgrade: noop,
}

describe('Smart Clean and Info', () => {
  beforeAll(() => {
    vi.stubGlobal('React', React)
    vi.stubGlobal('navigator', { platform: 'MacIntel' })
  })
  afterAll(() => { vi.unstubAllGlobals() })

  it('includes every cache and project group in the first render', () => {
    const groups = Array.from({ length: 23 }, (_, index): CacheGroup => ({
      id: String(index), type: 'tool', name: 'Tool ' + index, items: [cache], sizeKB: 100 - index,
      availableKB: 100 - index, cacheDate: null,
    }))
    const projects = reviewProjects(groups.map(g => ({
      id: g.id, root: homeDir + '/' + g.name, name: g.name, marker: 'Git', items: [], changed: null, sizeKB: g.sizeKB,
    })), 90)
    for (const html of [
      renderToStaticMarkup(createElement(BuildCacheGroups, { ...actions, groups, days: 90, setDays: noop })),
      renderToStaticMarkup(createElement(DeveloperProjects, { ...actions, projects, days: 90, onDays: noop, onCaches: noop })),
    ]) {
      expect(html.match(/class="group-heading"/g)).toHaveLength(23)
      expect(html.indexOf('Tool 0')).toBeLessThan(html.indexOf('Tool 22'))
      expect(html).not.toMatch(/Show \d+ more/)
    }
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
    const html = renderToStaticMarkup(createElement(InfoPanel, { ...info, cache })).replaceAll('<wbr/>', '')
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
      cache: { ...cache, blocked: 'Build running.', evidence: undefined },
    }))
    expect(html).toContain('Build running.')
    expect(html).toContain('Scan incomplete')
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
      ...info, caution: 'database', cache: { ...cache, evidence: { kind: 'unknown', reason: 'No match found.', matches: [] } },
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
    for (const text of [...files, 'model-id', explanation.impact, explanation.check]) expect(details).toContain(text)
  })
})
