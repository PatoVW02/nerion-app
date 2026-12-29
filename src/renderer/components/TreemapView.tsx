import { useRef, useState, useLayoutEffect, useMemo, useEffect } from 'react'
import { DiskEntry } from '../types'
import { Search, X } from 'lucide-react'
import type { ProtectionFor } from '../../shared/protection'
import { ScanReportButton, type ScanReportProps } from './ScanReport'
import { EmptyState } from './EmptyState'
import { ScanningLoader } from './ScanningLoader'
import { SelectionBar } from './SelectionBar'
import { getVirtualWindow } from '../utils/virtual-list'
import { smallerItemFilter } from '../utils/storage-map'
import { MapCanvas } from './MapCanvas'
import { folderTones, MapItem, type MapActions } from './MapItems'
import { pathBasename } from '../utils/path'
import './storage-map.css'

interface TreemapViewProps extends ScanReportProps {
  protectionFor: ProtectionFor
  virtualRoot: boolean
  entries: DiskEntry[]
  scanning: boolean
  scanningPath?: string
  error: string | null
  selectedPaths: Set<string>
  onNavigate: (entry: DiskEntry) => void
  onInfo: (entry: DiskEntry) => void
  onContextMenu: (entry: DiskEntry, x: number, y: number) => void
  onToggleSelect: (entry: DiskEntry) => void
  /** Add (select=true) or remove (select=false) a batch of entries from the selection */
  onBatchToggle: (entries: DiskEntry[], select: boolean) => void
  /** All currently selected entries — drives the compact selection bar */
  selectedEntries: DiskEntry[]
  onDeselect: () => void
  onContinue: () => void
}

function folderDisplayName(path: string): string {
  if (!path || path === '/') return 'startup disk'
  return pathBasename(path)
}

type SortField = 'name' | 'size' | 'created'
type SortDir   = 'asc' | 'desc'

function fmtDate(iso: string | undefined): string {
  if (!iso) return '–'
  try {
    const d = new Date(iso)
    const now = new Date()
    if (d.getFullYear() === now.getFullYear()) {
      return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
    }
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: '2-digit' })
  } catch { return '–' }
}

function SortIcon({ active, dir }: { active: boolean; dir: SortDir }) {
  if (!active) return (
    <svg className="w-2.5 h-2.5 opacity-25" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M8 9l4-4 4 4M16 15l-4 4-4-4" />
    </svg>
  )
  return dir === 'asc'
    ? <svg className="w-2.5 h-2.5 text-blue-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 15l7-7 7 7" />
      </svg>
    : <svg className="w-2.5 h-2.5 text-blue-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M19 9l-7 7-7-7" />
      </svg>
}

const PANEL_MIN_W = 200
const PANEL_DEFAULT_W = 388
const PANEL_MAX_RATIO = 0.75
const TREEMAP_MIN_W = 260
const LIST_ROW_HEIGHT = 35
const LIST_OVERSCAN = 8

function getPanelMaxWidth(): number {
  if (typeof window === 'undefined') return PANEL_DEFAULT_W
  return Math.max(PANEL_MIN_W, Math.floor(window.innerWidth * PANEL_MAX_RATIO) - TREEMAP_MIN_W)
}

