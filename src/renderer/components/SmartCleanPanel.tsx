import { byAmount, byEntrySize, bySize } from '../utils/cleanup-order'
import { useState, useEffect, useMemo, useRef, useCallback, memo, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { DiskEntry, AppLeftover, type ScanSummaryV1, type SuspiciousFinding } from '../types'
import { isAppleMetadata, isCleanable, isDevDependency } from '../utils/cleanable'
import { formatSize } from '../utils/format'
import { buildCleanableTree, TreeNode } from '../utils/buildTree'
import { isCriticalPath } from '../utils/criticalPaths'
import { normalizeUiPath, pathParent } from '../utils/path'

import { ArrowRight, Check, ChevronLeft, ChevronRight, Info, Minus, Sparkles, X } from 'lucide-react'
import { CleanOverview, categories, type Category, type CategoryRow } from './CleanOverview'
import { Downloads } from './Downloads'
import { inDownloads, type DownloadReport } from '../../shared/downloads'
import { downloadHint, smartReview, standardSummary, selectableLeftovers, type ReviewRequest } from '../utils/cleanup-review'
import type { Inspection } from '../utils/inspector'
import { collapseOverlappingEntries, selectedParent } from '../utils/deletion-selection'
import { plural } from './CleanupGroupControls'
import { DeveloperProjects } from './DeveloperProjects'
import { DEFAULT_IDLE_DAYS, reviewProjects, type DependencyProject } from '../utils/project-dependencies'
import { BuildCacheGroups } from './BuildCacheGroups'
import type { ProtectionFor } from '../../shared/protection'
import { selectableCacheGroups, type CacheReview } from '../utils/cache-groups'
import { detectRuntimePlatform } from '../../shared/platform'
import { requiresStorageReview } from '../../shared/storage-guide'

export type CleanDraft = {
  downloads?: DownloadReport
  automatic: Set<string>
  scan: Set<string>
  leftovers: Set<string>
  suspicious: Set<string>
  idleDays: number
}

interface SmartCleanPanelProps {
  inspectedPath?: string
  onInspection: (item: Inspection | null) => void
  escapeEnabled: boolean
  cacheGroups: CacheReview[]
  cacheDays: number
  setCacheDays: (days: number) => void
  overlapsReview: (path: string) => boolean
  protectionFor: ProtectionFor
  systemEntries: DiskEntry[]
  downloadEntries: DiskEntry[]
  downloadsPartial: boolean
  devEntries: DiskEntry[]
  projectGroups: DependencyProject[]
  allCleanable: Map<string, DiskEntry>
  fullTree: ReadonlyMap<string, DiskEntry[]>
  suspiciousFindings: SuspiciousFinding[]
  securityAnalysis: ScanSummaryV1['securityAnalysis'] | null
  rootPath: string
  homeDir: string | null
  autoSelectDevDependencies: boolean
  onInfo: (entry: DiskEntry) => void
  onRevealInFinder: (path: string) => void
  /**
   * Called when the user clicks "Review" — receives every selected entry
   * (scan items + leftovers) so the parent can open the Review panel.
   */
  onReview: (request: ReviewRequest) => void
  initialDraft: CleanDraft | null
  onClose: (draft: CleanDraft) => void
  /** Without a license, show category summaries only. */
  isPremium: boolean
  /** Opens the upgrade/paywall modal. Called from the preview-mode footer CTA. */
  onUpgrade: () => void
  /** Paths confirmed deleted during an active deletion — used to update lists live. */
  confirmedDeletedPaths: Set<string>
}

// ─── Icons ────────────────────────────────────────────────────────────────────

function FolderIcon({ className = 'w-3.5 h-3.5 text-blue-400 shrink-0' }: { className?: string }) {
  return (
    <svg className={className} fill="currentColor" viewBox="0 0 20 20">
      <path d="M2 6a2 2 0 012-2h5l2 2h5a2 2 0 012 2v6a2 2 0 01-2 2H4a2 2 0 01-2-2V6z" />
    </svg>
  )
}

function FileIcon({ className = 'w-3.5 h-3.5 text-zinc-400 shrink-0' }: { className?: string }) {
  return (
    <svg className={className} fill="currentColor" viewBox="0 0 20 20">
      <path fillRule="evenodd" d="M4 4a2 2 0 012-2h4.586A2 2 0 0112 2.586L15.414 6A2 2 0 0116 7.414V16a2 2 0 01-2 2H6a2 2 0 01-2-2V4z" clipRule="evenodd" />
    </svg>
  )
}

// ─── Item context menu ────────────────────────────────────────────────────────

interface ItemCtxMenuProps {
  x: number
  y: number
  isSelected: boolean
  onToggle: () => void
  onInfo?: () => void
  onReveal: () => void
  onClose: () => void
}

function ItemCtxMenu({ x, y, isSelected, onToggle, onInfo, onReveal, onClose }: ItemCtxMenuProps) {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  return createPortal(
    <div
      ref={ref}
      data-clean-menu=""
      style={{ position: 'fixed', top: Math.min(y, window.innerHeight - 116), left: Math.min(x, window.innerWidth - 198), zIndex: 9999 }}
      className="glass-popover min-w-[160px] rounded-lg border py-1 text-xs"
    >
      <button
        onClick={() => { onToggle(); onClose() }}
        className="w-full flex items-center gap-2.5 px-3 py-1.5 text-zinc-200 hover:bg-white/[0.06] transition-colors text-left"
      >
        <svg className="w-3.5 h-3.5 text-zinc-400 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          {isSelected
            ? <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            : <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />}
        </svg>
        {isSelected ? 'Deselect' : 'Select'}
      </button>

      {onInfo && <button
        onClick={() => { onInfo(); onClose() }}
        className="w-full flex items-center gap-2.5 px-3 py-1.5 text-zinc-200 hover:bg-white/[0.06] text-left"
      >
        <Info size={14} className="text-blue-300" />Item info
      </button>}

      <div className="my-1 border-t border-white/5" />

      <button
        onClick={() => { onReveal(); onClose() }}
        className="w-full flex items-center gap-2.5 px-3 py-1.5 text-zinc-200 hover:bg-white/[0.06] transition-colors text-left"
      >
        <svg className="w-3.5 h-3.5 text-zinc-400 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 7v10a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-6l-2-2H5a2 2 0 00-2 2z" />
        </svg>
        Show in File Manager
      </button>
    </div>,
    document.body
  )
}

