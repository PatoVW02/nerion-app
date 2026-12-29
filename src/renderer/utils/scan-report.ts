import type { ScanIssue, ScanSummaryV1 } from '../../shared/contracts'
import { pathProtection } from '../../shared/protection'
import type { AppPlatform } from '../../shared/platform'

const reasons = {
  handles: ['Open files', 'macOS lists open files in /dev/fd. This list changes as you use your Mac. Clearing it won’t free up space.'],
  devices: ['Paired device data', 'Apple’s developer tools use this folder to show files on paired devices. Nerion couldn’t read it. To see device reports, check the device in Xcode.'],
  tools: ['Developer tools and services', 'Services such as MongoDB can keep their own files private. Use the tool that created the files to manage them. Leave database permissions as they are.'],
  personal: ['Private folders', 'For folders you own, check Sharing & Permissions in Finder’s Get Info window. Some apps keep their data private.'],
  permissions: ['Folder permissions', 'You may not have access to these folders. For folders you own, open Get Info in Finder and check Sharing & Permissions. Ask the owner about shared folders.'],
  accounts: ['Other accounts and shared folders', 'These files may belong to someone else. Scan from that person’s account or ask them for access.'],
  volume: ['External or network drive access', 'Check that the drive is connected and unlocked. For drives you trust, check Files & Folders in Privacy & Security. Ask the drive owner if you need access.'],
  system: ['System locations', 'macOS and its services use these folders. Some stay locked even with Full Disk Access. Leave their permissions as they are.'],
  windows: ['Access denied', 'Windows restricted access. For your own folders, check Properties → Security or ask the owner. Leave Windows system permissions in place.'],
  missing: ['Moved or missing files', 'A file or folder moved or disappeared during the scan. Temporary files often change. Scan again if you need a current size.'],
  names: ['Unreadable file names', 'Nerion couldn’t show the name correctly. Open the folder shown here to check the file.'],
  read: ['Read errors', 'Nerion couldn’t read these files. Check that the drive is connected and try again. You may already have permission.'],
  scanner: ['Scan interrupted', 'Nerion couldn’t finish checking this folder. Open it and scan again.'],
} as const
export type Reason = keyof typeof reasons
export type IssueGroup = { kind: Reason; title: string; help: string; items: ScanIssue[] }

