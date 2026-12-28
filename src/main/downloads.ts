import { constants, type BigIntStats } from 'node:fs'
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, normalize } from 'node:path'
import { DOWNLOAD_AGE_DAYS, type DownloadFinding, type DownloadReport } from '../shared/downloads'
import { isSameOrDescendantPath, pathComparisonKey } from '../shared/path-utils'
import { storageGuide } from '../shared/storage-guide'
import { isValidIpcPath } from './runtime-policy'

const platform = process.platform === 'win32' ? 'windows' : 'macos'
const DAY = 86_400_000
const MAX_FILES = 4096
const PARTIAL = /\.(?:crdownload|opdownload|part|download)$/i
const COPY = /(?:\s*\(\d+\)|[ _-]+copy(?:[ _-]*\d+)?)($|\.[^.]+$)/i
const key = (path: string) => pathComparisonKey(path, platform)
type File = { path: string; name: string; stamp: string; size: number; recent: number; ageDays: number }
type Budget = { left: number; until: number; limited: boolean }

function eligible(path: unknown, home: string): path is string {
  if (!isValidIpcPath(path) || normalize(path) !== path || basename(path).startsWith('.')) return false
  if (key(dirname(path)) !== key(join(home, 'Downloads'))) return false
  if (platform === 'windows' && basename(path).includes(':')) return false
  return !storageGuide(path, false, home, platform) &&
    (!PARTIAL.test(path) || !storageGuide(path.replace(PARTIAL, ''), false, home, platform))
}

async function checkRoot(home: string) {
  const root = join(home, 'Downloads')
  const folder = await lstat(root)
  if (!folder.isDirectory() || folder.isSymbolicLink() || key(await realpath(root)) !== key(root)) {
    throw new Error('Check your Downloads folder and scan again.')
  }
}

// ctime changes even when an edit restores the original modification date.
// No file contents, fingerprints or samples are persisted.
function stamp(s: BigIntStats) {
  return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs, s.birthtimeNs, s.nlink].join(':')
}

async function metadata(path: string, now: number): Promise<File | undefined> {
  const s = await lstat(path, { bigint: true })
  if (!s.isFile() || s.isSymbolicLink() || s.nlink !== 1n || s.size < 1n || s.size > BigInt(Number.MAX_SAFE_INTEGER)) return
  if (platform === 'macos' && s.blocks === 0n) return
  // Some downloads preserve or backdate both creation and modification dates.
  const recent = Math.max(Number(s.birthtimeMs), Number(s.mtimeMs), Number(s.ctimeMs))
  const dated = s.birthtimeMs > 0n && s.mtimeMs > 0n && s.ctimeMs > 0n && recent <= now
  return { path, name: basename(path), stamp: stamp(s), size: Number(s.size), recent,
    ageDays: dated ? Math.floor((now - recent) / DAY) : 0 }
}

async function inspect<T>(file: File, read: (f: FileHandle) => Promise<T>): Promise<T> {
  const f = await open(file.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const unchanged = async () => stamp(await f.stat({ bigint: true })) === file.stamp
    if (!await unchanged()) throw new Error('Changed download')
    const result = await read(f)
    if (!await unchanged()) throw new Error('Changed download')
    return result
  } finally {
    await f.close()
  }
}

async function identical(a: File, b: File, budget: Budget) {
  if (a.size * 2 > budget.left) { budget.limited = true; return false }
  return inspect(a, left => inspect(b, async right => {
    const length = Math.min(256 * 1024, a.size)
    const x = Buffer.allocUnsafe(length), y = Buffer.allocUnsafe(length)
    for (let offset = 0; offset < a.size; offset += length) {
      if (Date.now() > budget.until) { budget.limited = true; return false }
      const n = Math.min(length, a.size - offset)
      budget.left -= n * 2
      if ((await left.read(x, 0, n, offset)).bytesRead !== n ||
          (await right.read(y, 0, n, offset)).bytesRead !== n) throw new Error('Incomplete read')
      if (x.compare(y, 0, n, 0, n) !== 0) return false
    }
    return true
  }))
}

async function hasMarker(file: File, marker: string, offset = 0) {
  if (offset < 0 || offset + marker.length > file.size) return false
  return inspect(file, async f => {
    const data = Buffer.alloc(marker.length)
    return (await f.read(data, 0, data.length, offset)).bytesRead === data.length &&
      data.equals(Buffer.from(marker, 'latin1'))
  })
}

// A disk image may be personal storage. Require a matching local application
// name or an installer-style filename as well as the disk image trailer.
async function installerImage(name: string, home: string) {
  if (/(?:^|[ _.-])(?:install(?:er)?|setup)(?:$|[ _.-])/i.test(name)) return true
  const app = name.replace(/[ _-]+(?:v?\d[\d.]*|arm64|x64|x86_64|universal|macos|intel)(?:[ _-].*)?$/i, '')
  if (!app || app.startsWith('.')) return false
  for (const dir of [join(home, 'Applications'), '/Applications']) {
    try { if ((await lstat(join(dir, app + '.app'))).isDirectory()) return true } catch { /* No local match. */ }
  }
  return false
}

