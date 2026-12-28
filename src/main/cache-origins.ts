import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { lstat, open, opendir, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { CacheOrigin } from '../shared/cache-references'
import type { ScanEntryV1 } from '../shared/contracts'

type Activity = CacheOrigin['activity']
type Probe = (paths: string[]) => Promise<Activity>
type Snapshot = { origin: CacheOrigin; stamp: string }
const pythonCache = /^bincache[01]{2}py(3)(\d{1,2})(?:32|64)bit$/
const distribution = /^gradle-(\d+(?:\.\d+){1,3})-(?:all|bin)$/
const macCache = 'Library/Application Support/pyinstaller'
const gradleCache = '.gradle/wrapper/dists'

// lsof also returns 1 when only some named files are open. Require it to
// observe our own control descriptor before interpreting an empty result.
export function openState(output: string, control: string, paths: string[]): Activity {
  const names = new Set(output.split('\n').filter(line => line.startsWith('n')).map(line => line.slice(1)))
  if (paths.some(file => names.has(file))) return 'open'
  return names.size === 1 && names.has(control) ? 'idle' : 'unknown'
}

export async function openFiles(paths: string[]): Promise<Activity> {
  if (process.platform !== 'darwin' || !paths.length ||
    paths.some(p => /[\r\n]/.test(p)) || Buffer.byteLength(paths.join('\0')) > 96000) return 'unknown'
  const control = await realpath(process.execPath)
  const handle = await open(control, 'r')
  try {
    return await new Promise<Activity>(resolve => {
      execFile('/usr/sbin/lsof', ['-nP', '-Fpn', '--', control, ...paths], {
        encoding: 'utf8', timeout: 1800, maxBuffer: 65536,
      }, (err, stdout, stderr) => {
        if (stderr.trim() || (err && (err.code !== 1 || err.killed))) resolve('unknown')
        else resolve(openState(stdout, control, paths))
      })
    })
  } finally { await handle.close() }
}

const libraryNames: Record<string, string> = {
  _polars_runtime_32: 'Polars', _polars_runtime_64: 'Polars', polars: 'Polars',
  onnxruntime: 'ONNX Runtime', xgboost: 'XGBoost', sklearn: 'scikit-learn',
  scipy: 'SciPy', numpy: 'NumPy', tensorflow: 'TensorFlow', torch: 'PyTorch',
}

// Accept only a single recognizable cache layout. Reject mixed content,
// links and unexpected names, including entries omitted by the native scan.
async function snapshot(root: string, probe: Probe): Promise<Snapshot | null> {
  const name = basename(root)
  const py = pythonCache.exec(name)
  const gradle = distribution.exec(name)
  if (!py && !gradle) return null
  const stamp: string[] = []
  const files: string[] = []
  let changed = 0
  async function visit(file: string, depth: number): Promise<void> {
    if (depth > 12 || stamp.length >= (py ? 640 : 4)) throw Error('Cache exceeds bounds')
    const stat = await lstat(file)
    if (stat.isSymbolicLink() || !Number.isFinite(stat.mtimeMs) || stat.mtimeMs <= 0 ||
        Math.floor(stat.mtimeMs) > Date.now() || stat.ino === 0) throw Error('Unverified file')
    changed = Math.max(changed, Math.floor(stat.mtimeMs / 1000))
    stamp.push([file, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join('\0'))
    if (stat.isDirectory()) {
      if (await realpath(file) !== file) throw Error('Indirect directory')
      let count = 0
      for await (const child of await opendir(file)) {
        if (!/^[\w.+-]+$/.test(child.name) || (depth < (py ? 3 : 1) && count)) throw Error('Mixed cache')
        await visit(join(file, child.name), depth + 1)
        count++
      }
      if (!count) throw Error('Empty cache directory')
    } else {
      if (!stat.isFile() || stat.nlink !== 1) throw Error('Indirect file')
      files.push(file)
    }
  }
  await visit(root, 0)
  const relative = files.map(file => file.slice(root.length + 1))
  const signature = stamp.sort().join('\n')
  async function read(file: string, prefix?: number) {
    if (await realpath(file) !== file) throw Error('Indirect cache metadata')
    const fd = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await fd.stat()
      if (!stat.isFile() || stat.nlink !== 1 || !stat.size || (!prefix && stat.size > 512 * 1024)) {
        throw Error('Unverified cache metadata')
      }
      const bytes = Buffer.alloc(prefix ?? stat.size)
      if ((await fd.read(bytes, 0, bytes.length, 0)).bytesRead !== bytes.length) throw Error('Short read')
      return bytes
    } finally { await fd.close() }
  }
  if (gradle) {
    const bucket = relative[0]?.split('/')[0]
    if (!bucket || !/^[a-z0-9]{12,40}$/.test(bucket)) return null
    const zip = join(root, bucket, name + '.zip')
    if (!files.includes(zip + '.part') || files.some(p => p !== zip + '.part' && p !== zip + '.lck')) return null
    if (files.includes(zip + '.lck') && (await lstat(zip + '.lck')).size !== 0) return null
    if ((await read(zip + '.part', 4)).toString('hex') !== '504b0304') return null
    return { stamp: signature, origin: {
      kind: 'gradle-part', path: root, version: gradle[1], changed, activity: await probe(files),
    } }
  }
  const layout = /^(arm64|x86_64|universal2)\/(?:adhoc|[a-f0-9]{64})\/(?:no-entitlements|[a-f0-9]{64})\//.exec(relative[0])
  if (!py || !layout || !relative.includes(layout[0] + 'index.dat')) return null
  const binaries = relative.map(p => p.slice(layout[0].length)).filter(p => p !== 'index.dat')
  if (!binaries.length || binaries.some(p => !/\.(?:so|dylib)$/.test(p))) return null
  // Read only quoted destination names. Never import or evaluate an index.
  const text = (await read(join(root, layout[0], 'index.dat'))).toString('utf8')
  const indexed = new Set([...text.matchAll(/^[{ ]*'([\w./+-]+)': bytearray\(/gm)].map(m => m[1]))
  if (indexed.size !== binaries.length || binaries.some(p => !indexed.has(p))) return null
  const packages = new Set(binaries.map(p => p.split('/')[0]))
  const libraries = [...new Set(Object.keys(libraryNames).filter(id => packages.has(id)).map(id => libraryNames[id]))]
  return { stamp: signature, origin: {
    kind: 'pyinstaller', path: root, python: py[1] + '.' + py[2], arch: layout[1],
    binaries: binaries.length, libraries, changed, activity: await probe(files),
  } }
}

// Accept candidates only from the foreground scanner, never through IPC.
export function createOriginChecks(home: string, probe: Probe = openFiles) {
  const candidates = new Set<string>()
  const known = new Map<string, Snapshot>()
  function observe(entry: Pick<ScanEntryV1, 'name' | 'path' | 'isDir'>) {
    if (candidates.size >= 6) return
    if (entry.isDir) {
      if (entry.name.startsWith('bincache') && pythonCache.test(entry.name) &&
          entry.path === join(home, macCache, entry.name)) candidates.add(entry.path)
    } else if (entry.name.endsWith('.zip.part')) {
      const root = dirname(dirname(entry.path))
      if (dirname(root) === join(home, gradleCache) && distribution.test(basename(root)) &&
          entry.name === basename(root) + '.zip.part' && basename(entry.path) === entry.name) candidates.add(root)
    }
  }
  async function inspect() {
    const deadline = Date.now() + 4000
    for (const root of candidates) {
      if (Date.now() > deadline) break
      const result = await snapshot(root, probe).catch(() => null)
      if (result) known.set(root, result)
    }
    return [...known.values()].map(s => s.origin)
  }
  async function beforeRemove(path: string) {
    const previous = known.get(path)
    if (!previous) return
    const current = await snapshot(path, probe).catch(() => null)
    if (!current || current.stamp !== previous.stamp) throw Error('Cache changed since the scan. Rescan before cleaning.')
    if (current.origin.activity !== 'idle') throw Error('Cache may be in use. Finish the build and rescan.')
  }
  return { observe, inspect, beforeRemove }
}
