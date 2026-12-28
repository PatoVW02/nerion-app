import { resolveQuickFolderPath } from '../../shared/policy'
import type { AppPlatform } from '../../shared/platform'
import { isAbsoluteUiPath, isSameOrDescendantPath, normalizeUiPath, pathBasename } from './path'
import type { ScanSummaryV1 } from '../types'

export function quickScanRoots(folders: string[], home: string | null, platform: AppPlatform) {
  const roots = new Map<string, { path: string; name: string }>()
  for (const folder of folders) {
    const path = resolveQuickFolderPath(folder, home, platform)
    if (!path) continue
    const key = normalizeUiPath(path)
    if (!roots.has(key)) roots.set(key, { path, name: isAbsoluteUiPath(folder) ? pathBasename(folder) : folder })
  }
  const unique = [...roots.values()]
  return unique.filter(r => !unique.some(other => r !== other && isSameOrDescendantPath(r.path, other.path)))
}

export type FileScanMode = 'quick' | 'deep'

export const CANCELLED_SCAN_WARNING = 'Scan cancelled. The results shown are partial.'

/**
 * Quick Scan must never fall back to a broad root while its configured targets
 * are still loading or when the user has selected no folders.
 */
export function canStartFileScan(
  hydrated: boolean,
  mode: FileScanMode,
  quickScanPaths: string[] | null,
): boolean {
  if (!hydrated) return false
  return mode === 'deep' || (quickScanPaths !== null && quickScanPaths.length > 0)
}

/** Preserve an explicit empty multi-root request instead of replacing it with rootPath. */
export function resolveScanTargets(rootPath: string, scanPaths: string[] | null | undefined): string | string[] {
  return scanPaths === null || scanPaths === undefined ? rootPath : scanPaths
}

export function scanCompletionWarning(summary: ScanSummaryV1): string | null {
  if (summary.fatalError) return summary.fatalError
  if (summary.cancelled) return CANCELLED_SCAN_WARNING
  if (summary.complete) return null

  if (summary.rootsCompleted < summary.rootsRequested)
    return `Checked ${summary.rootsCompleted} of ${summary.rootsRequested} locations. Open the scan report for details.`
  return 'Some items couldn’t be checked. Open the scan report for details.'
}