// ─── Section block ────────────────────────────────────────────────────────────

function SectionBlock({ title, selectLabel, onSelect, children }: {
  title: string; selectLabel?: string; onSelect?: () => void; children: ReactNode
}) {
  return <>
    <div className="clean-section-line">
      <span>{title}</span>
      {onSelect && selectLabel && <button type="button" onClick={onSelect}>{selectLabel}</button>}
    </div>
    {children}
  </>
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

// Synthetic groups only toggle the outermost selectable folders in their subtree.
function groupEntries(node: TreeNode): DiskEntry[] {
  return node.isCleanable && node.entry ? [node.entry] : node.children.flatMap(groupEntries)
}

// ─── Tree item (scan-tree section) ────────────────────────────────────────────

interface TreeItemProps {
  inspectedPath?: string
  node: TreeNode
  depth: number
  selectedPaths: Set<string>
  onToggle: (path: string) => void
  onBatch: (entries: DiskEntry[], select: boolean) => void
  onInfo: (entry: DiskEntry) => void
  onRevealInFinder: (path: string) => void
}

const TreeItem = memo(function TreeItem({ node, inspectedPath, depth, selectedPaths, onToggle, onBatch, onInfo, onRevealInFinder }: TreeItemProps) {
  const [expanded, setExpanded] = useState(false)
  const [ctx, setCtx] = useState<{ x: number; y: number } | null>(null)

  const isDir = node.entry ? node.entry.isDir : true
  const checked = node.isCleanable && selectedPaths.has(node.path)
  // A selected folder already covers its children. Unchecking it restores
  // individual choices without expanding the selection or duplicating sizes.
  const hasChildren = node.children.length > 0 && !checked
  const targets = useMemo(() => node.children.flatMap(groupEntries), [node])
  const all = checked || (!node.entry && targets.length > 0 && targets.every(e => selectedPaths.has(e.path)))
  const targetCount = all ? targets.length : targets.reduce((n, e) => n + Number(selectedPaths.has(e.path)), 0)
  const partial = !all && targetCount > 0
  const toggle = () => {
    if (node.entry) onToggle(node.path)
    else onBatch(targets, !all)
  }

  const handleCtxMenu = useCallback((e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setCtx({ x: e.clientX, y: e.clientY })
  }, [])

  return (
    <>
      <div
        data-inspected={inspectedPath === node.path}
        className="flex items-center gap-1.5 py-2 hover:bg-white/[0.04] transition-colors"
        style={{ paddingLeft: 12 + Math.min(depth, 6) * 13, paddingRight: 12 }}
        onContextMenu={handleCtxMenu}
      >
        {/* Expand/collapse chevron */}
        <button
          aria-expanded={hasChildren && expanded} aria-label={node.label}
          onClick={() => hasChildren && setExpanded((v) => !v)}
          className={[
            'w-4 h-4 flex items-center justify-center shrink-0 rounded text-zinc-500 hover:text-zinc-300 transition-colors',
            !hasChildren && 'invisible'
          ].filter(Boolean).join(' ')}
        >
          <svg className={['w-3 h-3 transition-transform', expanded ? 'rotate-90' : ''].join(' ')} fill="currentColor" viewBox="0 0 20 20">
            <path fillRule="evenodd" d="M7.293 14.707a1 1 0 010-1.414L10.586 10 7.293 6.707a1 1 0 011.414-1.414l4 4a1 1 0 010 1.414l-4 4a1 1 0 01-1.414 0z" clipRule="evenodd" />
          </svg>
        </button>

        <button type="button" role="checkbox"
          title={checked && node.children.length ? 'Deselect this folder to choose individual items.' : undefined}
          aria-label={(node.entry ? 'Select ' : 'Select contents of ') + node.label}
          aria-checked={partial ? 'mixed' : all} onClick={toggle}
          className="tree-checkbox">
          {all ? <Check size={12} strokeWidth={3} /> : partial ? <Minus size={12} strokeWidth={3} /> : null}
        </button>

        {/* Folder / file icon */}
        {isDir
          ? <FolderIcon className={node.isCleanable ? 'w-3.5 h-3.5 text-blue-400 shrink-0' : 'w-3.5 h-3.5 text-zinc-600 shrink-0'} />
          : <FileIcon  className={node.isCleanable ? 'w-3.5 h-3.5 text-zinc-300 shrink-0' : 'w-3.5 h-3.5 text-zinc-600 shrink-0'} />
        }

        {/* Label + size */}
        <button
          title={node.path}
          aria-expanded={node.entry ? undefined : expanded}
          onClick={() => node.entry ? onInfo(node.entry) : setExpanded(v => !v)}
          className="flex-1 min-w-0 flex items-center justify-between gap-1 text-left"
        >
          <span className={node.entry ? 'flex min-w-0 items-center gap-1.5' : 'flex min-w-0 flex-col'}>
            <span className={[
              'text-xs truncate leading-snug',
              node.isCleanable || depth === 0 ? 'text-zinc-200 font-medium' : 'text-zinc-500'
            ].join(' ')}>
              {node.label}
            </span>
            {!node.entry && <span className="text-[11px] text-zinc-400 shrink-0">{targetCount} of {targets.length} selected
              {node.label === 'Trash' && targetCount > 0 && <span className="text-amber-300"> · Permanent</span>}</span>}
            {node.entry && <Info size={13} className="shrink-0 text-zinc-500" />}
          </span>
          <span className="text-[10px] text-zinc-600 tabular-nums shrink-0">
            {formatSize(node.totalKB)}
          </span>
        </button>

      </div>

      {expanded && hasChildren && node.children.map((child) => (
        <TreeItem
          key={child.path}
          node={child}
          inspectedPath={inspectedPath}
          depth={depth + 1}
          selectedPaths={selectedPaths}
          onToggle={onToggle}
          onBatch={onBatch}
          onInfo={onInfo}
          onRevealInFinder={onRevealInFinder}
        />
      ))}

      {ctx && <ItemCtxMenu x={ctx.x} y={ctx.y}
        isSelected={all} onToggle={toggle}
        onInfo={node.entry ? () => onInfo(node.entry!) : undefined}
        onReveal={() => onRevealInFinder(node.path)}
        onClose={() => setCtx(null)}
      />}
    </>
  )
})

// ─── Leftover row ─────────────────────────────────────────────────────────────

interface LeftoverRowProps {
  inspectedPath?: string
  item: AppLeftover
  checked: boolean
  onToggle: () => void
  onReveal: () => void
  onInfo: (entry: DiskEntry) => void
}

function LeftoverRow({ item, inspectedPath, checked, onToggle, onReveal, onInfo }: LeftoverRowProps) {
  const [ctx, setCtx] = useState<{ x: number; y: number } | null>(null)
  const isDir = item.artifacts[0]?.isDir ?? true

  // Construct a DiskEntry so the InfoPanel can display AI analysis for leftovers
  const asDiskEntry: DiskEntry = {
    name: item.name,
    path: item.path,
    sizeKB: item.sizeKB,
    isDir
  }

  return (
    <>
      <div
        data-inspected={inspectedPath === item.path}
        className="flex items-center gap-2 px-3 py-2 hover:bg-white/[0.04] transition-colors"
        onContextMenu={(e) => { e.preventDefault(); setCtx({ x: e.clientX, y: e.clientY }) }}
      >
        <button
          type="button"
          onClick={onToggle}
          role="checkbox" aria-checked={checked}
          aria-label={`${checked ? 'Deselect' : 'Select'} ${item.name}`}
          className={[
            'w-4 h-4 rounded border shrink-0 flex items-center justify-center transition-colors',
            checked ? 'bg-blue-600 border-blue-600' : 'border-zinc-600 bg-transparent'
          ].join(' ')}
        >
          {checked && (
            <svg className="w-2.5 h-2.5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
            </svg>
          )}
        </button>

        {isDir ? <FolderIcon /> : <FileIcon />}

        <button type="button" onClick={() => onInfo(asDiskEntry)} title={item.path} className="flex-1 min-w-0 text-left">
          <div className="flex items-center justify-between gap-1">
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="text-xs font-medium text-zinc-200 truncate">{item.name}</span>
            </span>
            <span className="text-[10px] text-zinc-600 tabular-nums shrink-0">{item.complete ? '' : '~'}{formatSize(item.sizeKB)}</span>
          </div>
          <span className="text-[10px] text-zinc-600 font-mono truncate block mt-0.5">{item.location}</span>
        </button>
      </div>

      {ctx && (
        <ItemCtxMenu
          x={ctx.x}
          y={ctx.y}
          isSelected={checked}
          onToggle={() => { onToggle(); setCtx(null) }}
          onInfo={() => { onInfo(asDiskEntry); setCtx(null) }}
          onReveal={() => { onReveal(); setCtx(null) }}
          onClose={() => setCtx(null)}
        />
      )}
    </>
  )
}

// ─── Security review row ──────────────────────────────────────────────────────

interface SuspiciousRowProps {
  inspectedPath?: string
  onInfo: (entry: DiskEntry) => void
  item: SuspiciousFinding
  checked: boolean
  onToggle: () => void
  onReveal: () => void
}

function SuspiciousRow({ item, checked, onToggle, onReveal, inspectedPath, onInfo }: SuspiciousRowProps) {
  return (
    <div data-inspected={item.path === inspectedPath} className="border-b border-white/[0.035] px-3 py-2.5 last:border-b-0">
      <div className="flex items-start gap-2">
        <button
          onClick={onToggle}
          role="checkbox"
          aria-checked={checked}
          aria-label={`${checked ? 'Deselect' : 'Select'} ${item.name}`}
          className={[
            'mt-0.5 w-4 h-4 rounded border shrink-0 flex items-center justify-center transition-colors',
            checked ? 'bg-blue-600 border-blue-600' : 'border-zinc-600 bg-transparent hover:border-zinc-500',
          ].join(' ')}
        >
          {checked && (
            <svg className="w-2.5 h-2.5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
            </svg>
          )}
        </button>

        <svg
          className={['mt-0.5 w-3.5 h-3.5 shrink-0', item.risk === 'elevated' ? 'text-amber-400' : 'text-blue-400'].join(' ')}
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M12 3l7 3v5c0 4.4-2.8 8.2-7 10-4.2-1.8-7-5.6-7-10V6l7-3z" />
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M12 8v4m0 4h.01" />
        </svg>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <button type="button" title={item.path} className="truncate text-xs font-medium text-zinc-200"
              onClick={() => onInfo(item)}>{item.name}</button>
            <span className={[
              'shrink-0 rounded-full border px-1.5 py-0.5 text-[9px] uppercase tracking-wide',
              item.risk === 'elevated'
                ? 'border-amber-500/25 bg-amber-500/10 text-amber-300'
                : 'border-blue-500/25 bg-blue-500/10 text-blue-300',
            ].join(' ')}>
              {item.risk === 'elevated' ? 'Elevated' : 'Review'}
            </span>
            <span className="ml-auto shrink-0 text-[10px] tabular-nums text-zinc-600">{formatSize(item.sizeKB)}</span>
          </div>
          <p className="mt-0.5 text-[10px] leading-relaxed text-zinc-500">{item.summary}</p>
          <div className="mt-1 flex items-start gap-2">
            {(item.targetPath || item.evidence.length > 0) && <details className="group-evidence">
              <summary><ChevronRight size={14} aria-hidden />Evidence</summary>
              {item.targetPath && <p>Starts {item.targetPath}</p>}
              {item.evidence.map(entry => <p key={entry.code + entry.label}>{entry.detail ?? entry.label}</p>)}
            </details>}
            <button
              onClick={onReveal}
              aria-label={`Reveal ${item.name} in the file manager`}
              className="ml-auto text-[10px] text-blue-400 hover:text-blue-300 transition-colors"
            >
              Reveal
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

// ─── Main component ───────────────────────────────────────────────────────────

export function SmartCleanPanel({
  inspectedPath, onInspection, escapeEnabled,
  allCleanable,
  cacheGroups: allCacheGroups,
  cacheDays,
  setCacheDays,
  overlapsReview,
  protectionFor,
  systemEntries,
  downloadEntries,
  downloadsPartial,
  devEntries,
  projectGroups,
  fullTree,
  suspiciousFindings,
  securityAnalysis,
  rootPath,
  homeDir,
  autoSelectDevDependencies,
  onInfo,
  onRevealInFinder,
  onReview,
  initialDraft,
  onClose,
  isPremium,
  onUpgrade,
  confirmedDeletedPaths,
}: SmartCleanPanelProps) {
  const [requestedPage, setPage] = useState<Category | null>(null)
  const page = isPremium ? requestedPage : null
  const [visited, setVisited] = useState<Set<Category>>(new Set())
  const back = useRef<HTMLButtonElement>(null)
  const open = (id: Category) => {
    setVisited(prev => new Set(prev).add(id))
    if (id === 'downloads' && !report) void checkDownloads()
    setPage(id)
    requestAnimationFrame(() => back.current?.focus())
  }
  const overview = useCallback(() => {
    setPage(null)
    requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('[data-category="' + page + '"]')?.focus())
  }, [page])
  // Info and selection invalidation need the original reasons for exclusions.
  const manual = useMemo(() => allCacheGroups.flatMap(g => g.items), [allCacheGroups])
  const cacheGroups = useMemo(() => selectableCacheGroups(allCacheGroups), [allCacheGroups])
  const selectableCaches = useMemo(() => cacheGroups.flatMap(g => g.items.map(item => item.entry)), [cacheGroups])

  const [idleDays, setIdleDays] = useState(initialDraft?.idleDays ?? DEFAULT_IDLE_DAYS)

  // SmartClean manages its own selection — completely independent of the treemap /
  // Review panel. Items are sent to the Review panel only when the user clicks "Review".
  const automatic = useRef(new Set(initialDraft?.automatic))
  const [selectedScanPaths, setSelectedScanPaths] = useState(() => initialDraft?.scan ?? new Set<string>())

  const [report, setReport] = useState<DownloadReport | undefined>(initialDraft?.downloads)
  const [checking, setChecking] = useState(false)
  const [failed, setFailed] = useState(false)
  const checkDownloads = async () => {
    if (checking) return
    setChecking(true)
    setFailed(false)
    try {
      const result = await window.electronAPI.inspectDownloads(downloadEntries.map(e => e.path))
      // Never transfer a prior selection to a new file with the same name.
      if (report) {
        const next = new Map(result.findings.map(file => [file.path, file]))
        setSelectedScanPaths(prev => {
          const retained = new Set(prev)
          for (const old of report.findings) {
            const fresh = next.get(old.path)
            if (fresh?.stamp !== old.stamp || fresh.kind !== old.kind ||
                (old.kind === 'duplicate' && (fresh.kind !== 'duplicate' ||
                  fresh.keeperStamp !== old.keeperStamp || fresh.keeper !== old.keeper))) retained.delete(old.path)
          }
          return retained
        })
      }
      setReport(result)
    } catch {
      setSelectedScanPaths(prev => {
        const next = new Set(prev)
        for (const entry of downloadEntries) next.delete(entry.path)
        return next
      })
      setReport(undefined)
      setFailed(true)
    } finally { setChecking(false) }
  }
  const downloadRows = useMemo(() => {
    const indexed = new Map(downloadEntries.map(e => [e.path, e]))
    return (report?.findings ?? []).flatMap(file => {
      const entry = indexed.get(file.path)
      return entry ? [{ entry, file }] : []
    }).sort((a, b) => Number(b.file.kind === 'duplicate') - Number(a.file.kind === 'duplicate') || byEntrySize(a, b))
  }, [report, downloadEntries])
  const downloadOptions = useMemo(() => downloadRows.map(row => row.entry), [downloadRows])

  // A cache selected in an earlier view can become unavailable when its app opens.
  useEffect(() => {
    setSelectedScanPaths(prev => {
      if (!prev.size || !manual.some(i => i.blocked && prev.has(i.entry.path))) return prev
      const next = new Set(prev)
      for (const item of manual) if (item.blocked) next.delete(item.entry.path)
      return next
    })
  }, [manual])

  // App leftovers
  const [foundLeftovers, setLeftovers] = useState<AppLeftover[]>([])
  const leftovers = useMemo(() => selectableLeftovers(foundLeftovers, overlapsReview, confirmedDeletedPaths),
    [foundLeftovers, overlapsReview, confirmedDeletedPaths])
  const [leftoversLoading, setLeftoversLoading] = useState(true)
  const [leftoversIncomplete, setLeftoversIncomplete] = useState(false)
  const [selectedLeftovers, setSelectedLeftovers] = useState(() => initialDraft?.leftovers ?? new Set<string>())
  // Security findings are deliberately opt-in and never auto-selected.
  const [selectedSuspicious, setSelectedSuspicious] = useState(() => initialDraft?.suspicious ?? new Set<string>())

  const visibleSuspicious = useMemo(
    () => suspiciousFindings.filter(f => !confirmedDeletedPaths.has(f.path) && !protectionFor(f.path)).sort(bySize),
    [suspiciousFindings, confirmedDeletedPaths, protectionFor],
  )
  const chosenLeftovers = useMemo(() => leftovers.filter(l => selectedLeftovers.has(l.path)), [leftovers, selectedLeftovers])
  const chosenFindings = useMemo(() => visibleSuspicious.filter(f => selectedSuspicious.has(f.path)), [visibleSuspicious, selectedSuspicious])

  const close = useCallback(() => {
    onClose({
      downloads: report, automatic: automatic.current, scan: selectedScanPaths, idleDays,
      leftovers: leftoversLoading ? selectedLeftovers : new Set(chosenLeftovers.map(l => l.path)),
      suspicious: new Set(chosenFindings.map(f => f.path)),
    })
  }, [onClose, report, selectedScanPaths, idleDays, leftoversLoading, selectedLeftovers, chosenLeftovers, chosenFindings])

  useEffect(() => {
    if (securityAnalysis === null) setSelectedSuspicious(new Set())
  }, [securityAnalysis])

  useEffect(() => {
    if (!escapeEnabled) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('[data-clean-menu]')) return
      if (e.target instanceof HTMLInputElement && e.target.type === 'search' && e.target.value) return
      if (page) overview()
      else close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [escapeEnabled, close, page, overview])

  // Strip confirmed-deleted paths from all selections as deletions happen live
  useEffect(() => {
    if (confirmedDeletedPaths.size === 0) return
    setSelectedLeftovers(prev => {
      const next = new Set(prev)
      for (const p of confirmedDeletedPaths) next.delete(p)
      return next
    })
    setSelectedScanPaths(prev => {
      const next = new Set(prev)
      for (const p of confirmedDeletedPaths) next.delete(p)
      return next
    })
    setSelectedSuspicious(prev => {
      const next = new Set(prev)
      for (const p of confirmedDeletedPaths) next.delete(p)
      return next
    })
  }, [confirmedDeletedPaths])

  // Fetch leftovers on mount
  useEffect(() => {
    let acceptResult = true
    setLeftoversLoading(true)
    const timeout = window.setTimeout(() => {
      acceptResult = false
      setLeftovers([])
      setLeftoversIncomplete(true)
      setLeftoversLoading(false)
    }, 35_000)

    window.electronAPI.findAppLeftovers()
      .then((result) => {
        if (!acceptResult) return
        setLeftoversIncomplete(!result.complete)
        setLeftovers(result.groups)
      })
      .catch(() => {
        if (!acceptResult) return
        setLeftovers([])
        setLeftoversIncomplete(true)
      })
      .finally(() => {
        if (!acceptResult) return
        window.clearTimeout(timeout)
        setLeftoversLoading(false)
      })
    return () => {
      acceptResult = false
      window.clearTimeout(timeout)
    }
  }, [])

  const projects = useMemo(() => reviewProjects(projectGroups, idleDays), [projectGroups, idleDays])
  const selectedDevCount = useMemo(() => devEntries.reduce(
    (sum, e) => sum + Number(selectedScanPaths.has(e.path)), 0), [devEntries, selectedScanPaths])

  // Only source-backed bytecode in a fully scanned, inactive project can
  // honor the preselection preference. Installed dependencies stay opt-in.
  const scanAutoSelectedRef = useRef(!!initialDraft)
  useEffect(() => {
    if (!isPremium || scanAutoSelectedRef.current || !homeDir) return
    if (systemEntries.length === 0 && devEntries.length === 0) return // wait for data
    scanAutoSelectedRef.current = true

    const initial = new Set<string>()
    const platform = detectRuntimePlatform()
    for (const e of systemEntries) {
      if (!inDownloads(e.path, homeDir, platform)) initial.add(e.path)
    }
    if (autoSelectDevDependencies && isPremium) {
      for (const project of projects) for (const e of project.caches) {
        if (!inDownloads(e.path, homeDir, platform)) initial.add(e.path)
      }
    }
    automatic.current = new Set(initial)
    setSelectedScanPaths(initial)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [systemEntries, devEntries, homeDir, autoSelectDevDependencies, projects, isPremium])

  // Direct children of system cleanable dirs — individually selectable sub-items.
  const { systemChildEntries, systemChildPaths } = useMemo(() => {
    const extra: DiskEntry[] = []
    const extraPaths = new Set<string>()
    const expandableRoots = new Set<string>()
    for (const entry of systemEntries) {
      if (entry.isDir) expandableRoots.add(entry.path)
    }
    // Only expand eligible parents. Content-only protection also applies to
    // personal folders, and does not make their contents cache suggestions.
    for (const dirPath of expandableRoots) {
      for (const child of fullTree.get(normalizeUiPath(dirPath)) ?? []) {
        if (
          !allCleanable.has(child.path) && !isDevDependency(child) &&
          child.sizeKB > 0 &&
          !confirmedDeletedPaths.has(child.path) &&
          !isCriticalPath(child.path, homeDir) &&
          !overlapsReview(child.path) &&
          !requiresStorageReview(child.path, child.isDir, homeDir, detectRuntimePlatform()) &&
          !isAppleMetadata(child)
        ) {
          extra.push(child)
          extraPaths.add(child.path)
        }
      }
    }
    return { systemChildEntries: extra, systemChildPaths: extraPaths }
  }, [systemEntries, fullTree, allCleanable, confirmedDeletedPaths, homeDir, overlapsReview])

  // System entries that aren't flagged by isCleanable() (e.g. individual logs)
  // must be included in selectablePaths so buildCleanableTree marks them as selectable.
  const systemSelectablePaths = useMemo(() => {
    const paths = new Set<string>(systemChildPaths)
    for (const e of systemEntries) {
      if (!isCleanable(e)) paths.add(e.path)
    }
    return paths
  }, [systemEntries, systemChildPaths])

  // One tree per section — no shared ancestors that could merge the two groups.
  const systemTree = useMemo(
    () => {
      const tree = buildCleanableTree([...systemEntries, ...systemChildEntries], rootPath, systemSelectablePaths)
      const first = tree[0]
      const folders = tree.length === 1 && homeDir && first.path === normalizeUiPath(homeDir) && !first.entry
        ? first.children : tree
      const library = homeDir && normalizeUiPath(homeDir + '/Library')
      return folders.flatMap(node => node.path === library && !node.entry ? node.children : [node])
        .sort((a, b) => b.totalKB - a.totalKB || a.path.localeCompare(b.path))
    },
    [systemEntries, systemChildEntries, rootPath, systemSelectablePaths, homeDir]
  )
  // The general selection shortcut never selects dependencies.
  const treeEntries = useMemo(
    () => [...systemEntries, ...systemChildEntries, ...devEntries, ...selectableCaches, ...downloadOptions],
    [systemEntries, systemChildEntries, devEntries, selectableCaches, downloadOptions]
  )

  const standard = useMemo(() => [...systemEntries, ...systemChildEntries], [systemEntries, systemChildEntries])
  const children = useMemo(() => {
    const result = new Map<string, string[]>()
    for (const entry of systemChildEntries) {
      const parent = pathParent(entry.path)
      const paths = result.get(parent) ?? []
      paths.push(entry.path)
      result.set(parent, paths)
    }
    return result
  }, [systemChildEntries])
  // Per-section "all selected" state
  const allSystemSelected = useMemo(
    () => systemEntries.length > 0 && systemEntries.every(e => selectedScanPaths.has(e.path)),
    [systemEntries, selectedScanPaths]
  )
  const allLeftoversSelected = leftovers.length > 0 && chosenLeftovers.length === leftovers.length
  const allSuspiciousSelected = visibleSuspicious.length > 0 && chosenFindings.length === visibleSuspicious.length

  const toggleScanEntry = useCallback((p: string) => {
    automatic.current.delete(p)
    setSelectedScanPaths(prev => {
      const next = new Set(prev)
      if (next.has(p)) next.delete(p)
      else next.add(p)
      for (const child of children.get(normalizeUiPath(p)) ?? []) next.delete(child)
      return next
    })
  }, [children])

  const toggleGroup = useCallback((items: DiskEntry[], select: boolean) => {
    for (const item of items) if (!select || !selectedScanPaths.has(item.path)) automatic.current.delete(item.path)
    setSelectedScanPaths(prev => {
      const next = new Set(prev)
      for (const item of items) {
        if (select) next.add(item.path)
        else next.delete(item.path)
        for (const child of children.get(normalizeUiPath(item.path)) ?? []) next.delete(child)
      }
      return next
    })
  }, [children, selectedScanPaths])

  const setProjectSelection = useCallback((entries: DiskEntry[], select: boolean) => {
    for (const entry of entries) if (!select) automatic.current.delete(entry.path)
    setSelectedScanPaths(prev => {
      const next = new Set(prev)
      for (const entry of entries) {
        if (select) next.add(entry.path)
        else next.delete(entry.path)
      }
      return next
    })
  }, [])

  const toggleLeftover = useCallback((path: string) => {
    setSelectedLeftovers(prev => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }, [])

  const toggleSuspicious = useCallback((itemPath: string) => {
    setSelectedSuspicious(prev => {
      const next = new Set(prev)
      if (next.has(itemPath)) next.delete(itemPath)
      else next.add(itemPath)
      return next
    })
  }, [])

  // Calculate the footer and the review dialog from the same set of actual paths.
  const reviewEntries = useMemo(() => {
    const scan = treeEntries.filter(e => selectedScanPaths.has(e.path))
    const artifacts = chosenLeftovers.flatMap(l => l.artifacts)
    return collapseOverlappingEntries([...scan, ...artifacts, ...chosenFindings])
  }, [treeEntries, selectedScanPaths, chosenLeftovers, chosenFindings])
  const totalSelectedKB = reviewEntries.reduce((sum, entry) => sum + entry.sizeKB, 0)
  const included = useMemo(() => new Set(reviewEntries.map(e => normalizeUiPath(e.path))), [reviewEntries])

  const inspection = useMemo<Inspection | null>(() => {
    const path = inspectedPath
    if (!path) return null
    const download = downloadRows.find(row => row.entry.path === path)?.file
    const cache = manual.find(i => i.entry.path === path)
    const project = devEntries.some(e => e.path === path)
    const leftover = leftovers.find(i => i.path === path)
    const finding = visibleSuspicious.find(i => i.path === path)
    const category = download ? categories.downloads : cache ? categories.caches : project ? categories.projects : leftover ? categories.leftovers
      : standard.some(e => e.path === path) ? categories.standard : finding ? categories.security : null
    const parent = selectedParent(path, included)
    const blocked = !isPremium ? 'Smart Clean is in preview mode.'
      : parent ? 'Already included with a selected folder.'
      : !category ? 'This item is outside Smart Clean.'
      : cache?.blocked
    const detail = download ? downloadHint(download).detail : leftover?.location ?? finding?.summary
    return {
      path, category: category?.title, detail, blocked,
      selected: !!parent || (leftover ? selectedLeftovers.has(path) : included.has(normalizeUiPath(path))),
      toggle: blocked ? undefined : () => {
        if (leftover) toggleLeftover(path)
        else if (category === categories.security) toggleSuspicious(path)
        else toggleScanEntry(path)
      },
    }
  }, [inspectedPath, downloadRows, devEntries, manual, leftovers, visibleSuspicious, standard, included, isPremium,
    selectedLeftovers, toggleLeftover, toggleSuspicious, toggleScanEntry])
  useEffect(() => onInspection(inspection), [inspection, onInspection])

  const rows = useMemo(() => {
    const result: CategoryRow[] = []
    const count = (items: { path: string }[]) => items.filter(e => included.has(normalizeUiPath(e.path))).length
    const size = (items: { sizeKB: number }[]) => items.reduce((sum, e) => sum + e.sizeKB, 0)
    if (systemEntries.length) result.push({ id: 'standard', priority: 'suggested', amount: size(systemEntries),
      description: standardSummary(systemEntries, homeDir), selected: count(standard) })
    if (cacheGroups.length) result.push({ id: 'caches', priority: cacheGroups[0].priority, amount: size(cacheGroups),
      description: plural(cacheGroups.length, 'group'), selected: count(selectableCaches) })
    if (projects.length) result.push({ id: 'projects', priority: projects[0].priority, amount: size(projects),
      description: plural(devEntries.length, 'folder'), selected: selectedDevCount })
    // Downloads can start a local check even before it has any results.
    if (downloadEntries.length && (!report || checking || downloadOptions.length)) {
      result.push({ id: 'downloads', priority: 'check', amount: downloadOptions.length ? size(downloadOptions) : undefined,
        description: checking ? 'Checking locally…' : failed ? 'Try checking again' : !report ? 'Check duplicates & installers'
          : plural(downloadOptions.length, 'file') + ' to review', selected: count(downloadOptions) })
    }
    if (leftovers.length) result.push({ id: 'leftovers', priority: 'suggested', amount: size(leftovers),
      description: plural(leftovers.length, 'app'), selected: chosenLeftovers.length })
    if (isPremium && visibleSuspicious.length) result.push({ id: 'security', priority: 'check', amount: size(visibleSuspicious),
      description: plural(visibleSuspicious.length, 'finding'), selected: chosenFindings.length })
    return result.sort(byAmount)
  }, [homeDir, downloadEntries, downloadOptions, report, checking, failed, systemEntries, standard, cacheGroups,
    selectableCaches, projects, devEntries, selectedDevCount, leftovers, chosenLeftovers, isPremium, visibleSuspicious, chosenFindings, included])

  const clearAll = () => {
    automatic.current.clear()
    setSelectedScanPaths(new Set())
    setSelectedLeftovers(new Set())
    setSelectedSuspicious(new Set())
  }
  const elsewhere = useMemo(() => {
    if (!page) return 0
    const local = page === 'downloads' ? downloadOptions : page === 'standard' ? standard : page === 'projects' ? devEntries
      : page === 'caches' ? selectableCaches : page === 'security' ? visibleSuspicious : leftovers.flatMap(l => l.artifacts)
    const paths = new Set(local.map(entry => normalizeUiPath(entry.path)))
    return reviewEntries.filter(entry => !paths.has(normalizeUiPath(entry.path))).length
  }, [page, downloadOptions, standard, devEntries, selectableCaches, visibleSuspicious, leftovers, reviewEntries])
  const title = page ? categories[page].title : 'Smart Clean'
  return <section className="inspector-panel clean-panel" aria-label="Smart Clean">
    <header className="inspector-head">
      {page
        ? <button type="button" ref={back} className="icon-action clean-back" onClick={overview}
            aria-label="Back to Smart Clean" title="Back to Smart Clean"><ChevronLeft size={20} /></button>
        : <Sparkles className="head-symbol" size={18} />}
      <h2>{title}</h2>
      {!isPremium && <span className="preview-tag">Preview</span>}
      <button type="button" className="icon-action" aria-label="Close Smart Clean" title="Close Smart Clean"
        onClick={close}><X size={17} /></button>
    </header>
    <div className="panel-page scrollbar-dark" hidden={!!page}>
      {rows.length ? <CleanOverview rows={rows} open={isPremium ? open : onUpgrade} premium={isPremium} />
        : <p role="status" className="category-note">{leftoversLoading ? 'Checking for app leftovers…' : 'No items available to clean.'}</p>}
    </div>
    {isPremium && visited.has('downloads') && <div className="panel-page scrollbar-dark" hidden={page !== 'downloads'}>
      <Downloads rows={downloadRows} limited={report?.limited || downloadsPartial} checking={checking} failed={failed}
        onCheck={checkDownloads} selected={selectedScanPaths} inspectedPath={inspectedPath}
        onToggle={toggleScanEntry} onInfo={onInfo} onReveal={onRevealInFinder} />
    </div>}
    {isPremium && visited.has('projects') && <div className="panel-page scrollbar-dark" hidden={page !== 'projects'}>
      <SectionBlock title={plural(devEntries.length, 'project package folder')}
        selectLabel={selectedDevCount > 0 ? 'Deselect ' + selectedDevCount : undefined}
        onSelect={() => setProjectSelection(devEntries, false)}>
        <DeveloperProjects projects={projects} days={idleDays} inspectedPath={inspectedPath}
          selected={selectedScanPaths} onToggle={toggleScanEntry} onCaches={setProjectSelection}
          onDays={days => {
            if (days > idleDays) {
              const affected = projects.filter(p => p.ageDays !== null && p.ageDays < days)
              setProjectSelection(affected.flatMap(p => p.caches), false)
            }
            setIdleDays(days)
          }}
          onInfo={onInfo} onReveal={onRevealInFinder} />
      </SectionBlock>
    </div>}
    {isPremium && visited.has('caches') && <div className="panel-page scrollbar-dark" hidden={page !== 'caches'}>
      {!cacheGroups.length ? <p role="status" className="category-note">No caches available to clean.</p> :
        <SectionBlock title={plural(cacheGroups.length, 'group') + ' · ' + plural(selectableCaches.length, 'item')}
          selectLabel={selectableCaches.some(e => selectedScanPaths.has(e.path)) ? 'Deselect caches' : undefined}
          onSelect={() => setProjectSelection(selectableCaches, false)}>
          <BuildCacheGroups groups={cacheGroups} selected={selectedScanPaths}
            days={cacheDays} setDays={setCacheDays}
            inspectedPath={inspectedPath} onToggle={toggleScanEntry}
            onInfo={onInfo} onReveal={onRevealInFinder} />
        </SectionBlock>}
    </div>}
    {isPremium && visited.has('standard') && <div className="panel-page scrollbar-dark" hidden={page !== 'standard'}>
      <SectionBlock title={plural(systemEntries.length, 'item') + ' found'}
        selectLabel={allSystemSelected ? 'Deselect' : 'Select all'}
        onSelect={() => toggleGroup(systemEntries, !allSystemSelected)}>
        {systemTree.map(node => <TreeItem key={node.path} node={node} depth={0} selectedPaths={selectedScanPaths}
          inspectedPath={inspectedPath} onToggle={toggleScanEntry} onBatch={toggleGroup} onInfo={onInfo}
          onRevealInFinder={onRevealInFinder} />)}
      </SectionBlock>
    </div>}
    {isPremium && visited.has('security') && <div className="panel-page scrollbar-dark" hidden={page !== 'security'}>
      {!visibleSuspicious.length ? <p role="status" className="category-note">No items available for review.</p> :
        <SectionBlock title="Startup items & unusual files"
          selectLabel={allSuspiciousSelected ? 'Deselect' : 'Select all'}
          onSelect={() => setSelectedSuspicious(new Set(allSuspiciousSelected ? [] : visibleSuspicious.map(f => f.path)))}>
          <p className="category-note">These items may be harmless. Nerion leaves them unchecked for you to review.</p>
          {securityAnalysis === 'partial' && <p className="category-note">Nerion couldn’t read some folders or startup items.</p>}
          {visibleSuspicious.map(finding => (
            <SuspiciousRow key={finding.id} item={finding} inspectedPath={inspectedPath} onInfo={onInfo}
              checked={selectedSuspicious.has(finding.path)}
              onToggle={() => toggleSuspicious(finding.path)}
              onReveal={() => onRevealInFinder(finding.path)} />
          ))}
          {visibleSuspicious.some(finding => finding.category === 'background-item') && (
            <p className="category-note">Removing a startup item prevents future starts. It won’t stop a program that’s already running.</p>
          )}
        </SectionBlock>}
    </div>}
    {isPremium && visited.has('leftovers') && <div className="panel-page scrollbar-dark" hidden={page !== 'leftovers'}>
      {!leftovers.length ? <p role="status" className="category-note">No leftovers available to clean.</p> :
        <SectionBlock title="Data from removed apps"
          selectLabel={allLeftoversSelected ? 'Deselect' : 'Select all'}
          onSelect={() => setSelectedLeftovers(new Set(allLeftoversSelected ? [] : leftovers.map(l => l.path)))}>
          {leftoversIncomplete && <p className="category-note">Nerion couldn’t read some protected folders.</p>}
          {leftovers.map(item => (
            <LeftoverRow key={item.id} inspectedPath={inspectedPath} item={item}
              checked={selectedLeftovers.has(item.path)}
              onToggle={() => toggleLeftover(item.path)}
              onReveal={() => onRevealInFinder(item.path)}
              onInfo={onInfo} />
          ))}
        </SectionBlock>}
    </div>}
    <footer className="inspector-foot">
      {isPremium ? <>
        {elsewhere > 0 && <div className="elsewhere">
          <span>{elsewhere.toLocaleString()} selected elsewhere</span><button type="button" onClick={overview}>View all</button>
        </div>}
        <div className="clean-total">
          <div aria-live="polite" aria-atomic="true">
            <strong>{formatSize(totalSelectedKB)}</strong>
            <span>{reviewEntries.length ? reviewEntries.length.toLocaleString() + ' selected' : 'Nothing selected'}</span>
          </div>
          {reviewEntries.length > 0 && <button type="button" className="clear-all" onClick={clearAll}>Deselect all</button>}
          <button type="button" className="panel-action primary" disabled={!reviewEntries.length}
            onClick={() => onReview(smartReview(reviewEntries, automatic.current, homeDir, projects, cacheGroups,
              chosenLeftovers, chosenFindings, report?.findings))}>Review <ArrowRight size={15} /></button>
        </div>
      </> : <button type="button" onClick={onUpgrade} className="panel-action primary">
        Unlock Smart Clean <ArrowRight size={15} />
      </button>}
    </footer>
  </section>
}
