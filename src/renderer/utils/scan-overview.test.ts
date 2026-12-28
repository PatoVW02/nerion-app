import { describe, expect, it } from 'vitest'
import { createCleanupCollector } from '../../shared/cleanup-candidates'
import type { DiskEntry, ScanSummaryV1 } from '../types'
import { standardSummary } from './cleanup-review'
import { itemExplanation } from './item-explanation'
import { createProjectIndex } from './project-dependencies'
import { defaultScanPath, largestEntries, scanStatus, temporaryFiles, temporaryReview } from './scan-overview'

const home = '/Users/example'
const root = home + '/Library/Caches'
const done: ScanSummaryV1 = {
  protocolVersion: 1, event: 'summary', scanId: 'scan', rootId: null, complete: true,
  cancelled: false, entryCount: 10, issueCount: 0, rootsCompleted: 1, rootsRequested: 1,
  fatalError: null, securityAnalysis: 'disabled', suspiciousCount: 0,
}
function entry(path: string, sizeKB = 10, isDir = true): DiskEntry {
  return { path, name: path.split(/[\\/]/).pop()!, sizeKB, isDir }
}
const good = entry(root + '/com.example.Studio')
const bundle = entry(root + '/Editor.app')
const blocked = entry(root + '/private')
const personal = entry(home + '/Downloads/Caches')
const skip = () => false

describe('guided scan results', () => {
  it('uses the existing collector and never reintroduces items it excluded', () => {
    const collector = createCleanupCollector('macos', home, null, '/')
    const items = [good, bundle, blocked, entry(blocked.path + '/.env', 2, false), personal,
      entry(home + '/Library/Logs/app.log', 4, false), entry(home + '/.Trash/old'),
      entry(home + '/Development/project/node_modules')]
    for (const item of items) collector.consider(item)
    const system = Array.from(collector.finish().allCleanable.values())
    expect(system).toContainEqual(good)
    expect(system).not.toContainEqual(blocked)
    expect(system).not.toContainEqual(bundle)
    expect(temporaryFiles(system, 'macos', home, done, skip, [])).toEqual([good])
    const request = temporaryReview([good], false)
    expect(request.hints?.get(good.path)?.title).toBe('App caches')
    expect(request.source).toBe('overview')
    expect(request.entries).toEqual([good])
  })
  it('keeps personal, flagged, duplicate, dependency and nested paths out', () => {
    const items = [good, personal, blocked, entry(root + '/node_modules'), entry(root + '/empty', 0),
      entry(root + '/nested/cache'), entry(root + '2/temp'), { ...entry(root + '/copy'), hardlinkDuplicate: true }]
    expect(temporaryFiles(items, 'macos', home, done, skip, [{ path: blocked.path + '/alert' }])).toEqual([good])
    expect(temporaryFiles(items, 'macos', null, done, skip, [])).toEqual([])
  })
  it('does not offer a shortcut on cancellation, missing data or errors', () => {
    for (const state of [null, { ...done, cancelled: true }, { ...done, fatalError: 'Error' }]) {
      expect(temporaryFiles([good], 'macos', home, state, skip, [])).toEqual([])
    }
    expect(scanStatus(null)).toBe('cancelled')
    expect(scanStatus({ ...done, fatalError: 'Error' })).toBe('failed')
  })
  it('requires complete coverage of each candidate even in a partial scan', () => {
    const partial = { ...done, complete: false, issueCount: 1 }
    const index = createProjectIndex(new Map(), home, partial,
      [{ code: 'permission-denied', message: '', path: blocked.path + '/locked' }])
    expect(scanStatus(partial)).toBe('partial')
    expect(temporaryFiles([good, blocked], 'macos', home, partial, index.isPartial, [])).toEqual([good])
    const missing = createProjectIndex(new Map(), home, partial, [])
    expect(temporaryFiles([good], 'macos', home, partial, missing.isPartial, [])).toEqual([])
  })
  it('resolves Windows paths and the correct home drive', () => {
    const win = 'D:\\Users\\Example'
    const temp = entry('d:/users/example/AppData/Local/Temp/app')
    expect(defaultScanPath(win, 'windows')).toBe('D:\\')
    expect(defaultScanPath(home, 'macos')).toBe('/')
    expect(temporaryFiles([temp, entry(win + '\\Downloads\\Temp')], 'windows', win, done, skip, [])).toEqual([temp])
    expect(temporaryReview([temp], true).hints?.get(temp.path)?.title).toBe('Temporary files')
  })
  it('explains files by their actual location, including nested folders', () => {
    expect(itemExplanation(personal, home)?.title).toBe('Saved in Downloads')
    expect(itemExplanation(entry(home + '/Pictures/Trip/photo.jpg'), home)?.title).toBe('Personal files')
    expect(itemExplanation(entry(home + '/Desktop-old/Downloads/file'), home)).toBeNull()
    expect(itemExplanation(good, home)?.title).toBe('App cache')
    expect(itemExplanation(entry(home + '/.Trash/Logs/job.log'), home)?.title).toBe('Already in Trash')
    expect(itemExplanation(entry('D:/Users/Example/AppData/Local/Temp/file'), 'D:\\Users\\Example', 'windows')?.title).toBe('Temporary files')
    expect(itemExplanation(personal, null)).toBeNull()
  })
  it('names what standard cleanup includes without double counting nested labels', () => {
    expect(standardSummary([good, good], home)).toEqual('Caches')
    expect(standardSummary([entry(home + '/.Trash/Logs/cache')], home)).toEqual('Trash')
    const summary = standardSummary([good, entry(home + '/Library/Logs/app.log')], home)
    expect(summary).toContain('Caches')
    expect(summary).toContain('logs')
    expect(summary).not.toContain('Trash')
  })
  it('ranks actual entries without reshuffling the browser or counting duplicate links', () => {
    const entries = [good, personal, { ...entry('link', 40), hardlinkDuplicate: true }, entry('large', 20), entry('small', 1)]
    expect(largestEntries(entries, 2)).toEqual([entry('large', 20), good])
    expect(entries[0]).toBe(good)
    expect(largestEntries([entry('empty', 0)])).toEqual([])
  })
})
