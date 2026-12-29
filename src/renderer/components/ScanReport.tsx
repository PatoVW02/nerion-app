import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronRight, Copy, Info, LockKeyhole, Search, TriangleAlert, X } from 'lucide-react'
import { getPlatformInfo } from '../../shared/platform'
import type { ScanIssue, ScanSummaryV1 } from '../types'
import { filterIssues, groupIssues, restriction, scanAccessRequest, systemAreas, type IssueGroup } from '../utils/scan-report'
import './scan-report.css'

export interface ScanReportProps {
  summary: ScanSummaryV1 | null
  issues: ScanIssue[]
  protectedOnly: boolean
  windows: boolean
  homeDir: string | null
}

type AccessRequest = NonNullable<ReturnType<typeof scanAccessRequest>>
const settingsFor = (request: AccessRequest) => request.setting === 'Files & Folders'
  ? 'x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders'
  : getPlatformInfo('macos').fullDiskAccessSettingsUrl

// One quiet request per completed scan, shared by Overview and the map.
export function ScanAccessPrompt({ issues, homeDir }: Pick<ScanReportProps, 'issues' | 'homeDir'>) {
  const request = useMemo(() => scanAccessRequest(issues, homeDir), [issues, homeDir])
  const [missing, setMissing] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const [opened, setOpened] = useState(false)
  useEffect(() => {
    if (!request) return
    let active = true
    window.electronAPI.scanAccessStatus().then(value => {
      if (active) setMissing(value === false)
    }).catch(() => {})
    return () => { active = false }
  }, [request])
  if (!request || !missing || dismissed) return null
  const settings = settingsFor(request)
  if (!settings) return null
  const [first, ...others] = request.paths
  const label = others.length ? first + ' and ' + others.length + ' more' : first
  return <aside className="scan-access-request" aria-label="Folder access">
    <LockKeyhole size={15} aria-hidden />
    <p role="status" title={request.paths.join(' · ')}>{opened
      ? 'After allowing access, reopen Nerion and scan again.'
      : <>Allow Nerion to scan <bdi>{label}</bdi>?</>}</p>
    <button type="button" onClick={() => {
      window.electronAPI.openExternal(settings).then(() => setOpened(true)).catch(() => setOpened(false))
    }}>Open {request.setting}</button>
    <button type="button" onClick={() => setDismissed(true)}>{opened ? 'Done' : 'Not now'}</button>
  </aside>
}

const pageSize = 40
function IssueSection({ group, searching, filter }: { group: IssueGroup; searching: boolean; filter: (path: string) => void }) {
  const areas = useMemo(() => systemAreas(group), [group])
  const [open, setOpen] = useState(searching)
  const [limit, setLimit] = useState(pageSize)
  const [copied, setCopied] = useState('')
  const [copyFailed, setCopyFailed] = useState(false)
  const [showDetails, setShowDetails] = useState(false)
  const accounts = group.items.filter(i => restriction(i) === 'account').length
  const system = group.items.filter(i => restriction(i) === 'macos').length
  const hasReason = group.kind !== 'windows' && accounts + system > 0
  async function copy(path: string) {
    try {
      await navigator.clipboard.writeText(path)
      setCopied(path)
      setCopyFailed(false)
    } catch { setCopyFailed(true) }
  }
  return <section className="issue-group">
    <h3><button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
      <ChevronRight size={15} />{group.title}<span>{group.items.length.toLocaleString()}</span>
    </button></h3>
    {open && !searching && areas.length > 0 && <div className="system-areas">
      {areas.map(([path, count]) => <button type="button" key={path} title={'Filter by ' + path} onClick={() => filter(path + '/')}>
        <bdi>{path}</bdi><span>{count.toLocaleString()}</span>
      </button>)}
    </div>}
    {open && <>
      <p>{group.help}</p>
      {hasReason && <div className="access-reasons">
        {accounts > 0 && <span>Limited by account permissions · {accounts.toLocaleString()}</span>}
        {system > 0 && <span>Blocked by macOS · {system.toLocaleString()}</span>}
        <button type="button" aria-pressed={showDetails} onClick={() => setShowDetails(!showDetails)}>
          {showDetails ? 'Hide details' : 'Show details'}
        </button>
      </div>}
      {copyFailed && <p role="status">Select the path and use Copy.</p>}
      <ul>{group.items.slice(0, limit).map(({ path, message, code }, index) =>
        <li key={index}>
          <div><bdi>{path}</bdi>{(!hasReason || showDetails || !restriction(group.items[index])) && <small>{message || code}</small>}</div>
          <button type="button" onClick={() => void copy(path)} title="Copy path" aria-label={'Copy path ' + path}>
            {copied === path ? 'Copied' : <Copy size={14} />}
          </button>
        </li>)}</ul>
      {limit < group.items.length && <button type="button" className="more-issues" onClick={() => setLimit(limit + pageSize)}>
        Show {Math.min(pageSize, group.items.length - limit)} more
      </button>}
    </>}
  </section>
}

