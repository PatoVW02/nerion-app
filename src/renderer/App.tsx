import { memo, type ReactElement, useState, useCallback, useMemo, useRef, useEffect } from 'react'
import { Toolbar } from './components/Toolbar'
import { BottomBar } from './components/BottomBar'
import { Breadcrumb } from './components/Breadcrumb'
import { TreemapView } from './components/TreemapView'
import { ContextMenu } from './components/ContextMenu'
import { ScanStart } from './components/ScanStart'
import { ScanAccessPrompt } from './components/ScanReport'
import { onlyProtectedSkips } from './utils/scan-report'
import { ScanOverview } from './components/ScanOverview'
import { CacheBreakdown } from './components/CacheBreakdown'
import { cacheChildren, cacheCoverage, cacheSelection, chooseCaches } from './utils/cache-coverage'
import { changeSelection, initialSelection, securityExclusions, standardChildren, standardCleanup,
  type ChangeSelection, type ScanSelection } from './utils/clean-selection'
import { defaultScanPath, scanLocation, temporaryReview, type ResultsView } from './utils/scan-overview'
import { InspectorDock } from './components/InspectorDock'
import type { Inspection, PanelName } from './utils/inspector'
import { InfoPanel } from './components/InfoPanel'
import { SmartCleanPanel, type CleanDraft } from './components/SmartCleanPanel'
import { inDownloads, type DownloadFinding } from '../shared/downloads'
import type { ReviewRequest } from './utils/cleanup-review'
import { ReviewPanel } from './components/ReviewPanel'
import { useNavigation } from './hooks/useNavigation'
import { useTreeScanner } from './hooks/useTreeScanner'
import { isDevDependency } from './utils/cleanable'
import { useCacheGroups } from './hooks/useCacheGroups'
import { reviewCaches } from './utils/cache-groups'
import { createProjectIndex, DEFAULT_IDLE_DAYS, groupDependencies, reviewProjects } from './utils/project-dependencies'
import { scanProtection } from '../shared/protection'
import { DiskEntry, PlatformInfo, type DeleteBatchResult } from './types'
import { SettingsPanel } from './components/SettingsPanel'
import type { SettingsTab } from './components/SettingsPanel'
import { OnboardingFlow } from './components/OnboardingFlow'
import { useLicense } from './hooks/useLicense'
import { UpgradeModal } from './components/UpgradeModal'
import { LicenseModal } from './components/LicenseModal'
import { WhatsNewModal } from './components/WhatsNewModal'
import { getDefaultQuickScanFolders, getQuickScanRootPath } from '../shared/policy'
import { isSameOrDescendantPath, normalizeUiPath } from './utils/path'
import { usePlatformAppearance } from './hooks/usePlatformAppearance'
import { ScanTree } from './utils/scan-tree'
import { canStartFileScan, quickScanRoots } from './utils/scan-state'
import { requiresStorageReview } from '../shared/storage-guide'
import { createCleanupCollector } from '../shared/cleanup-candidates'
import { isCoveredByRemovedPath } from './utils/deletion-selection'

interface ContextMenuState {
  entry: DiskEntry
  x: number
  y: number
}

interface UpdateToastState {
  version: string
  downloaded: boolean
}

function getTreeEntries(tree: ReadonlyMap<string, DiskEntry[]>, targetPath: string | null): DiskEntry[] {
  if (!targetPath) return []

  return tree.get(normalizeUiPath(targetPath)) ?? []
}

type ScanMode = 'quick' | 'deep'

const FREE_DELETE_LIMIT_PER_MONTH = 15

export function App() {
  usePlatformAppearance()
  const [onboardingDone, setOnboardingDone] = useState<boolean | null>(null)
  const [customizing, setCustomizing] = useState(false)
  const [bootstrapError, setBootstrapError] = useState(false)

  const loadBootstrapSettings = useCallback(() => {
    setBootstrapError(false)
    setOnboardingDone(null)
    window.electronAPI.getSettings()
      .then((settings) => setOnboardingDone(settings.onboardingComplete))
      .catch(() => setBootstrapError(true))
  }, [])

  useEffect(() => {
    loadBootstrapSettings()
  }, [loadBootstrapSettings])

  if (onboardingDone === null) {
    return (
      <div className="app-shell flex h-screen items-center justify-center text-zinc-100">
        {bootstrapError ? (
          <div role="alert" className="flex max-w-sm flex-col items-center gap-3 px-6 text-center">
            <p className="text-sm font-medium text-zinc-200">Nerion could not load its settings.</p>
            <p className="text-xs leading-relaxed text-zinc-500">Check that you can open the app data folder, then try again.</p>
            <button
              onClick={loadBootstrapSettings}
              className="rounded-md bg-blue-600 px-4 py-1.5 text-xs font-medium text-white transition-colors hover:bg-blue-500"
            >
              Retry
            </button>
          </div>
        ) : (
          <div role="status" className="flex items-center gap-2 text-xs text-zinc-500">
            <span className="h-3 w-3 animate-spin rounded-full border border-transparent border-t-zinc-400" />
            Loading Nerion…
          </div>
        )}
      </div>
    )
  }

  if (!onboardingDone && customizing) {
    return <OnboardingFlow onComplete={() => setOnboardingDone(true)} onSkip={() => setCustomizing(false)} />
  }

  return <AppShell firstRun={!onboardingDone} onSetup={() => setCustomizing(true)} onDismiss={() => {
    window.electronAPI.markOnboardingComplete().then(() => setOnboardingDone(true)).catch(() => {})
  }} />
}

