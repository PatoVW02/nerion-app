import { describe, expect, it } from 'vitest'
import type { AppLeftover, DiskEntry } from '../types'
import type { CleanupPreviewItem } from '../../shared/contracts'
import { reviewGroups, reviewTotals, selectableLeftovers, smartReview } from './cleanup-review'

const home = '/Users/test'
const entry = (path: string, isDir = false): DiskEntry => ({
  path: home + '/' + path, name: path.split('/').pop()!, sizeKB: 400, isDir,
})
const preview = (e: DiskEntry, data: Partial<CleanupPreviewItem> = {}): CleanupPreviewItem => ({
  path: e.path, disposition: 'trash', contentsOnly: false, alreadyInTrash: false, ...data,
})
const a = entry('Downloads/Archive.zip')
const b = entry('Downloads/Document.pdf')
const old = entry('.Trash/Image.png')

describe('review selection and recovery', () => {
  it('only offers leftovers that can be selected in full, including secondary locations', () => {
    const artifact = (name: string) => ({ ...entry('Library/' + name), allocatedBytes: 409600,
      location: 'Library', sizeComplete: true })
    const first = artifact('Cache')
    const second = artifact('Preferences')
    const group: AppLeftover = { ...first, id: 'app', appName: 'App', bundleId: null, confidence: 'recommended',
      allocatedBytes: 819200, sizeKB: 800, evidence: [], installedConflicts: [], complete: true, artifacts: [first, second] }
    const choices: AppLeftover[] = [group, { ...group, id: 'manual', confidence: 'review' }, { ...group, id: 'empty', artifacts: [] }]
    const allow = () => false
    expect(selectableLeftovers(choices, allow, new Set())).toEqual([group])
    for (const { path } of group.artifacts) {
      expect(selectableLeftovers(choices, p => p === path, new Set())).toEqual([])
      expect(selectableLeftovers(choices, allow, new Set([path]))).toEqual([])
    }
  })

  it('does not justify a download using age or a stale automatic flag', () => {
    const request = smartReview([a, b], new Set([a.path]), home, [], [], [], [])
    const groups = reviewGroups(request, { deleteImmediately: false, items: [preview(b), preview(a)] }, home)
    expect(groups).toHaveLength(1)
    expect(groups[0].why).toContain('You selected')
    expect(groups[0].caution).toBe(true)
  })

  it('includes only selected download checks and identifies which identical file stays', () => {
    const duplicate = { kind: 'duplicate' as const, path: b.path, keeper: home + '/Downloads/Keep.pdf',
      stamp: 'b', keeperStamp: 'c', ageDays: 4 }
    const request = smartReview([b], new Set(), home, [], [], [], [],
      [duplicate, { kind: 'installer', path: a.path, ageDays: 39, stamp: 'a' }])
    expect(request.checks).toEqual([duplicate])
    const groups = reviewGroups(request, { deleteImmediately: false, items: [preview(b)] }, home)
    expect(groups[0].why).toContain('Keeping Keep.pdf')
    expect(groups[0].rows[0].detail).toContain(duplicate.keeper)
  })

  it('splits immediate recovery from delayed recovery, excludes skipped rows and recalculates on deselection', () => {
    const groups = reviewGroups({ entries: [a, b, old], source: 'files' }, {
      deleteImmediately: false, items: [
        preview(a, { allocatedBytes: 1024 }), preview(b, { disposition: 'unavailable', problem: 'Already missing' }),
        preview(old, { disposition: 'permanent', alreadyInTrash: true, allocatedBytes: 2048 }),
      ],
    }, home)
    expect(groups.map(g => g.disposition)).toEqual(['permanent', 'trash', 'unavailable'])
    expect(groups[0].why).toContain('file browser')
    const rows = groups.flatMap(g => g.rows)
    const selected = new Set(rows.map(r => r.path))
    expect(reviewTotals(rows, selected)).toMatchObject({ now: 2048, later: 1024, permanent: 1, trash: 1 })
    selected.delete(old.path)
    expect(reviewTotals(rows, selected)).toMatchObject({ now: 0, later: 1024, permanent: 0, trash: 1 })
  })

  it('never double counts a nested target, and labels large-folder scan fallback', () => {
    const dir = entry('Downloads', true)
    const rows = reviewGroups({ entries: [a, dir, dir], source: 'background' }, {
      deleteImmediately: true, items: [
        preview(dir, { disposition: 'permanent', contentsOnly: true }),
        preview(a, { disposition: 'permanent', allocatedBytes: 0, shared: [{ id: 0, seen: 1, count: 2, bytes: 500 }] }),
      ],
    }, home).flatMap(g => g.rows)
    expect(rows).toHaveLength(2)
    expect(rows.find(row => row.path === dir.path)).toMatchObject({ fallback: true, bytes: 400 * 1024 })
    expect(rows.find(row => row.path === a.path)).toMatchObject({ fallback: false, bytes: 0 })
    expect(reviewTotals(rows, new Set([dir.path, a.path]))).toMatchObject({
      covered: new Set([a.path]), now: 400 * 1024, later: 0, permanent: 1,
    })
    expect(reviewTotals(rows, new Set([a.path]))).toMatchObject({ now: 0, permanent: 1 })
  })

  it('counts shared data once when all links are included, using the later of the two actions', () => {
    const shared = [{ id: 1, seen: 1, count: 2, bytes: 8192 }]
    const rows = reviewGroups({ entries: [a, old], source: 'files' }, {
      deleteImmediately: false, items: [
        preview(old, { disposition: 'permanent', alreadyInTrash: true, allocatedBytes: 0, shared }),
        preview(a, { allocatedBytes: 0, shared }),
      ],
    }, home).flatMap(g => g.rows)
    expect(reviewTotals(rows, new Set([a.path]))).toMatchObject({ now: 0, later: 0 })
    expect(reviewTotals(rows, new Set([old.path, a.path]))).toMatchObject({ now: 0, later: 8192 })
    expect(reviewTotals(rows, new Set([old.path, a.path])).amounts.get(a.path)).toBe(8192)
  })

  it('requires verification and skips files that became folders', () => {
    const request = { entries: [a], source: 'files' as const }
    expect(() => reviewGroups(request, { deleteImmediately: false, items: [] }, home)).toThrow()
    const groups = reviewGroups(request, { deleteImmediately: false, items: [preview(a, { directory: true })] }, home)
    expect(groups[0].disposition).toBe('unavailable')
    expect(reviewTotals(groups[0].rows, new Set([a.path])).targets).toHaveLength(0)
  })
})