function Report({ summary, issues, windows, homeDir, protectedOnly, close }: ScanReportProps & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [query, setQuery] = useState('')
  const [areaOnly, setAreaOnly] = useState(false)
  const results = useRef<HTMLDivElement>(null)
  const [accessOpen, setAccessOpen] = useState(false)
  function filter(value: string, system = false) {
    setAreaOnly(system)
    setQuery(value)
    setAccessOpen(false)
    if (results.current) results.current.scrollTop = 0
  }
  const [access, setAccess] = useState<boolean | null>()
  const groups = useMemo(() => groupIssues(issues, windows ? 'windows' : 'macos', homeDir)
    .sort((a, b) => Number(a.kind === 'system') - Number(b.kind === 'system')), [issues, windows, homeDir])
  const matches = useMemo(() => areaOnly ? groups.filter(group => group.kind === 'system')
    .map(group => ({ ...group, items: group.items.filter(item => item.path.startsWith(query)) }))
    .filter(group => group.items.length > 0) : filterIssues(groups, query), [areaOnly, groups, query])
  const matchCount = matches.reduce((n, g) => n + g.items.length, 0)
  const request = useMemo(() => windows ? null : scanAccessRequest(issues, homeDir), [issues, homeDir, windows])
  const showAccess = !windows && (!!request || groups.some(g => ['system', 'permissions', 'accounts', 'tools', 'personal'].includes(g.kind)))
  const distinct = useMemo(() => new Set(issues.map(issue => issue.path)).size, [issues])
  const missing = Math.max(0, (summary?.issueCount ?? 0) - issues.length)
  const settings = request && settingsFor(request)

  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  useEffect(() => {
    if (!showAccess) return
    let active = true
    window.electronAPI.scanAccessStatus().catch(() => null).then(ok => { if (active) setAccess(ok) })
    return () => { active = false }
  }, [showAccess])

  return createPortal(<dialog ref={dialog} className="scan-report" aria-labelledby="report-title"
    onCancel={event => { event.preventDefault(); close() }}
    onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); close() } }}>
    <header>
      <div><h2 id="report-title">Scan report</h2>
        <p>{protectedOnly ? 'Only protected locations were skipped. ' : distinct
          ? distinct.toLocaleString() + (distinct === 1 ? ' location skipped. ' : ' locations skipped. ') : ''}
          Sizes include only what Nerion could read.</p>
      </div>
      <button type="button" aria-label="Close scan report" title="Close" onClick={close}><X size={18} /></button>
    </header>
    {issues.length > 0 && <label><Search size={16} />
      <input type="search" placeholder="Search folders or messages" aria-label="Find a path or error" value={query}
        onChange={e => filter(e.target.value)} />
      {query && <button type="button" aria-label="Clear report filter" onClick={() => filter('')}>Clear</button>}
    </label>}
    <div ref={results} className="report-body scrollbar-dark">
      {summary?.fatalError && <p>{summary.fatalError}</p>}
      {missing > 0 && <p>Nerion has no details for {missing} other {missing === 1 ? 'location' : 'locations'}. Scan again before cleanup.</p>}
      {!issues.length && !summary?.fatalError && !missing && <p>The scan did not finish. Scan again to check the remaining locations.</p>}
      {query.trim() && <p role="status">{matchCount.toLocaleString()} matching {matchCount === 1 ? 'location' : 'locations'}</p>}
      {matches.map(group => <IssueSection key={group.kind + ':' + !!query.trim()} group={group} filter={area => filter(area, true)} searching={!!query.trim()} />)}
    </div>
    <footer>
      {showAccess && access && <p className="scan-access-note">
        Full Disk Access is on. macOS and folder owners can still limit access.
      </p>}
      {showAccess && access === undefined && <p>Checking Full Disk Access…</p>}
      {request && access === false && <details open={accessOpen} onToggle={e => setAccessOpen(e.currentTarget.open)}>
        <summary><Info size={15} />Check {request.setting}<ChevronRight size={14} /></summary>
        <p>To include {request.paths.join(', ')}, check {request.setting} for Nerion in Privacy &amp; Security.
          Reopen Nerion and scan again. Some folders may stay locked.</p>
        {settings && <button type="button" onClick={() => window.electronAPI.openExternal(settings)}>Open {request.setting}</button>}
      </details>}
      <p><LockKeyhole size={14} />Nerion skips locked items and folders it couldn’t fully scan.</p>
    </footer>
  </dialog>, document.body)
}

export function ScanReportButton(props: ScanReportProps) {
  const [open, setOpen] = useState(false)
  const { summary, issues } = props
  if (!summary || (summary.complete && !issues.length) || (summary.cancelled && !issues.length)) return null
  const Icon = props.protectedOnly ? LockKeyhole : TriangleAlert
  const label = props.protectedOnly ? 'Scan report · Locked folders skipped' : 'Scan report · Some items couldn’t be checked'
  return <>
    <button type="button" className="scan-report-link" data-locked={props.protectedOnly}
      onClick={() => setOpen(true)} aria-haspopup="dialog" title={label} aria-label={label}>
      <Icon size={16} aria-hidden />
    </button>
    {open && <Report {...props} close={() => setOpen(false)} />}
  </>
}