// While Overview is visible, keep the last map mounted without laying it
// out for every scanner batch. Quick Scan starts with no map to preserve.
const ScanMap = memo(function ScanMap({ children }: { children: ReactElement | null }) {
  return children
}, (_, next) => next.children === null)

function AppShell({ firstRun, onSetup, onDismiss }: { firstRun: boolean; onSetup: () => void; onDismiss: () => void }) {
  const MODAL_SWITCH_DELAY_MS = 200
  const [scanMode, setScanMode] = useState<ScanMode>('quick')
  const [platformInfo, setPlatformInfo] = useState<PlatformInfo | null>(null)
  const [showDevDeps, setShowDevDeps] = useState(false)
  const [deleteImmediately, setDeleteImmediately] = useState(false)
  const [quickScanFolders, setQuickScanFolders] = useState<string[]>([])
  const [homeDir, setHomeDir] = useState<string | null>(null)
  const [deleteQuotaUsed, setDeleteQuotaUsed] = useState(0)
  const [initialDataState, setInitialDataState] = useState<'loading' | 'ready' | 'error'>('loading')

  // Derived from homeDir — the ~/Library path used as quick scan root
  const QUICK_SCAN_PATH = useMemo(
    () => {
      const value = getQuickScanRootPath(homeDir, platformInfo?.id ?? 'macos')
      return value ?? null
    },
    [homeDir, platformInfo]
  )

  // Load initial settings + home dir from main process (process.env.HOME is
  // not reliably available in the Vite-built renderer bundle)
  const loadInitialData = useCallback(() => {
    setInitialDataState('loading')
    Promise.all([
      window.electronAPI.getSettings(),
      window.electronAPI.getHomeDir(),
      window.electronAPI.getPlatformInfo(),
    ]).then(([s, home, platform]) => {
      const defaults = getDefaultQuickScanFolders(platform.id)
      setShowDevDeps(s.showDevDependencies ?? false)
      setDeleteImmediately(s.deleteImmediately ?? false)
      setQuickScanFolders(Array.isArray(s.quickScanFolders) ? s.quickScanFolders : defaults)
      setDeleteQuotaUsed(s.deleteQuota?.used ?? 0)
      setHomeDir(home)
      setPlatformInfo(platform)
      setInitialDataState('ready')
    }).catch(() => setInitialDataState('error'))
  }, [])

  useEffect(() => {
    loadInitialData()
  }, [loadInitialData])
  const [chosenPath, setChosenPath] = useState<string | null>(null)
  const platform = platformInfo?.id ?? 'macos'
  const selectedPath = chosenPath ?? defaultScanPath(homeDir, platform)
  const [rootPath, setRootPath] = useState<string | null>(null)
  const [selectedPaths, setSelectedPaths] = useState<Map<string, DiskEntry>>(new Map())
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const [options, setOptions] = useState(true)
  const [view, setView] = useState<ResultsView>('overview')
  const [showCaches, setShowCaches] = useState(false)
  const [cacheRefresh, setCacheRefresh] = useState(0)
  const [scanTrigger, setScanTrigger] = useState(0)

  const { license, isPremium, activate, deactivate } = useLicense()
  const [upgradeOpen, setUpgradeOpen] = useState(false)
  const [licenseOpen, setLicenseOpen] = useState(false)
  const [whatsNewOpen, setWhatsNewOpen] = useState(false)
  const [appVersion, setAppVersion] = useState<string | null>(null)

  // Show What's New once per app version (tracked in localStorage).
  useEffect(() => {
    window.electronAPI.getAppVersion().then((version) => {
      setAppVersion(version)
      const lastSeen = localStorage.getItem('nerion:lastSeenWhatsNewVersion')
      if (firstRun) localStorage.setItem('nerion:lastSeenWhatsNewVersion', version)
      else if (lastSeen !== version) setWhatsNewOpen(true)
    }).catch(() => {})
  }, [])

  // Independent panel states — both can be open simultaneously
  const [infoPanelEntry, setInfoPanelEntry] = useState<DiskEntry | null>(null)
  const [smartCleanOpen, setSmartCleanOpen] = useState(false)
  const [confirmedDeletedPaths, setConfirmedDeletedPaths] = useState<Set<string>>(new Set())
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsRequestedTab, setSettingsRequestedTab] = useState<SettingsTab | null>(null)
  const [updateToast, setUpdateToast] = useState<UpdateToastState | null>(null)

  // Smart Clean session state — reset on every new scan
  const prevScanning = useRef(false)
  const [cacheDays, setCacheDays] = useState(DEFAULT_IDLE_DAYS)
  const [choices, setChoices] = useState<ScanSelection | null>(null)
  const [cleanDraft, setCleanDraft] = useState<CleanDraft | null>(null)

  const [activePanel, setActivePanel] = useState<PanelName>('clean')
  const [inspection, setInspection] = useState<Inspection | null>(null)
  const [review, setReview] = useState<ReviewRequest | null>(null)
  const reviewOpen = !!review
  const panelVisible = infoPanelEntry !== null || smartCleanOpen
  const panelsPaused = options || settingsOpen || reviewOpen || licenseOpen || upgradeOpen || whatsNewOpen || !!contextMenu
  const infoTrigger = useRef<HTMLElement | null>(null)

  const openInfo = useCallback((entry: DiskEntry) => {
    infoTrigger.current = document.activeElement as HTMLElement | null
    setInfoPanelEntry(entry)
    setActivePanel('info')
  }, [])
  const closeInfo = useCallback(() => {
    setInfoPanelEntry(null)
    setActivePanel('clean')
    requestAnimationFrame(() => infoTrigger.current?.focus({ preventScroll: true }))
  }, [])

  const { stack, currentPath, navigate, goTo, resetTo } = useNavigation()

  // Snapshot the selected roots at scan start. Settings edits apply on rescan.
  const configuredRoots = useMemo(
    () => quickScanRoots(quickScanFolders, homeDir, platformInfo?.id ?? 'macos'),
    [quickScanFolders, homeDir, platformInfo],
  )
  const coveredRoots = useMemo(
    () => configuredRoots.filter(r => isSameOrDescendantPath(r.path, selectedPath)).length,
    [configuredRoots, selectedPath],
  )
  const [activeRoots, setActiveRoots] = useState<typeof configuredRoots | null>(null)
  const quickScanPaths = useMemo(() => activeRoots?.map(r => r.path) ?? null, [activeRoots])
  const canRescan = canStartFileScan(initialDataState === 'ready', scanMode, configuredRoots.map(r => r.path))

  const { tree, scanning, scannedCount, estimatedItems, error, issues: scanIssues, summary: scanSummary, suspiciousFindings, removeEntries, cancelScan } = useTreeScanner(
    rootPath,
    scanTrigger,
    quickScanPaths,
    currentPath,
  )

  // The Quick Scan root is a virtual list, often spanning multiple volumes.
  // The overview always describes the scan root, even while browsing a child.
  const rootEntries = useMemo(() => {
    if (!activeRoots) return getTreeEntries(tree, rootPath)
    const removed = [...confirmedDeletedPaths]
    return activeRoots.filter(root => !removed.length || !isCoveredByRemovedPath(root.path, removed)).map(({ name, path }) => {
      const children = getTreeEntries(tree, path)
      return { name, path, sizeKB: children.reduce((sum, e) => sum + e.sizeKB, 0), isDir: true }
    }).sort((a, b) => b.sizeKB - a.sizeKB)
  }, [tree, rootPath, activeRoots, confirmedDeletedPaths])
  const currentEntries = stack.length === 1 ? rootEntries : getTreeEntries(tree, currentPath)

  const protectedOnly = useMemo(() => scanMode === 'deep' &&
    onlyProtectedSkips(rootPath, platform, homeDir, scanSummary, scanIssues),
    [scanMode, rootPath, platform, homeDir, scanSummary, scanIssues])
  const protectionFor = useMemo(() => scanProtection(platform, homeDir, scanIssues, scanSummary?.lockedPaths,
    (scanSummary?.issueCount ?? 0) > scanIssues.length || scanIssues.some(issue => issue.code === 'invalid-event')),
    [platform, homeDir, scanIssues, scanSummary])

  const { allCleanable, downloads, manual, overlapsReview, cautionFor } = useMemo(() => {
    const collector = createCleanupCollector(platformInfo?.id ?? 'macos', homeDir, quickScanPaths, rootPath)
    // Avoid walking a growing tree on every scanner batch. A parent can only be
    // evaluated after the scan has reported all protected descendants.
    if (!scanning) {
      if (tree instanceof ScanTree) tree.collect(collector)
      else for (const [folder, entries] of tree) collector.considerFolder(folder, entries)
    }
    const result = collector.finish()
    const flagged = securityExclusions(scanning ? [] : suspiciousFindings, homeDir, platform)
    // Empty directories have no selectable contents in Smart Clean.
    for (const [path, entry] of result.allCleanable) {
      if (protectionFor(path) || flagged(path) || (entry.isDir && !tree.get(normalizeUiPath(path))?.length)) result.allCleanable.delete(path)
    }
    return {
      ...result,
      downloads: result.downloads.filter(entry => !protectionFor(entry.path)),
      manual: result.manual.filter(({ entry }) => !protectionFor(entry.path) && !flagged(entry.path)),
      overlapsReview: (path: string) => !!protectionFor(path) || flagged(path) || result.overlapsReview(path),
    }
  }, [tree, scanning, quickScanPaths, rootPath, homeDir, platformInfo, protectionFor, platform, suspiciousFindings])

  const projectIndex = useMemo(() => createProjectIndex(tree, homeDir, scanSummary, scanIssues),
    [tree, homeDir, scanSummary, scanIssues])
  const infoScanComplete = useMemo(() => !scanning && !!infoPanelEntry &&
    protectionFor(infoPanelEntry.path)?.kind !== 'partial' && projectIndex.checkedItem(infoPanelEntry),
    [scanning, infoPanelEntry, protectionFor, projectIndex])
  const cacheEntries = useMemo(() => manual.filter(({ entry }) => !confirmedDeletedPaths.has(entry.path)),
    [manual, confirmedDeletedPaths])
  const inspectingCache = !!infoPanelEntry && cacheEntries.some(item => item.entry.path === infoPanelEntry.path)
  const checkingCaches = showCaches && !options && view === 'overview' && !scanning
  // Keep activity checks live for selected app caches even after leaving the breakdown.
  const watchingCaches = smartCleanOpen || inspectingCache || checkingCaches ||
    (!!choices && cacheEntries.some(item => choices.scan.has(item.entry.path)))
  const cacheGroups = useCacheGroups(cacheEntries, projectIndex, homeDir, watchingCaches, cacheRefresh)
  const cacheReviews = useMemo(() => reviewCaches(cacheGroups, cacheDays), [cacheGroups, cacheDays])
  const cacheInfo = inspectingCache ? cacheReviews.flatMap(group => group.items)
    .find(item => item.entry.path === infoPanelEntry?.path) : undefined
  const { systemEntries: standard, devEntries, projectGroups } = useMemo(() => {
    const systemEntries: DiskEntry[] = []
    const devEntries: DiskEntry[] = []
    for (const e of allCleanable.values()) {
      if (confirmedDeletedPaths.has(e.path)) continue
      if (isDevDependency(e)) devEntries.push(e)
      else systemEntries.push(e)
    }
    const projectGroups = devEntries.length
      ? groupDependencies(devEntries, tree, homeDir, scanSummary, scanIssues, projectIndex)
      : []
    return { systemEntries, devEntries, projectGroups }
  }, [allCleanable, tree, homeDir, scanSummary, scanIssues, confirmedDeletedPaths, projectIndex])
  const dependencyDetail = useMemo(() => {
    if (!infoPanelEntry || !isDevDependency(infoPanelEntry)) return undefined
    for (const project of projectGroups) {
      const item = project.items.find(i => i.entry.path === infoPanelEntry.path)
      if (item) return project.name + ' · ' + item.reason
    }
    return undefined
  }, [infoPanelEntry, projectGroups])
  const downloadEntries = useMemo(() => {
    const findings = new Set(suspiciousFindings.map(item => item.path))
    return downloads.filter(entry => !confirmedDeletedPaths.has(entry.path) && !findings.has(entry.path))
  }, [downloads, suspiciousFindings, confirmedDeletedPaths])
  const { temporary, systemEntries } = useMemo(() => standardCleanup(standard, platform, homeDir,
    scanSummary, projectIndex.isPartial, suspiciousFindings), [standard, platform, homeDir, scanSummary, projectIndex, suspiciousFindings])

  // The map has its own file selection. All cleanup views share a single set
  // of paths for this scan, including choices made while both panels are open.
  const defaults = useMemo(() => initialSelection(systemEntries, showDevDeps && isPremium && projectGroups.length
    ? reviewProjects(projectGroups, DEFAULT_IDLE_DAYS) : [], homeDir, platform),
    [systemEntries, showDevDeps, isPremium, projectGroups, homeDir, platform])
  const selection = choices ?? defaults
  const onSelection = useCallback<ChangeSelection>(update => setChoices(previous =>
    changeSelection(previous ?? defaults, update)), [defaults])
  useEffect(() => {
    if (!watchingCaches) return
    // A pending recheck temporarily hides a choice. Only drop it once blocked.
    const blocked = cacheGroups.flatMap(g => g.items.filter(i => i.blocked && !i.checking).map(i => i.entry.path))
    if (!blocked.length) return
    setChoices(previous => {
      if (!previous || !blocked.some(path => previous.scan.has(path))) return previous
      return changeSelection(previous, paths => {
        const next = new Set(paths)
        for (const path of blocked) next.delete(path)
        return next
      })
    })
  }, [watchingCaches, cacheGroups])
  const needChildren = smartCleanOpen || !!choices
  const systemChildEntries = useMemo(() => needChildren
    ? standardChildren(systemEntries, tree, allCleanable, confirmedDeletedPaths, overlapsReview, homeDir, platform) : [],
    [needChildren, systemEntries, tree, allCleanable, confirmedDeletedPaths, overlapsReview, homeDir, platform])
  const children = useMemo(() => cacheChildren(systemChildEntries), [systemChildEntries])
  const coverage = useMemo(() => {
    if (platform !== 'macos' || scanning || confirmedDeletedPaths.size) return null
    return cacheCoverage({ home: homeDir, tree, summary: scanSummary, quick: temporary,
      groups: cacheReviews, isPartial: projectIndex.isPartial, cautionFor, findings: suspiciousFindings, protectionFor })
  }, [platform, scanning, confirmedDeletedPaths, temporary, homeDir, tree, scanSummary,
    cacheReviews, projectIndex, cautionFor, suspiciousFindings, protectionFor])
  const cacheChoices = useMemo(() => coverage && cacheSelection(coverage, selection.scan, children),
    [coverage, selection, children])
  const quickReview = useMemo(() => cacheChoices?.request ?? temporaryReview(
    temporary.filter(e => selection.scan.has(e.path)), platform === 'windows'), [cacheChoices, temporary, selection, platform])

  function switchView(next: ResultsView) {
    setShowCaches(false)
    setView(next)
  }

  // Never advertise installed dependencies as automatically recoverable space.
  useEffect(() => {
    if (prevScanning.current && !scanning && rootPath && scanSummary?.complete && !scanSummary.cancelled) {
      const foundKB = systemEntries.reduce((total, item) => total + item.sizeKB, 0)
      window.electronAPI.notifyManualScanDone(foundKB)
    }
    prevScanning.current = scanning
  }, [rootPath, scanSummary, scanning, systemEntries])

  // ── Scan ──────────────────────────────────────────────────────────────────

  function handleScan(mode: ScanMode, path = mode === 'quick' ? QUICK_SCAN_PATH : selectedPath) {
    if (scanning || !path || !canStartFileScan(initialDataState === 'ready', mode, configuredRoots.map(r => r.path))) return
    if (firstRun) onDismiss()
    setScanMode(mode)
    setOptions(false)
    switchView(mode === 'quick' ? 'overview' : 'map')
    resetTo(path)
    setActiveRoots(mode === 'quick' ? configuredRoots : null)
    setRootPath(path)
    setScanTrigger(t => t + 1)
    window.electronAPI.updateLastScanPath(path)
    setSelectedPaths(new Map())
    setConfirmedDeletedPaths(new Set())
    setContextMenu(null)
    setInfoPanelEntry(null)
    setInspection(null)
    setSmartCleanOpen(false)
    setCleanDraft(null)
    setChoices(null)
    setCacheDays(DEFAULT_IDLE_DAYS)
  }

  const rescan = () => {
    if (canRescan) handleScan(scanMode, rootPath)
    else setOptions(true)
  }

  async function handleChooseFolder() {
    const picked = await window.electronAPI.openDirectory()
    if (picked) setChosenPath(picked)
  }

  useEffect(() => {
    if (panelsPaused) return
    const viewShortcut = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey ||
          (event.key !== '1' && event.key !== '2') || event.defaultPrevented ||
          (event.target instanceof Element && event.target.closest('input,textarea,[contenteditable=true]'))) return
      event.preventDefault()
      switchView(event.key === '1' ? 'overview' : 'map')
    }
    window.addEventListener('keydown', viewShortcut)
    return () => window.removeEventListener('keydown', viewShortcut)
  }, [panelsPaused])

  // ── Navigation ────────────────────────────────────────────────────────────

  const handleNavigate = useCallback(
    (entry: DiskEntry) => {
      if (entry.isDir) navigate(entry.path)
      else openInfo(entry)
    },
    [navigate, openInfo]
  )

  // ── Context menu ──────────────────────────────────────────────────────────

  const handleContextMenu = useCallback((entry: DiskEntry, x: number, y: number) => {
    setContextMenu({ entry, x, y })
  }, [])

  const handleRevealInFinder = useCallback(() => {
    if (!contextMenu) return
    window.electronAPI.revealInFileManager(contextMenu.entry.path)
  }, [contextMenu])

  const handleToggleSelect = useCallback(() => {
    if (!contextMenu) return
    const { entry } = contextMenu
    setSelectedPaths((prev) => {
      const next = new Map(prev)
      if (next.has(entry.path)) next.delete(entry.path)
      else if (!protectionFor(entry.path)) next.set(entry.path, entry)
      return next
    })
  }, [contextMenu, protectionFor])

  const handleSelectEntry = useCallback((entry: DiskEntry) => {
    setSelectedPaths((prev) => {
      const next = new Map(prev)
      if (next.has(entry.path)) next.delete(entry.path)
      else if (!protectionFor(entry.path)) next.set(entry.path, entry)
      return next
    })
  }, [protectionFor])

  const handleInfo = useCallback(() => {
    if (!contextMenu) return
    openInfo(contextMenu.entry)
  }, [contextMenu, openInfo])

  // ── Smart clean ───────────────────────────────────────────────────────────

  const handleSmartClean = useCallback(() => {
    setActivePanel('clean')
    setSmartCleanOpen(true)
  }, [])

  // Keep the draft, inspection and scroll positions when the review is cancelled.
  const handleSmartCleanReview = useCallback((request: ReviewRequest) => {
    const entries = request.entries.filter(entry => !protectionFor(entry.path))
    if (entries.length && isPremium) setReview({ ...request, entries })
  }, [isPremium, protectionFor])

  /** Select or deselect a batch of entries from the list panel. */
  const handleBatchToggle = useCallback((entries: DiskEntry[], select: boolean) => {
    setSelectedPaths((prev) => {
      const next = new Map(prev)
      for (const entry of entries) {
        if (select && !protectionFor(entry.path)) next.set(entry.path, entry)
        else next.delete(entry.path)
      }
      return next
    })
  }, [protectionFor])

  const handleOpenDeleteReview = useCallback(() => {
    setReview({ entries: [...selectedPaths.values()], source: 'files' })
  }, [selectedPaths])

  // ── Trash ─────────────────────────────────────────────────────────────────

  /** Called by ReviewPanel after the user confirms. Trashes only the paths they kept selected. */
  const handleConfirmTrash = useCallback(async (paths: string[], reviewedMode: boolean, checks: DownloadFinding[]): Promise<DeleteBatchResult> => {
    if (paths.length === 0) {
      return { items: [], requestedCount: 0, successfulCount: 0, failedCount: 0, quotaUsed: 0, reclaimedBytes: 0, movedToTrashBytes: 0, error: null }
    }

    const result = await window.electronAPI.trashEntries(paths, reviewedMode, checks)
    const removedPaths = [...new Set(result.items.flatMap((item) =>
      item.operations
        .filter((operation) => ['moved-to-trash', 'permanently-removed', 'already-missing'].includes(operation.status))
        .map((operation) => operation.path)
    ))]

    if (removedPaths.length > 0) {
      removeEntries(removedPaths)
      setInfoPanelEntry(previous => previous && isCoveredByRemovedPath(previous.path, removedPaths) ? null : previous)
      setSelectedPaths((previous) => {
        const next = new Map(previous)
        for (const itemPath of next.keys()) {
          if (isCoveredByRemovedPath(itemPath, removedPaths)) {
            next.delete(itemPath)
          }
        }
        return next
      })
      setConfirmedDeletedPaths((previous) => new Set([...previous, ...removedPaths]))
      setCleanDraft(null)
      setChoices(null)
    }
    if (result.quotaUsed > 0) setDeleteQuotaUsed((used) => used + result.quotaUsed)
    if (result.reclaimedBytes > 0) window.electronAPI.notifyCleaned(Math.ceil(result.reclaimedBytes / 1024))

    return result
  }, [removeEntries])

  // Cmd+, opens settings
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.metaKey && e.key === ',') {
        e.preventDefault()
        setSettingsRequestedTab('general')
        setSettingsOpen(true)
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  useEffect(() => {
    const unsubscribe = window.electronAPI.onOpenSettingsTab((tab) => {
      setSettingsRequestedTab(tab)
      setSettingsOpen(true)
    })
    return () => unsubscribe()
  }, [])

  useEffect(() => {
    const unsubscribe = window.electronAPI.onUpdaterStatus((event) => {
      if (event.type === 'update-available') {
        setUpdateToast({ version: event.version, downloaded: false })
        return
      }
      if (event.type === 'update-downloaded') {
        setUpdateToast({ version: event.version, downloaded: true })
        return
      }
      if (event.type === 'update-not-available' || event.type === 'error') {
        setUpdateToast((current) => (current?.downloaded ? current : null))
      }
    })
    return () => unsubscribe()
  }, [])

  const handleOpenUpdateSettings = useCallback(() => {
    setUpdateToast(null)
    setSettingsRequestedTab('general')
    setSettingsOpen(true)
  }, [])

  // Handle "Clean X GB" clicked from tray menu or notification
  useEffect(() => {
    window.electronAPI.onBgCleanRequested((entries) => {
      const preselected = entries.filter(e => homeDir && !inDownloads(e.path, homeDir, platformInfo?.id ?? 'macos') &&
        !isDevDependency(e) &&
        !requiresStorageReview(e.path, e.isDir, homeDir, platformInfo?.id ?? 'macos'))
      if (!preselected.length) return
      setReview({ entries: preselected, source: 'background' })
    })
    return () => window.electronAPI.removeBgCleanListeners()
  }, [homeDir, platformInfo])

  // ── Derived ───────────────────────────────────────────────────────────────

  const selectedEntries = [...selectedPaths.values()]
  const selectedPathsSet = useMemo(() => new Set(selectedPaths.keys()), [selectedPaths])
  const scanName = scanMode === 'quick' ? 'Quick Scan' : 'Deep Scan'
  const scope = activeRoots
    ? activeRoots.length + (activeRoots.length === 1 ? ' folder' : ' folders')
    : scanLocation(rootPath ?? selectedPath)

  // In quick scan, cleanable entries can span multiple roots (~/Library, ~/Downloads,
  // custom absolute paths). Use homeDir as the common ancestor so buildCleanableTree
  // can build correct relative paths for all of them. Fall back to rootPath in deep scan.
  const smartCleanRootPath = scanMode === 'quick' && homeDir ? homeDir : (rootPath ?? '/')

  return (
    <div className="app-shell flex flex-col h-screen text-zinc-100 select-none overflow-hidden">
      <Toolbar onSettingsOpen={() => {
        setSettingsRequestedTab(null)
        setSettingsOpen(true)
      }} />

      {platform === 'macos' && !scanning && scanSummary && !scanSummary.cancelled && !protectedOnly && scanIssues.length > 0 &&
        <div hidden={options}><ScanAccessPrompt key={scanSummary.scanId} issues={scanIssues} homeDir={homeDir} /></div>}

      {!options && view === 'map' && stack.length > 0 && (
        <div className="border-b border-white/5">
          <Breadcrumb stack={stack} quick={!!activeRoots} onNavigate={goTo} />
        </div>
      )}

      {/* Main content row */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        <div className="storage-browser flex-1 min-w-0">
          {options ? (
            <ScanStart windows={platform === 'windows'} firstRun={firstRun} setup={onSetup} dismiss={onDismiss}
              status={initialDataState} folders={configuredRoots.map(r => r.name)} covered={coveredRoots}
              path={selectedPath} customPath={!!chosenPath} choose={handleChooseFolder} reset={() => setChosenPath(null)}
              edit={() => { setSettingsRequestedTab('scanning'); setSettingsOpen(true) }}
              retry={loadInitialData} scan={handleScan} resume={rootPath ? () => setOptions(false) : undefined} />
          ) : checkingCaches && coverage && cacheChoices ? (
            <CacheBreakdown coverage={coverage} premium={isPremium} onBack={() => setShowCaches(false)}
              onRefresh={() => setCacheRefresh(n => n + 1)}
              selected={selection.scan} choices={cacheChoices}
              onChoose={(items, include) => onSelection(prev => chooseCaches(prev, items, include, children))}
              onReview={() => handleSmartCleanReview(cacheChoices.request)} onUpgrade={() => setUpgradeOpen(true)} />
          ) : view === 'overview' ? (
            <ScanOverview homeDir={homeDir} scanName={scanName} scope={scope} scanning={scanning} scannedCount={scannedCount}
              summary={scanSummary} issues={scanIssues} protectedOnly={protectedOnly} entries={rootEntries} temporary={quickReview.entries}
              coverage={coverage} onBreakdown={() => setShowCaches(true)}
              premium={isPremium} windows={platform === 'windows'} permanent={deleteImmediately}
              changed={confirmedDeletedPaths.size > 0} cleaning={smartCleanOpen} draft={!!cleanDraft || !!choices}
              onRetry={rescan} onMap={() => { if (!scanning) goTo(0); setView('map') }}
              onReview={() => handleSmartCleanReview(quickReview)}
              onExplore={entry => {
                goTo(0)
                setView('map')
                handleNavigate(entry)
              }} />
          ) : null}
          {!options && (view === 'map' || scanning) && (
            <div className={view === 'map' ? 'contents' : 'hidden'}>
              <ScanMap key={scanTrigger}>
                {view === 'map' ? (
                  <TreemapView
                    protectionFor={protectionFor} issues={scanIssues} protectedOnly={protectedOnly} summary={scanSummary} windows={platform === 'windows'}
                    entries={currentEntries}
                    homeDir={homeDir}
                    virtualRoot={!!activeRoots && stack.length === 1}
                    scanning={scanning}
                    scanningPath={activeRoots && stack.length === 1 ? scope : currentPath ?? undefined}
                    error={error}
                    selectedPaths={selectedPathsSet}
                    onNavigate={handleNavigate}
                    onInfo={openInfo}
                    onContextMenu={handleContextMenu}
                    onToggleSelect={handleSelectEntry}
                    onBatchToggle={handleBatchToggle}
                    selectedEntries={selectedEntries}
                    onDeselect={() => setSelectedPaths(new Map())}
                    onContinue={handleOpenDeleteReview}
                  />
                ) : null}
              </ScanMap>
            </div>
          )}
        </div>

        {panelVisible && <div className={options ? 'hidden' : 'contents'}><InspectorDock active={activePanel} onActivate={setActivePanel}
          clean={smartCleanOpen && (
            <SmartCleanPanel
              systemChildEntries={systemChildEntries}
              selection={selection} onSelection={onSelection}
              cacheGroups={cacheReviews}
              cacheDays={cacheDays}
              setCacheDays={setCacheDays}
              overlapsReview={overlapsReview}
              protectionFor={protectionFor}
              systemEntries={systemEntries}
              downloadEntries={downloadEntries}
              downloadsPartial={!homeDir || projectIndex.isPartial(normalizeUiPath(homeDir + '/Downloads'))}
              devEntries={devEntries}
              projectGroups={projectGroups}
              suspiciousFindings={suspiciousFindings}
              securityAnalysis={scanSummary?.securityAnalysis ?? null}
              rootPath={smartCleanRootPath}
              homeDir={homeDir}
              onInfo={openInfo}
              inspectedPath={infoPanelEntry?.path}
              onInspection={setInspection}
              escapeEnabled={!panelsPaused && (!infoPanelEntry || activePanel === 'clean')}
              onRevealInFinder={window.electronAPI.revealInFileManager}
              onReview={handleSmartCleanReview}
              initialDraft={cleanDraft}
              isPremium={isPremium}
              onUpgrade={() => setUpgradeOpen(true)}
              confirmedDeletedPaths={confirmedDeletedPaths}
              onClose={draft => {
                setCleanDraft(draft)
                setInspection(null)
                setSmartCleanOpen(false)
                setActivePanel('info')
              }}
            />
          )}
          info={infoPanelEntry && (
            <InfoPanel
              protection={protectionFor(infoPanelEntry.path)}
              key={infoPanelEntry.path}
              caution={cautionFor(infoPanelEntry.path)}
              settingsOpen={settingsOpen}
              homeDir={homeDir}
              scanComplete={infoScanComplete}
              entry={infoPanelEntry}
              isSelected={selectedPaths.has(infoPanelEntry.path)}
              cache={cacheInfo}
              dependencyDetail={dependencyDetail}
              paired={smartCleanOpen}
              inspection={smartCleanOpen && inspection?.path === infoPanelEntry.path ? inspection : undefined}
              escapeEnabled={!panelsPaused && (!smartCleanOpen || activePanel === 'info')}
              isPremium={isPremium}
              onClose={closeInfo}
              onUpgrade={() => setUpgradeOpen(true)}
              onToggleSelect={handleSelectEntry}
            />
          )}
        /></div>}
      </div>

      {review && (
        <ReviewPanel
          request={review}
          homeDir={homeDir}
          tree={tree}
          partial={review.source !== 'background' && scanSummary?.complete !== true}
          isPremium={isPremium}
          remainingQuota={FREE_DELETE_LIMIT_PER_MONTH - deleteQuotaUsed}
          onConfirm={handleConfirmTrash}
          deleteImmediately={deleteImmediately}
          onCancel={() => { setReview(null) }}
          onDone={() => {
            setReview(null)
            setSmartCleanOpen(false)
            setInspection(null)
            setCleanDraft(null)
            setChoices(null)
            if (review.source === 'files') setSelectedPaths(new Map())
          }}
          onUpgradeClick={() => {
            setReview(null)
            setUpgradeOpen(true)
          }}
        />
      )}

      {!options && (
        <BottomBar view={view} onView={switchView} scanning={scanning} scanName={scanName}
          scannedCount={scannedCount} estimatedItems={estimatedItems}
          premium={isPremium} cleaning={smartCleanOpen} draft={!!cleanDraft || !!choices} canRescan={canRescan}
          onScan={rescan} onCancelScan={cancelScan} onOptions={() => setOptions(true)}
          onSmartClean={handleSmartClean} />
      )}

      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          isDir={contextMenu.entry.isDir}
          isSelected={selectedPaths.has(contextMenu.entry.path)}
          isCritical={!!protectionFor(contextMenu.entry.path)}
          canSelect={!protectionFor(contextMenu.entry.path)}
          onRevealInFinder={handleRevealInFinder}
          onToggleSelect={handleToggleSelect}
          onInfo={handleInfo}
          onClose={() => setContextMenu(null)}
        />
      )}

      {updateToast && (
        <div className="fixed top-4 right-4 z-[100] max-w-sm">
          <button
            onClick={handleOpenUpdateSettings}
            className="glass-popover w-full rounded-xl border border-blue-500/30 px-4 py-3 text-left transition-colors hover:border-blue-400/50"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-sm font-medium text-zinc-100">
                  {updateToast.downloaded ? 'Update ready to install' : 'Update available'}
                </p>
                <p className="mt-1 text-xs leading-relaxed text-zinc-400">
                  {updateToast.downloaded
                    ? `Nerion ${updateToast.version} has been downloaded. Open Settings to restart and install it.`
                    : `Nerion ${updateToast.version} is downloading now. Open Settings to view the update progress.`}
                </p>
              </div>
              <div className="flex items-start gap-3 shrink-0">
                <span className="text-[11px] text-blue-400">
                  Open
                </span>
                <span
                  role="button"
                  tabIndex={0}
                  aria-label="Dismiss update toast"
                  onClick={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    setUpdateToast(null)
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter' && event.key !== ' ') return
                    event.preventDefault()
                    event.stopPropagation()
                    setUpdateToast(null)
                  }}
                  className="text-zinc-500 transition-colors hover:text-zinc-300"
                >
                  ×
                </span>
              </div>
            </div>
          </button>
        </div>
      )}

      {settingsOpen && (
        <SettingsPanel
          onClose={() => {
            setSettingsOpen(false)
            setSettingsRequestedTab(null)
          }}
          onDevDepsChange={setShowDevDeps}
          onDeleteModeChange={setDeleteImmediately}
          quickScanFolders={quickScanFolders}
          platformInfo={platformInfo}
          onQuickScanFoldersChange={setQuickScanFolders}
          isPremium={isPremium}
          license={license}
          onUpgrade={() => setUpgradeOpen(true)}
          onLicense={() => setLicenseOpen(true)}
          onWhatsNew={() => setWhatsNewOpen(true)}
          activeTabOverride={settingsRequestedTab}
        />
      )}

      {upgradeOpen && (
        <UpgradeModal
          onClose={() => setUpgradeOpen(false)}
          onActivate={() => {
            setUpgradeOpen(false)
            setTimeout(() => setLicenseOpen(true), MODAL_SWITCH_DELAY_MS)
          }}
        />
      )}
      {licenseOpen && (
        <LicenseModal
          license={license}
          onClose={() => setLicenseOpen(false)}
          onUpgrade={() => {
            setLicenseOpen(false)
            setTimeout(() => setUpgradeOpen(true), MODAL_SWITCH_DELAY_MS)
          }}
          onActivate={activate}
          onDeactivate={deactivate}
        />
      )}
      {whatsNewOpen && (
        <WhatsNewModal
          version={appVersion ?? undefined}
          onClose={() => {
            setWhatsNewOpen(false)
            // Mark this version as seen so auto-show doesn't trigger again until next update
            if (appVersion) localStorage.setItem('nerion:lastSeenWhatsNewVersion', appVersion)
          }}
        />
      )}
    </div>
  )
}
