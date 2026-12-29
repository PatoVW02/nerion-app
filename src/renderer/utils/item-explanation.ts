import { inDownloads } from '../../shared/downloads'
import { detectRuntimePlatform, type AppPlatform } from '../../shared/platform'
import { resolveQuickFolderPath } from '../../shared/policy'
import type { StorageGuide } from '../../shared/storage-guide'
import type { DiskEntry } from '../types'
import { isSameOrDescendantPath } from './path'

// Display-only fallback for Info. Never changes eligibility or the selection.
export function itemExplanation(item: DiskEntry, home: string | null,
  platform: AppPlatform = detectRuntimePlatform()): StorageGuide | null {
  if (!home) return null
  const inLocation = (name: string) => {
    const root = resolveQuickFolderPath(name, home, platform)
    return root && isSameOrDescendantPath(item.path, root)
  }
  if (inLocation(platform === 'macos' ? 'Trash' : 'Recycle Bin')) {
    return { kind: 'review', title: 'Already in Trash',
      impact: 'Removal is permanent. Restore this item if you need it.' }
  }
  if (inDownloads(item.path, home, platform)) {
    return { kind: 'review', title: 'Saved in Downloads',
      impact: 'This may be your only copy. Check for duplicates in Smart Clean.' }
  }
  if (inLocation('Desktop') || ['Documents', 'Pictures', 'Movies', 'Videos', 'Music'].some(folder =>
    isSameOrDescendantPath(item.path, home + '/' + folder))) {
    return { kind: 'review', title: 'Personal files',
      impact: 'If this folder syncs, removing a file may also remove it on other devices.' }
  }
  if (inLocation('Logs')) return { kind: 'review', title: 'App logs',
    impact: 'Keep these logs if you’re fixing a problem.' }
  if (platform === 'macos' && inLocation('Caches')) return { kind: 'review', title: 'App cache',
    impact: 'Quit the app first. Keep files you need offline.' }
  if (platform === 'windows' && inLocation('Temp')) return { kind: 'review', title: 'Temporary files',
    impact: 'Save your work and close any apps using these files.' }
  return null
}
