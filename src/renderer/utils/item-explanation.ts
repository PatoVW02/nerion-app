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
      impact: 'Removing this item is permanent. Restore it first if you still need it.' }
  }
  if (inDownloads(item.path, home, platform)) {
    return { kind: 'review', title: 'Saved in Downloads',
      impact: 'This may be your only copy. Check the contents or look for a matching copy in Smart Clean before removing it.' }
  }
  if (inLocation('Desktop') || ['Documents', 'Pictures', 'Movies', 'Videos', 'Music'].some(folder =>
    isSameOrDescendantPath(item.path, home + '/' + folder))) {
    return { kind: 'review', title: 'Personal files',
      impact: 'Keep anything you still use. If this folder syncs with other devices, removing a file can remove it there too.' }
  }
  if (inLocation('Logs')) return { kind: 'review', title: 'App logs',
    impact: 'Apps record activity and errors here. Keep these files if you’re fixing a problem.' }
  if (platform === 'macos' && inLocation('Caches')) return { kind: 'review', title: 'App cache',
    impact: 'Apps store files here to load faster. Quit the app first and keep anything you need offline.' }
  if (platform === 'windows' && inLocation('Temp')) return { kind: 'review', title: 'Temporary files',
    impact: 'Apps may still be using these files. Save your work and close the app before deciding.' }
  return null
}
