import { useState, useEffect, useLayoutEffect, useRef, useCallback } from 'react'
import { DiskEntry, type ScanIssue, type ScanSummaryV1, type SuspiciousFinding } from '../types'
import type { ScanBatch } from '../../shared/contracts'
import { ScanTotals } from '../utils/scan-progress'
import { ScanTree } from '../utils/scan-tree'
import { isSameOrDescendantPath, normalizeUiPath } from '../utils/path'
import { CANCELLED_SCAN_WARNING, resolveScanTargets, scanCompletionWarning } from '../utils/scan-state'

export type TreeMap = ReadonlyMap<string, DiskEntry[]>

export interface TreeScanState {
  tree: TreeMap
  scanning: boolean
  scannedCount: number
  estimatedItems: number | null
  error: string | null
  issues: ScanIssue[]
  summary: ScanSummaryV1 | null
  suspiciousFindings: SuspiciousFinding[]
  removeEntries: (paths: string[]) => void
  cancelScan: () => void
}

export function useTreeScanner(
  rootPath: string | null,
  scanTrigger: number,
  scanPaths: string[] | null,
  currentPath: string | null,
): TreeScanState {
  const internalTree = useRef(new ScanTree())
  const pendingCount = useRef(0)
  const visiblePaths = useRef<string[]>([])
  visiblePaths.current = currentPath && currentPath !== rootPath
    ? [currentPath]
    : scanPaths ?? (rootPath ? [rootPath] : [])
  const batchTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const activeScanId = useRef<string | null>(null)
  const scanIssues = useRef<ScanIssue[]>([])
  const suspiciousFindings = useRef(new Map<string, SuspiciousFinding>())

  const [state, setState] = useState<Omit<TreeScanState, 'removeEntries' | 'cancelScan'>>({
    tree: new Map(),
    scanning: false,
    scannedCount: 0, estimatedItems: null,
    error: null,
    issues: [],
    summary: null,
    suspiciousFindings: [],
  })

  const removeEntries = useCallback((paths: string[]) => {
    const pathSet = new Set(paths.map(normalizeUiPath))
    if (!pathSet.size) return
    const updated = internalTree.current.without(pathSet)
    for (const [id, finding] of suspiciousFindings.current) {
      if ([...pathSet].some((deletedPath) => isSameOrDescendantPath(normalizeUiPath(finding.path), deletedPath))) {
        suspiciousFindings.current.delete(id)
      }
    }

    internalTree.current = updated
    setState(prev => ({
      ...prev,
      tree: updated,
      suspiciousFindings: [...suspiciousFindings.current.values()],
    }))
  }, [])

  const cancelScan = useCallback(() => {
    // Stop the batch timer
    if (batchTimer.current) {
      clearTimeout(batchTimer.current)
      batchTimer.current = null
    }
    // Kill the scanner process in the main process
    window.electronAPI.cancelScan()
    window.electronAPI.removeScanListeners()
    activeScanId.current = null
    // Flush whatever partial results exist and mark scanning as done
    const tree = internalTree.current.finish()
    const scannedCount = pendingCount.current
    setState(prev => ({
      ...prev,
      tree,
      scannedCount,
      scanning: false,
      error: CANCELLED_SCAN_WARNING,
      suspiciousFindings: [...suspiciousFindings.current.values()],
    }))
  }, [])

  // Changing folders during a scan should also work between progress ticks.
  useEffect(() => {
    if (!activeScanId.current) return
    const tree = internalTree.current.snapshot(visiblePaths.current)
    setState(prev => prev.scanning ? { ...prev, tree } : prev)
  }, [currentPath])

  // Never paint the previous scan’s review actions for the new location.
  useLayoutEffect(() => {
    internalTree.current = new ScanTree()
    scanIssues.current = []
    suspiciousFindings.current = new Map()
    if (!rootPath) {
      setState({ tree: new Map(), scanning: false, scannedCount: 0, estimatedItems: null, error: null, issues: [], summary: null, suspiciousFindings: [] })
      return
    }

    pendingCount.current = 0
    if (batchTimer.current) clearTimeout(batchTimer.current)
    batchTimer.current = null

    setState({ tree: new Map(), scanning: true, scannedCount: 0, estimatedItems: null, error: null, issues: [], summary: null, suspiciousFindings: [] })
    window.electronAPI.removeScanListeners()

    let totals: ScanTotals | undefined
    function flushBatch(finalScan: boolean, finalError: string | null = null, summary: ScanSummaryV1 | null = null) {
      batchTimer.current = null
      const tree = finalScan ? internalTree.current.finish() : internalTree.current.snapshot(visiblePaths.current)
      setState({
        tree,
        scanning: !finalScan,
        scannedCount: pendingCount.current,
        estimatedItems: totals?.expected ?? null,
        error: finalError,
        issues: [...scanIssues.current],
        summary,
        suspiciousFindings: [...suspiciousFindings.current.values()],
      })
    }

    function scheduleBatch() {
      if (batchTimer.current) return
      batchTimer.current = setTimeout(() => flushBatch(false), 250)
    }

    const unsubscribe = window.electronAPI.onScanBatch(payload => {
      const { scanId, events, work } = JSON.parse(payload) as ScanBatch
      if (scanId !== activeScanId.current) return
      if (work) (totals ??= new ScanTotals()).update(work)
      for (const event of events) {
        if (Array.isArray(event)) {
          internalTree.current.add(event)
          pendingCount.current++
        } else if (event.event === 'issue') {
          scanIssues.current.push(event.issue)
        } else if (event.event === 'suspicious') {
          suspiciousFindings.current.set(event.finding.id, event.finding)
        } else {
          activeScanId.current = null
          if (batchTimer.current) clearTimeout(batchTimer.current)
          flushBatch(true, scanCompletionWarning(event), event)
          totals?.remember(event)
          return
        }
      }
      scheduleBatch()
    })

    activeScanId.current = window.electronAPI.startScan(resolveScanTargets(rootPath, scanPaths))

    return () => {
      if (batchTimer.current) clearTimeout(batchTimer.current)
      activeScanId.current = null
      window.electronAPI.cancelScan()
      unsubscribe()
    }
  }, [rootPath, scanTrigger, scanPaths])

  return { ...state, removeEntries, cancelScan }
}
