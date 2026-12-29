import { describe, expect, it } from 'vitest'
import { filterIssues, groupIssues, issueReason, onlyProtectedSkips, restriction, scanAccessRequest, systemAreas } from './scan-report'
import type { ScanIssue, ScanSummaryV1 } from '../../shared/contracts'

const home = '/Users/Sample'
const denied = (path: string): ScanIssue => ({ path, message: 'Operation not permitted (os error 1)', code: 'permission-denied' })
describe('scan issue report', () => {
  it('asks for the relevant Mac setting once per location and only for privacy denials', () => {
    const paths = [denied(home + '/Documents/a'), denied('/System/Volumes/Data' + home + '/Documents/b'),
      denied(home + '/Downloads'), denied('/Volumes/External/builds')]
    expect(scanAccessRequest(paths, home)).toEqual({ setting: 'Files & Folders',
      paths: ['~/Documents', '~/Downloads', '/Volumes/External'] })
    expect(scanAccessRequest([{ ...denied(home + '/Library/Mail'), code: 'scanner-error' }], home))
      .toEqual({ setting: 'Full Disk Access', paths: ['~/Library'] })
    expect(scanAccessRequest([denied('/System/Library'), denied('/Users/Other/Downloads'),
      denied('/opt/homebrew/var/mongodb/collection'), denied(home + '/Library/Developer/CoreDevice/DeviceFS'),
      { ...denied(home + '/Downloads'), message: 'Permission denied (os error 13)' },
      { ...denied(home + '/Documents'), code: 'not-found' }], home)).toBeNull()
    expect(scanAccessRequest([denied(home + '/Library/Mail')], null)).toBeNull()
  })

  it('keeps restricted system folders in the report without warning about a failed disk scan', () => {
    const issues = [denied('/private/var/spool/postfix'), denied('/usr/sbin/authserver'),
      denied('/System/Library/DirectoryServices'), denied('/Library/Caches/com.apple.aned'),
      { ...denied('/opt/homebrew/var/mongodb/_tmp/spilldb'), message: 'Permission denied (os error 13)' }]
    const summary: ScanSummaryV1 = {
      protocolVersion: 1, event: 'summary', scanId: 'scan', rootId: 'disk', complete: false, cancelled: false,
      issueCount: issues.length, entryCount: 123, rootsCompleted: 1, rootsRequested: 1, fatalError: null,
      securityAnalysis: 'disabled', suspiciousCount: 0,
    }
    expect(onlyProtectedSkips('/', 'macos', home, summary, issues)).toBe(true)
    expect(onlyProtectedSkips('/private', 'macos', home, summary, issues)).toBe(false)
    expect(onlyProtectedSkips('/', 'windows', home, summary, issues)).toBe(false)
    for (const change of [{ cancelled: true }, { fatalError: 'failed' }, { rootsCompleted: 0 }, { issueCount: 12 }, { entryCount: 0 }]) {
      expect(onlyProtectedSkips('/', 'macos', home, { ...summary, ...change }, issues)).toBe(false)
    }
    for (const other of [denied(home + '/Documents'), denied('/Volumes/Work'), denied('/opt/homebrew/src'),
      denied('/System/Volumes/Data' + home + '/Downloads'), denied('/'),
      { ...denied('/System'), message: 'Input/output error (os error 5)' }]) {
      expect(onlyProtectedSkips('/', 'macos', home, summary, [other, ...issues.slice(1)])).toBe(false)
    }
    expect(restriction(issues[0])).toBe('macos')
    expect(restriction(issues[4])).toBe('account')
    expect(restriction({ ...issues[0], message: 'os error 100' })).toBe(null)
    expect(groupIssues(issues, 'macos', home).flatMap(g => g.items)).toHaveLength(issues.length)
    expect(summary.complete).toBe(false)
  })
  it('keeps every event and searches all paths and messages, including the last result', () => {
    const issues: ScanIssue[] = Array.from({ length: 285 }, (_, i) => denied('/private/var/restricted/' + i))
    issues.push(denied('/Users/Sample/Library/Mail'), { path: '/Volumes/External/old', message: 'ENOENT', code: 'not-found' })
    const groups = groupIssues(issues, 'macos', home)
    expect(groups.map(g => [g.kind, g.items.length])).toEqual([['system', 285], ['personal', 1], ['missing', 1]])
    expect(filterIssues(groups, 'RESTRICTED/284')[0].items).toEqual([issues[284]])
    expect(filterIssues(groups, 'enoent')[0].items).toEqual([issues[286]])
    expect(filterIssues(groups, 'absent')).toEqual([])
  })
  it('distinguishes temporary handles, device diagnostics and package services from privacy issues', () => {
    const issues: ScanIssue[] = [
      { path: '/dev/fd/3', code: 'io-error', message: 'Not a directory (os error 20)' },
      { path: home + '/Library/Developer/CoreDevice/DeviceFS/paired/DiagnosticReports', code: 'io-error', message: 'Invalid argument (os error 22)' },
      denied('/opt/homebrew/var/mongodb/_tmp/spilldb'),
      ...Array.from({ length: 8 }, (_, i) => denied('/private/var/test/' + i)),
      ...Array.from({ length: 4 }, (_, i) => denied('/System/Library/test/' + i)),
    ]
    const groups = groupIssues(issues, 'macos', home)
    expect(groups.map(g => g.kind)).toEqual(['system', 'handles', 'devices', 'tools'])
    expect(systemAreas(groups[0])).toEqual([['/private/var', 8], ['/System/Library', 4]])
    expect(filterIssues(groups, '/private/var/')[0].items).toHaveLength(8)
    expect(issueReason(denied('/dev/fd-backup'), 'macos', home)).toBe('system')
  })

  it('avoids treating every error as a privacy restriction', () => {
    for (const [path, reason] of [['/Volumes/Backup', 'volume'], ['/Users/Other/Documents', 'accounts'],
      ['/Users/Sample/Development/old', 'permissions'], ['/System/Library', 'system']]) {
      expect(issueReason(denied(path), 'macos', home)).toBe(reason)
    }
    for (const [code, message, reason] of [
      ['not-found', 'ENOENT', 'missing'], ['non_utf8_path', 'bad name', 'names'],
      ['invalid-event', 'not JSON', 'scanner'], ['scanner-error', 'os error 13', 'system'],
      ['io-error', 'Input/output error (os error 5)', 'read'], ['scanner-error', 'exited', 'scanner'],
    ] as const) expect(issueReason({ code, message, path: '/System' }, 'macos', home)).toBe(reason)
    expect(issueReason(denied('D:\\test'), 'windows', null)).toBe('windows')
  })
})