export function TreemapView({
  homeDir, issues, summary, windows, protectedOnly, protectionFor,
  virtualRoot,
  entries,
  scanning,
  scanningPath,
  onInfo,
  error,
  selectedPaths,
  onNavigate,
  onContextMenu,
  onToggleSelect,
  onBatchToggle,
  selectedEntries,
  onDeselect,
  onContinue,
}: TreemapViewProps) {
  const [hovered, highlight] = useState<DiskEntry | null>(null)
  const [subset, setSubset] = useState<{
    folder?: string; includes: (entry: DiskEntry) => boolean; query: string
  } | null>(null)
  const smaller = subset?.folder === scanningPath ? subset : null
  // Keep membership stable as the map repacks. Resolve against the current
  // entries so a size change or removal never leaves a stale tile.
  const currentEntries = useMemo(() => smaller
    ? entries.filter(smaller.includes)
    : entries, [entries, smaller])
  const listViewportRef = useRef<HTMLDivElement>(null)
  const listScrollFrame = useRef<number | null>(null)
  const [listViewportHeight, setListViewportHeight] = useState(0)
  const [listScrollTop, setListScrollTop] = useState(0)

  // ── Panel resize ───────────────────────────────────────────────────────────
  const [panelWidth, setPanelWidth] = useState(PANEL_DEFAULT_W)
  const isDragging = useRef(false)
  const dragStartX = useRef(0)
  const dragStartW = useRef(0)

  function onResizeMouseDown(e: React.MouseEvent) {
    e.preventDefault()
    isDragging.current = true
    dragStartX.current = e.clientX
    dragStartW.current = e.currentTarget.parentElement?.clientWidth ?? panelWidth
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
  }

  useEffect(() => {
    function onMouseMove(e: MouseEvent) {
      if (!isDragging.current) return
      const delta = e.clientX - dragStartX.current
      const next = Math.max(PANEL_MIN_W, Math.min(getPanelMaxWidth(), dragStartW.current + delta))
      setPanelWidth(next)
    }
    function onMouseUp() {
      if (!isDragging.current) return
      isDragging.current = false
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
    return () => {
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
    }
  }, [])

  useEffect(() => () => {
    if (listScrollFrame.current !== null) cancelAnimationFrame(listScrollFrame.current)
  }, [])

  useEffect(() => {
    function syncPanelWidthToViewport() {
      setPanelWidth((prev) => Math.max(PANEL_MIN_W, Math.min(getPanelMaxWidth(), prev)))
    }

    syncPanelWidthToViewport()
    window.addEventListener('resize', syncPanelWidthToViewport)
    return () => window.removeEventListener('resize', syncPanelWidthToViewport)
  }, [])

  // ── List panel sort state ──────────────────────────────────────────────────
  const [sortField, setSortField] = useState<SortField>('size')
  const [sortDir,   setSortDir]   = useState<SortDir>('desc')

  // Created dates loaded lazily after each scan completes (path → ISO string)
  const [itemDates, setItemDates] = useState<Record<string, string>>({})

  useLayoutEffect(() => {
    const element = listViewportRef.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.height) setListViewportHeight(entry.contentRect.height)
    })
    observer.observe(element)
    setListViewportHeight(element.clientHeight)
    return () => observer.disconnect()
  }, [])

  const [query, setQuery] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const term = query.trim().toLocaleLowerCase()
  useEffect(() => {
    const find = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'f' || !search.current?.getClientRects().length ||
          document.querySelector('[role="dialog"], .settings-surface') ||
          (event.target instanceof Element && event.target.closest('input,textarea,[contenteditable=true]'))) return
      event.preventDefault()
      search.current?.select()
    }
    window.addEventListener('keydown', find)
    return () => window.removeEventListener('keydown', find)
  }, [])
  useLayoutEffect(() => {
    setQuery('')
    setSubset(null)
  }, [scanningPath])
  useLayoutEffect(() => {
    if (smaller && !currentEntries.length) {
      setQuery(smaller.query)
      setSubset(null)
    }
  }, [smaller, currentEntries])
  useLayoutEffect(() => {
    if (!scanning && !virtualRoot) highlight(item => item && entries.includes(item) ? item : null)
  }, [scanning, virtualRoot, entries])
  // A scan batch can change the largest item, and completion changes the
  // source array. Neither should send someone back to the top of the list.
  useLayoutEffect(() => {
    highlight(null)
    setListScrollTop(0)
    if (listViewportRef.current) listViewportRef.current.scrollTop = 0
  }, [scanningPath, term, smaller])
  useEffect(() => {
    setItemDates({})
  }, [scanningPath, scanning])

  const visibleEntries = useMemo(() => currentEntries.filter(e => e.sizeKB > 0 &&
    (!term || e.name.toLocaleLowerCase().includes(term))), [currentEntries, term])

  function openSmaller(start: number) {
    setSubset({ folder: scanningPath, includes: smallerItemFilter(visibleEntries, start, virtualRoot), query })
    setQuery('')
  }
  function backToMap() {
    setQuery(smaller?.query ?? '')
    setSubset(null)
  }
  // Quick Scan rebuilds its virtual root rows after every batch.
  const active = hovered && virtualRoot
    ? visibleEntries.find(entry => entry.path === hovered.path) ?? null
    : hovered
  const tones = useMemo(() => folderTones(entries), [entries])
  const actions: MapActions = {
    tones, active, highlight, selectedPaths, homeDir, protectionFor, onNavigate, onToggleSelect, onContextMenu, onInfo,
  }

  // ── List panel — sorted entries ────────────────────────────────────────────
  const sortedEntries = useMemo(() => {
    const arr = [...visibleEntries]
    arr.sort((a, b) => {
      let cmp = 0
      if (sortField === 'name') {
        cmp = a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
      } else if (sortField === 'size') {
        cmp = a.sizeKB - b.sizeKB
      } else {
        const da = itemDates[a.path] ?? ''
        const db = itemDates[b.path] ?? ''
        cmp = da < db ? -1 : da > db ? 1 : 0
      }
      return sortDir === 'asc' ? cmp : -cmp
    })
    return arr
  }, [visibleEntries, sortField, sortDir, itemDates])

  const virtualWindow = useMemo(
    () => getVirtualWindow(sortedEntries.length, listScrollTop, listViewportHeight, LIST_ROW_HEIGHT, LIST_OVERSCAN),
    [sortedEntries.length, listScrollTop, listViewportHeight],
  )
  const virtualEntries = useMemo(
    () => sortedEntries.slice(virtualWindow.start, virtualWindow.end),
    [sortedEntries, virtualWindow.start, virtualWindow.end],
  )
  const metadataTargets = useMemo(
    () => sortField === 'created' ? visibleEntries : virtualEntries,
    [sortField, visibleEntries, virtualEntries],
  )

  // Creation dates are deliberately demand-loaded. The previous all-at-once
  // pass could issue thousands of extra stat calls immediately after a scan.
  useEffect(() => {
    if (scanning || entries.length === 0) return
    const missing = metadataTargets.filter((entry) => !itemDates[entry.path])
    if (missing.length === 0) return

    let cancelled = false
    let nextIndex = 0
    const batch: Record<string, string> = {}
    const workerCount = Math.min(sortField === 'created' ? 2 : 4, missing.length)
    const loadNext = async () => {
      while (!cancelled) {
        const index = nextIndex++
        if (index >= missing.length) return
        const entry = missing[index]
        try {
          const stats = await window.electronAPI.getItemStats(entry.path)
          if (!cancelled && 'created' in stats && stats.created) batch[entry.path] = stats.created
        } catch {
          // One disappearing/inaccessible entry must not abort the visible batch.
        }
      }
    }

    void Promise.all(Array.from({ length: workerCount }, () => loadNext())).then(() => {
      if (!cancelled && Object.keys(batch).length > 0) {
        setItemDates((previous) => ({ ...previous, ...batch }))
      }
    })
    return () => { cancelled = true }
  }, [scanning, metadataTargets, itemDates, sortField])

  function handleListScroll(scrollTop: number) {
    if (listScrollFrame.current !== null) cancelAnimationFrame(listScrollFrame.current)
    highlight(null)
    listScrollFrame.current = requestAnimationFrame(() => {
      listScrollFrame.current = null
      setListScrollTop(scrollTop)
    })
  }

  function handleSortClick(field: SortField) {
    if (field === sortField) {
      setSortDir(d => d === 'asc' ? 'desc' : 'asc')
    } else {
      setSortField(field)
      setSortDir(field === 'name' ? 'asc' : 'desc')
    }
  }

  // ── Selection helpers ──────────────────────────────────────────────────────
  // A bulk action must never include the entire contents of a protected root.
  const selectableEntries = useMemo(
    () => virtualRoot ? [] : visibleEntries.filter(e => !protectionFor(e.path)),
    [visibleEntries, virtualRoot, protectionFor]
  )
  const selectedCount = useMemo(() => selectedPaths.size
    ? selectableEntries.reduce((sum, e) => sum + Number(selectedPaths.has(e.path)), 0)
    : 0, [selectableEntries, selectedPaths])
  const allSelected     = selectableEntries.length > 0 && selectedCount === selectableEntries.length
  const someSelected    = selectedCount > 0 && !allSelected


  function handleSelectAll() {
    if (allSelected || someSelected) {
      onBatchToggle(selectableEntries, false)
    } else {
      onBatchToggle(selectableEntries, true)
    }
  }

  const folderName = scanningPath ? folderDisplayName(scanningPath) : undefined
  const hasEntries = visibleEntries.length > 0

  return (
    <div className="storage-content flex flex-row w-full h-full overflow-hidden"
      onKeyDown={event => {
        if (event.key === 'Escape' && smaller && !event.defaultPrevented) {
          event.stopPropagation()
          backToMap()
        }
      }}>

      {/* ── Left list panel ─────────────────────────────────────────────────── */}
      <div
        className="storage-list flex flex-col shrink-0 overflow-hidden relative"
        style={{ width: panelWidth }}
      >

        {/* Drag handle — right edge */}
        <div
          onMouseDown={onResizeMouseDown}
          className="storage-list-resize absolute top-0 right-0 w-1 h-full cursor-col-resize z-20 group"
        >
          <div className="w-px h-full bg-white/[0.06] group-hover:bg-white/20 transition-colors" />
        </div>

        <div className="map-search-row">
          <div className="map-search">
            <Search size={15} />
            <input ref={search} type="text" aria-label={smaller ? 'Filter smaller items' : 'Filter this folder'} value={query}
              placeholder={smaller ? 'Filter smaller items' : 'Filter this folder'} onChange={e => setQuery(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Escape' && query) { e.stopPropagation(); setQuery('') }
              }} />
            {query ? <button type="button" aria-label="Clear filter" onClick={() => { setQuery(''); search.current?.focus() }}>
              <X size={15} /></button> : <kbd>{navigator.platform.startsWith('Mac') ? '⌘ F' : 'Ctrl F'}</kbd>}
          </div>
          {!scanning && <ScanReportButton homeDir={homeDir} issues={issues} summary={summary}
            windows={windows} protectedOnly={protectedOnly} />}
        </div>
        {/* Column headers */}
        <div className="map-columns flex items-center gap-0 px-3 py-2 border-b border-white/[0.06] shrink-0">
          {/* Select-all checkbox */}
          {virtualRoot ? <span className="w-6 shrink-0" /> : <button
            type="button"
            onClick={handleSelectAll} disabled={selectableEntries.length === 0}
            role="checkbox" aria-checked={someSelected ? 'mixed' : allSelected}
            aria-label={allSelected || someSelected ? 'Deselect visible unprotected items' : 'Select visible unprotected items'}
            title={allSelected || someSelected ? 'Deselect visible items' : 'Select visible items except protected folders'}
            className={[
              'shrink-0 w-4 h-4 mr-2 rounded border flex items-center justify-center transition-all duration-100 cursor-pointer',
              allSelected || someSelected
                ? 'bg-blue-500 border-blue-400'
                : 'bg-black/30 border-white/25 hover:border-white/50'
            ].join(' ')}
          >
            {allSelected && (
              <svg className="w-2.5 h-2.5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
              </svg>
            )}
            {someSelected && (
              <svg className="w-2.5 h-2.5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 12h14" />
              </svg>
            )}
          </button>}

          <button
            onClick={() => handleSortClick('name')}
            className={[
              'flex items-center gap-1 flex-1 min-w-0 text-left text-[11px] font-medium transition-colors',
              sortField === 'name' ? 'text-zinc-200' : 'text-zinc-400 hover:text-zinc-200'
            ].join(' ')}
          >
            <span>Name</span>
            <SortIcon active={sortField === 'name'} dir={sortDir} />
          </button>
          <span className="w-6 shrink-0" />
          <button
            onClick={() => handleSortClick('size')}
            className={[
              'flex items-center justify-end gap-1 w-14 shrink-0 text-[11px] font-medium transition-colors',
              sortField === 'size' ? 'text-zinc-200' : 'text-zinc-400 hover:text-zinc-200'
            ].join(' ')}
          >
            <SortIcon active={sortField === 'size'} dir={sortDir} />
            <span>Size</span>
          </button>
          <button data-created
            onClick={() => handleSortClick('created')}
            className={[
              'flex items-center justify-end gap-1 w-16 shrink-0 text-[11px] font-medium transition-colors',
              sortField === 'created' ? 'text-zinc-200' : 'text-zinc-400 hover:text-zinc-200'
            ].join(' ')}
          >
            <SortIcon active={sortField === 'created'} dir={sortDir} />
            <span>Created</span>
          </button>
        </div>

        {error && hasEntries && (!summary || summary.cancelled) && <p role="status" className="p-2 text-xs text-amber-300">{error}</p>}

        {/* Rows */}
        <div
          ref={listViewportRef}
          onScroll={(event) => handleListScroll(event.currentTarget.scrollTop)}
          className="map-scroll flex-1 overflow-y-auto min-h-0 scrollbar-dark"
        >
          {!hasEntries && !scanning ? (
            <p className="text-xs text-zinc-400 text-center mt-8">{term ? 'No matching items' : 'No items'}</p>
          ) : (
            <div className="relative" style={{ height: virtualWindow.totalHeight }}>
              {virtualEntries.map((entry, index) => <MapItem key={entry.path}
                entry={entry} layout="row" actions={actions} date={fmtDate(itemDates[entry.path])}
                style={{ top: virtualWindow.offsetTop + index * LIST_ROW_HEIGHT, height: LIST_ROW_HEIGHT }} />)}
            </div>
          )}
        </div>

        {/* Compact selection bar — pinned to the bottom of the panel */}
        {selectedEntries.length > 0 && (
          <SelectionBar
            compact
            selectedEntries={selectedEntries}
            onDeselect={onDeselect}
            onContinue={onContinue}
          />
        )}
      </div>

      <div className="storage-map">
        {term && !hasEntries ? (
          <div className="scan-progress">
            <p>{scanning ? 'No matches yet.' : smaller ? 'No matches among the smaller items.' : 'No matches in this folder.'}</p>
            <button className="scan-link" onClick={() => setQuery('')}>Clear filter</button>
            {smaller && <button className="scan-link" onClick={backToMap}>Back to map</button>}
          </div>
        ) : !hasEntries ? (
          scanning ? <ScanningLoader folderName={folderName} />
            : error ? <EmptyState type="error" error={error} /> : <EmptyState type="empty" />
        ) : <MapCanvas key={scanningPath} entries={visibleEntries} actions={actions}
          filter={term} smaller={!!smaller} openSmaller={openSmaller} back={backToMap} />}
      </div>
    </div>
  )
}