async function classify(file: File, home: string): Promise<Exclude<DownloadFinding['kind'], 'duplicate'> | null> {
  if (file.ageDays < DOWNLOAD_AGE_DAYS) return null
  const name = file.name
  if (PARTIAL.test(name)) return 'partial'
  if (/\.(?:m?pkg)$/i.test(name) && await hasMarker(file, 'xar!')) return 'installer'
  if (/\.dmg$/i.test(name) && await hasMarker(file, 'koly', file.size - 512) &&
      await installerImage(name.slice(0, -4), home)) return 'image'
  if (/\.msi$/i.test(name) && await hasMarker(file, '\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1')) return 'installer'
  if (!/uninstall/i.test(name) && /(?:setup|installer|install)[^/]*\.exe$/i.test(name) && await hasMarker(file, 'MZ')) return 'installer'
  return null
}

function keeperOrder(file: File) {
  return Number(PARTIAL.test(file.name)) * 2 + Number(COPY.test(file.name))
}

export async function inspectDownloads(paths: unknown, home = homedir(), now = Date.now()): Promise<DownloadReport> {
  if (!Array.isArray(paths)) throw new Error('Invalid Downloads request.')
  await checkRoot(home)
  // Compare only equal logical lengths. Allocation size and names are never proof.
  const budget: Budget = { left: 1024 ** 3, until: Date.now() + 5000, limited: paths.length > MAX_FILES }
  const sizes = new Map<number, File[]>()
  const seen = new Set<string>()
  const findings: DownloadFinding[] = []
  for (const path of paths.slice(0, MAX_FILES)) {
    if (Date.now() > budget.until) { budget.limited = true; break }
    if (!eligible(path, home) || seen.has(key(path))) continue
    seen.add(key(path))
    try {
      const file = await metadata(path, now)
      if (!file) continue
      const bucket = sizes.get(file.size) ?? []
      bucket.push(file)
      sizes.set(file.size, bucket)
    } catch { budget.limited = true }
  }

  let comparisons = 2048
  for (const files of sizes.values()) {
    const keepers: File[] = []
    const retained = new Set<File>()
    // Prefer an ordinary name and then the oldest file. Never suggest the
    // retained copy a second time as an installer or interrupted download.
    files.sort((a, b) => keeperOrder(a) - keeperOrder(b) || a.recent - b.recent || a.name.localeCompare(b.name))
    for (const file of files) {
      if (Date.now() > budget.until) { budget.limited = true; break }
      let duplicate = false
      for (const keeper of keepers) {
        if (--comparisons < 0 || Date.now() > budget.until || file.size * 2 > budget.left) { budget.limited = true; break }
        try {
          if (keeper.stamp === file.stamp || !await identical(keeper, file, budget)) continue
          retained.add(keeper)
          findings.push({ kind: 'duplicate', path: file.path, ageDays: file.ageDays, stamp: file.stamp,
            keeper: keeper.path, keeperStamp: keeper.stamp })
          duplicate = true
          break
        } catch { budget.limited = true }
      }
      if (!duplicate) keepers.push(file)
    }
    for (const file of keepers) {
      if (retained.has(file)) continue
      if (Date.now() > budget.until) { budget.limited = true; break }
      try {
        const kind = await classify(file, home)
        if (kind) findings.push({ kind, path: file.path, ageDays: file.ageDays, stamp: file.stamp })
      } catch { budget.limited = true }
    }
  }
  return { findings, limited: budget.limited }
}

// Apply the same checks when opening Review and immediately before removal.
// A renamed, replaced or edited copy invalidates the suggestion.
export function downloadGuard(checks: DownloadFinding[] = [], paths: string[], home = homedir()) {
  if (!Array.isArray(checks) || checks.length > MAX_FILES) throw new Error('Invalid download selection.')
  const selected = new Map(checks.map(item => [item.path, item]))
  return async (path: string) => {
    const item = selected.get(path)
    if (!item) return
    const changed = new Error('Download changed or unavailable. Scan Downloads again.')
    if (!eligible(path, home)) throw changed
    await checkRoot(home)
    const current = await metadata(path, Date.now()).catch(() => undefined)
    if (!current || current.stamp !== item.stamp) throw changed
    if (item.kind === 'duplicate') {
      const keeper = item.keeper
      if (!eligible(keeper, home) || paths.some(p => isSameOrDescendantPath(keeper, p, platform))) throw changed
      const kept = await metadata(keeper, Date.now()).catch(() => undefined)
      if (!kept || kept.stamp !== item.keeperStamp || kept.size !== current.size) throw changed
    }
  }
}