export function issueReason(issue: ScanIssue, platform: AppPlatform, home: string | null): Reason {
  const raw = issue.path.toLowerCase()
  const path = platform === 'macos' ? raw.replace(/^\/system\/volumes\/data(?=\/users\/)/, '') : raw
  if (platform === 'macos' && issue.code !== 'invalid-event' && issue.code !== 'non_utf8_path') {
    if (/^\/dev\/fd(?:\/|$)/.test(path)) return 'handles'
    if (home && path.startsWith(home.toLowerCase() + '/') &&
        /^\/library\/developer\/coredevice\/devicefs(?:\/|$)/.test(path.slice(home.length))) return 'devices'
  }
  switch (issue.code) {
    case 'not-found': return 'missing'
    case 'non_utf8_path': return 'names'
    case 'invalid-event': return 'scanner'
    case 'scanner-error':
    case 'io-error':
      if (/\b(enoent|os error 2|no such file)\b/i.test(issue.message)) return 'missing'
      if (!/\b(eperm|eacces|permission denied|operation not permitted|os error (?:1|13))\b/i.test(issue.message))
        return issue.code === 'scanner-error' ? 'scanner' : 'read'
      break
    case 'permission-denied': break
    default: return 'read'
  }
  if (platform === 'windows') return 'windows'
  if (/^\/opt\/(?:homebrew|local)(?:\/|$)/.test(path)) return 'tools'
  if (/^\/volumes\//.test(path)) return 'volume'
  if (home && (path === home.toLowerCase() || path.startsWith(home.toLowerCase() + '/'))) {
    return /^(\/(library|documents|desktop|downloads|pictures|movies|music|\.trash)(\/|$)|$)/.test(path.slice(home.length))
      ? 'personal' : 'permissions'
  }
  if (/^\/users\//.test(path)) return 'accounts'
  return pathProtection(issue.path, platform, home) ? 'system' : 'permissions'
}

export function groupIssues(issues: ScanIssue[], platform: AppPlatform, home: string | null): IssueGroup[] {
  const groups = new Map<Reason, IssueGroup>()
  for (const issue of issues) {
    const kind = issueReason(issue, platform, home)
    let group = groups.get(kind)
    if (!group) {
      const [title, help] = reasons[kind]
      group = { kind, title, help, items: [] }
      groups.set(kind, group)
    }
    group.items.push(issue)
  }
  return [...groups.values()].sort((a, b) => b.items.length - a.items.length)
}

export function filterIssues(groups: IssueGroup[], query: string) {
  const needle = query.trim().normalize('NFC').toLowerCase()
  if (!needle) return groups
  return groups.map(group => ({
    ...group,
    items: group.items.filter(issue => [issue.path, issue.code, issue.message, group.title].some(
      value => value.normalize('NFC').toLowerCase().includes(needle))),
  })).filter(group => group.items.length > 0)
}

// Keep the largest system areas visible without expanding hundreds of paths.
export function systemAreas(group: IssueGroup) {
  if (group.kind !== 'system' || group.items.length < 10) return []
  const areas = new Map<string, number>()
  for (const issue of group.items) {
    const area = issue.path.split('/').slice(0, 3).join('/')
    if (area.length < 2 || area.length >= issue.path.length) continue
    areas.set(area, (areas.get(area) ?? 0) + 1)
  }
  return [...areas].sort((a, b) => b[1] - a[1]).slice(0, 4)
}

export function restriction(issue: ScanIssue) {
  if (/\b(eacces|os error 13|permission denied)\b/i.test(issue.message)) return 'account'
  if (/\b(eperm|os error 1|operation not permitted)\b/i.test(issue.message)) return 'macos'
  return null
}

// Ask only for a privacy setting that could help the current user. Ordinary
// file permissions, other accounts and protected services use the report.
export function scanAccessRequest(issues: readonly ScanIssue[], home: string | null) {
  const folders = new Set<string>()
  const privateFolders = new Set<string>()
  for (const issue of issues) {
    if (restriction(issue) !== 'macos') continue
    const reason = issueReason(issue, 'macos', home)
    const path = issue.path.replace(/^\/System\/Volumes\/Data(?=\/Users\/)/i, '')
    if (reason === 'volume') {
      const drive = path.split('/')[2]
      if (drive) folders.add('/Volumes/' + drive)
    } else if (home && reason === 'personal') {
      const top = path.slice(home.length + 1).split('/')[0]
      if (!top) continue
      const location = '~/' + top
      if (/^(documents|desktop|downloads)$/i.test(top)) folders.add(location)
      else privateFolders.add(location)
    }
  }
  if (privateFolders.size) return { setting: 'Full Disk Access', paths: [...privateFolders, ...folders] } as const
  if (folders.size) return { setting: 'Files & Folders', paths: [...folders] } as const
  return null
}

// This is a presentation decision only. Keep every gap in the scan, index,
// selection and removal checks. An explicitly chosen folder always matters.
export function onlyProtectedSkips(
  root: string | null, platform: AppPlatform, home: string | null, summary: ScanSummaryV1 | null, issues: readonly ScanIssue[],
): boolean {
  if (platform !== 'macos' || root !== '/' || !summary || summary.cancelled || summary.fatalError ||
      summary.rootsCompleted !== summary.rootsRequested || !summary.entryCount ||
      !issues.length || summary.issueCount !== issues.length) return false
  return issues.every(issue => {
    if (issue.code !== 'permission-denied' || issue.path === '/' || !restriction(issue)) return false
    const kind = issueReason(issue, platform, home)
    if (kind === 'tools') return /^\/opt\/(homebrew|local)\/var\/(mongodb|mysql|postgres(?:ql)?(?:@\d+)?|redis)\//i.test(issue.path)
    return kind === 'system' && pathProtection(issue.path, platform, home)?.kind === 'system'
  })
}
