import { lstat, readdir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { matchesPrebuilt, prebuiltPod, verifiedWebLayout, webCacheOwner } from '../shared/cache-rules'
import type { CacheApp } from '../shared/cache-activity'
import { potentialStorageFile, storageGuide } from '../shared/storage-guide'
import { appRunning } from './cache-activity'

// Recheck at preview and at removal. The renderer may still be showing an
// earlier snapshot when someone restarts an app or rebuilds a package.
export function cacheGuard(home = homedir(), running = appRunning, preview = false) {
  const root = home + '/Library/Caches/'
  const checked = new Map<CacheApp, Promise<boolean | null>>()
  return async (path: string) => {
    if (!path.startsWith(root)) return
    const relative = path.slice(root.length)
    const app = webCacheOwner(relative)
    if (app) {
      const check = checked.get(app) ?? running(app)
      if (preview) checked.set(app, check)
      const active = await check
      if (active !== false) throw Error(active ? 'Quit ' + app + ' first.' : 'Could not verify that ' + app + ' is closed.')
      try {
        const contents = await readdir(path, { withFileTypes: true })
        if (await realpath(path) !== path || contents.some(e => !e.isDirectory() && !e.isFile()) ||
            !verifiedWebLayout(relative.split('/').pop()!, contents.map(e => ({ name: e.name, isDir: e.isDirectory() })))) {
          throw Error()
        }
      } catch {
        throw Error('Could not verify the web cache. Scan again.')
      }
    }
    const pod = prebuiltPod(relative)
    if (!pod) return
    const changed = 'CocoaPods files changed or could not be checked. Scan again.'
    try {
      const spec = root + pod.spec
      const stats = await lstat(spec)
      if (await realpath(path) !== path || await realpath(spec) !== spec ||
          !stats.isFile() || stats.size < 1 || stats.nlink !== 1) throw Error(changed)
      const contents = await readdir(path, { withFileTypes: true })
      if (!matchesPrebuilt(pod, contents.map(e => ({ name: e.name, isDir: e.isDirectory() }))) ||
          contents.some(e => !e.isDirectory() && !e.isFile())) throw Error(changed)
      if (preview) return
      // Only walk the exact package requested. Never follow a link or read
      // file contents. A new release, project or database cancels removal.
      const dirs = [path]
      let budget = 60000
      while (dirs.length) {
        const folder = dirs.pop()!
        for (const child of await readdir(folder, { withFileTypes: true })) {
          if (--budget < 0) throw Error(changed)
          const file = join(folder, child.name)
          // macOS frameworks use version links. Accept only the standard
          // Hermes links resolving inside this specific package, never walk them.
          if (child.isSymbolicLink() && pod.name === 'hermes-engine' &&
              /\/hermesvm\.framework\/(Resources|hermesvm|Versions\/Current)$/.test(file) &&
              (await realpath(file)).startsWith(path + '/')) continue
          if (!child.isDirectory() && !child.isFile()) throw Error(changed)
          if (child.isDirectory()) dirs.push(file)
          if (child.isDirectory() ? /^(\.git|\.ssh|\.aws|\.env|\.secrets|\.gnupg)$|\.(app|xcarchive|dsym|avd|xcodeproj|xcworkspace)$/i.test(child.name)
            : potentialStorageFile(child.name) && storageGuide(file, false, home, 'macos')?.kind === 'keep') throw Error(changed)
        }
      }
    } catch {
      throw Error(changed)
    }
  }
}
