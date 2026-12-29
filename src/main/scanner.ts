import { spawn } from 'node:child_process'
import { promises as fsp } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import * as path from 'node:path'
import { SCAN_PROTOCOL_VERSION, type ScanEntryV1, type ScanEventV1, type ScanIssue, type ScanIssueV1, type ScanSummaryV1 } from '../shared/contracts'
import { getAppPlatform, resolveScannerBinaryPath } from './platform'

export type DiskEntry = ScanEntryV1

export interface ScanOptions {
  scanId: string
  rootId: string
  profile?: 'interactive' | 'background'
  /** Only later Quick Scan roots need to wait for ordered delivery. */
  waitForRoom?: () => Promise<void> | undefined
}

export interface ScanCompletion {
  summary: ScanSummaryV1
}

function summary(options: ScanOptions, values: Partial<ScanSummaryV1> = {}): ScanSummaryV1 {
  return {
    protocolVersion: SCAN_PROTOCOL_VERSION,
    event: 'summary',
    scanId: options.scanId,
    rootId: options.rootId,
    complete: values.complete ?? true,
    cancelled: values.cancelled ?? false,
    entryCount: values.entryCount ?? 0,
    issueCount: values.issueCount ?? 0,
    rootsCompleted: 1,
    rootsRequested: 1,
    fatalError: values.fatalError ?? null,
    securityAnalysis: values.securityAnalysis ?? 'disabled',
    suspiciousCount: values.suspiciousCount ?? 0,
    source: values.source ?? 'filesystem',
    durationMs: values.durationMs ?? 0,
    journalId: values.journalId ?? null,
    latestChange: values.latestChange ?? 0,
  }
}

function issueEvent(options: ScanOptions, issue: ScanIssue): ScanIssueV1 {
  return {
    protocolVersion: SCAN_PROTOCOL_VERSION,
    event: 'issue',
    scanId: options.scanId,
    rootId: options.rootId,
    issue,
  }
}

// Each packet begins with an explicit Mac folder. Never carry state across
// packets, accept a new path separator in a name or round a link identifier.
function decodeEntries(rows: unknown, options: ScanOptions): ScanEntryV1[] | null {
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > 256) return null
  const entries = new Array<ScanEntryV1>(rows.length)
  let prefix = ''
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    if (!Array.isArray(row)) return null
    const [folder, name, bytes, flags] = row
    if (folder !== null) {
      if (typeof folder !== 'string' || !folder.startsWith('/') || !folder.endsWith('/') ||
          folder.includes('\0') || /\/(?:\.|\.\.)\//.test(folder)) return null
      prefix = folder
    }
    if (!prefix || typeof name !== 'string' || !name || name === '.' || name === '..' ||
        name.includes('/') || name.includes('\0') || !Number.isInteger(bytes) || bytes < 0 ||
        !Number.isInteger(flags) || flags < 0 || flags > 7) return null
    const isDir = (flags & 1) !== 0
    const duplicate = (flags & 2) !== 0
    if (isDir) {
      if (duplicate || row.length !== 5 || !Number.isSafeInteger(row[4]) || row[4] < 0) return null
    } else if (row.length === 6) {
      if (typeof row[4] !== 'string' || typeof row[5] !== 'string' ||
          !/^\d+$/.test(row[4]) || !/^\d+$/.test(row[5])) return null
    } else if (row.length !== 4 || duplicate) return null
    entries[i] = {
      protocolVersion: SCAN_PROTOCOL_VERSION, event: 'entry', scanId: options.scanId, rootId: options.rootId,
      name, path: prefix + name, allocatedBytes: bytes, sizeKB: Math.ceil(bytes / 1024), isDir,
      device: row.length === 6 ? row[4] : null, inode: row.length === 6 ? row[5] : null,
      hardlinkDuplicate: duplicate, locked: (flags & 4) !== 0 || undefined, latestChange: isDir ? row[4] : undefined,
    }
  }
  return entries
}

function parseNativeEvent(line: string, options: ScanOptions): ScanEventV1 | ScanEntryV1[] | null {
  try {
    const parsed = JSON.parse(line)
    if (parsed?.event === 'entries') {
      if (parsed.protocolVersion !== SCAN_PROTOCOL_VERSION || parsed.scanId !== options.scanId || parsed.rootId !== options.rootId) return null
      return decodeEntries(parsed.rows, options)
    }
    const value = parsed as Partial<ScanEventV1> & Record<string, unknown>
    if (value.protocolVersion !== SCAN_PROTOCOL_VERSION) return null
    if (value.scanId !== options.scanId || value.rootId !== options.rootId) return null

    if (value.event === 'entry') {
      const fullPath = value.path
      const allocatedBytes = value.allocatedBytes
      if (typeof fullPath !== 'string' || typeof allocatedBytes !== 'number' || typeof value.isDir !== 'boolean') return null
      return {
        protocolVersion: SCAN_PROTOCOL_VERSION,
        event: 'entry',
        scanId: options.scanId,
        rootId: options.rootId,
        name: path.basename(fullPath),
        path: fullPath,
        allocatedBytes: Math.max(0, allocatedBytes),
        sizeKB: Math.ceil(Math.max(0, allocatedBytes) / 1024),
        isDir: value.isDir,
        device: typeof value.device === 'string' ? value.device : null,
        inode: typeof value.inode === 'string' ? value.inode : null,
        hardlinkDuplicate: value.hardlinkDuplicate === true,
        locked: value.locked === true || undefined,
        latestChange: value.isDir && typeof value.latestChange === 'number' ? value.latestChange : undefined,
      }
    }

    if (value.event === 'issue' && value.issue && typeof value.issue === 'object') {
      const issue = value.issue as Partial<ScanIssue>
      if (typeof issue.path !== 'string' || typeof issue.message !== 'string' || typeof issue.code !== 'string') return null
      return issueEvent(options, {
        path: issue.path,
        code: issue.code as ScanIssue['code'],
        message: issue.message,
      })
    }

    if (value.event === 'summary') {
      return summary(options, {
        complete: value.complete === true,
        cancelled: value.cancelled === true,
        entryCount: typeof value.entryCount === 'number' ? value.entryCount : 0,
        issueCount: typeof value.issueCount === 'number' ? value.issueCount : 0,
        fatalError: typeof value.fatalError === 'string' ? value.fatalError : null,
        journalId: typeof value.journalId === 'string' ? value.journalId : null,
        latestChange: typeof value.latestChange === 'number' ? value.latestChange : 0,
      })
    }
  } catch {
    return null
  }
  return null
}

function spawnNativeScanner(
  binary: string,
  dirPath: string,
  options: ScanOptions,
  onEvent: (event: ScanEventV1) => void,
  onDone: (completion: ScanCompletion) => void,
): () => void {
  const scannerPath = getAppPlatform() === 'windows' ? dirPath.replace(/\//g, '\\') : dirPath
  const profile = options.profile ?? 'interactive'
  const scannerArgs = [scannerPath, options.scanId, options.rootId, profile]
  if (globalThis.process.platform === 'darwin' && profile === 'interactive' && scannerPath.startsWith('/')) {
    scannerArgs.push('--compact-v1')
  }
  const { command, args } = nativeScannerLaunch(binary, scannerArgs, profile, globalThis.process.platform)
  const process = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] })
  let buffer = ''
  let stderr = ''
  let cancelled = false
  let emittedEntries = 0
  let emittedIssues = 0
  let scannerSummary: ScanSummaryV1 | null = null
  let finished = false
  const finish = (completion: ScanCompletion) => {
    if (finished) return
    finished = true
    onDone(completion)
  }

  const consume = (line: string) => {
    if (!line) return
    const event = parseNativeEvent(line, options)
    if (!event) {
      emittedIssues += 1
      onEvent(issueEvent(options, {
        path: scannerPath,
        code: 'invalid-event',
        message: 'Nerion couldn’t read part of the scan results.',
      }))
      return
    }
    if (Array.isArray(event)) {
      emittedEntries += event.length
      for (const entry of event) onEvent(entry)
    } else if (event.event === 'summary') scannerSummary = event
    else {
      if (event.event === 'entry') emittedEntries += 1
      else emittedIssues += 1
      onEvent(event)
    }
  }

  // One native buffer can end in the middle of a multibyte filename.
  process.stdout.setEncoding('utf8')
  process.stdout.on('data', (chunk: string) => {
    buffer += chunk
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) consume(line.replace(/\r$/, ''))
    const ready = options.waitForRoom?.()
    if (ready) {
      process.stdout.pause()
      void ready.then(() => process.stdout.resume())
    }
  })
  process.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })

  process.on('close', (code) => {
    if (buffer) consume(buffer.replace(/\r$/, ''))
    if (cancelled) {
      finish({ summary: summary(options, { complete: false, cancelled: true, entryCount: emittedEntries, issueCount: emittedIssues }) })
      return
    }
    const fatalError = code && code !== 0 ? (stderr.trim() || `Scanner exited with code ${code}`) : null
    const protocolError = scannerSummary === null
      ? 'Scanner exited without a terminal protocol summary.'
      : scannerSummary.entryCount !== emittedEntries
        ? 'Some scanner entries were missing.'
        : scannerSummary.fatalError
    const issueCount = Math.max(emittedIssues, scannerSummary?.issueCount ?? 0)
    finish({
      summary: summary(options, {
        complete: !fatalError && !protocolError && scannerSummary?.complete === true && !scannerSummary.cancelled && issueCount === 0,
        cancelled: scannerSummary?.cancelled ?? false,
        journalId: scannerSummary?.journalId ?? null,
        latestChange: scannerSummary?.latestChange ?? 0,
        entryCount: emittedEntries,
        issueCount,
        fatalError: fatalError ?? protocolError,
      }),
    })
  })
  process.on('error', (error) => {
    if (!cancelled) finish({ summary: summary(options, { complete: false, fatalError: error.message }) })
  })

  return () => {
    cancelled = true
    process.kill()
    process.stdout.resume()
  }
}

export function nativeScannerLaunch(
  binary: string,
  scannerArgs: string[],
  profile: NonNullable<ScanOptions['profile']>,
  nodePlatform: NodeJS.Platform,
): { command: string; args: string[] } {
  if (nodePlatform === 'darwin') {
    const policy = profile === 'background'
      ? ['-d', 'throttle', '-c', 'background', '-b']
      : ['-d', 'throttle', '-c', 'utility']
    return { command: '/usr/sbin/taskpolicy', args: [...policy, binary, ...scannerArgs] }
  }
  if (nodePlatform === 'win32') return { command: binary, args: scannerArgs }
  return {
    command: 'nice',
    args: ['-n', profile === 'background' ? '15' : '5', binary, ...scannerArgs],
  }
}

// Match the native walker's full-volume rule. A missing or inaccessible
// firmlink table must never suppress a subtree just because its name matches.
async function volumeMirrors(root: string): Promise<Set<string>> {
  const mirrors = new Set<string>()
  if (process.platform !== 'darwin' || root !== '/') return mirrors
  const table = await fsp.readFile('/usr/share/firmlinks', 'utf8').catch(() => '')
  for (const line of table.split('\n')) {
    const [canonical, relative] = line.trim().split('\t')
    if (!canonical?.startsWith('/') || !relative || path.isAbsolute(relative)) continue
    const mirror = path.join('/System/Volumes/Data', relative)
    try {
      const a = await fsp.lstat(canonical, { bigint: true })
      const b = await fsp.lstat(mirror, { bigint: true })
      if (!a.isDirectory() || !b.isDirectory() || a.dev !== b.dev || a.ino !== b.ino) continue
      const directory = await fsp.opendir(canonical)
      await directory.close()
      mirrors.add(mirror)
    } catch { /* Walk normally if either location is unavailable. */ }
  }
  return mirrors
}

// Same protected virtual boundaries as the Rust scanner. Never match a
// similarly named folder in a project, or a user-selected scan root.
function virtualDirectory(itemPath: string) {
  return itemPath === '/dev/fd' ||
    /^(?:\/System\/Volumes\/Data)?\/Users\/[^/]+\/Library\/Developer\/CoreDevice\/DeviceFS$/.test(itemPath)
}

function spawnNodeFallback(
  dirPath: string,
  options: ScanOptions,
  onEvent: (event: ScanEventV1) => void,
  onDone: (completion: ScanCompletion) => void,
): () => void {
  let cancelled = false
  let entryCount = 0
  let issueCount = 0
  const seenHardlinks = new Set<string>()
  const currentPlatform = getAppPlatform()
  const profile = options.profile ?? 'interactive'
  let mirrors = new Set<string>()
  const yieldEvery = profile === 'background' ? 64 : 512
  const yieldMs = profile === 'background' ? 2 : 1
  let processedEntries = 0

  const emitIssue = (itemPath: string, code: ScanIssue['code'], message: string) => {
    issueCount += 1
    onEvent(issueEvent(options, { path: itemPath, code, message }))
  }

  const reportIssue = (itemPath: string, error: unknown) => {
    const nodeError = error as NodeJS.ErrnoException
    const code: ScanIssue['code'] = nodeError.code === 'EACCES' || nodeError.code === 'EPERM'
      ? 'permission-denied'
      : nodeError.code === 'ENOENT' ? 'not-found' : 'io-error'
    emitIssue(itemPath, code, nodeError.message ?? String(error))
  }

  const allocatedBytes = (stats: Awaited<ReturnType<typeof fsp.lstat>>): number => {
    // Node exposes zero blocks for ordinary Windows files. The packaged native
    // scanner uses GetCompressedFileSizeW; logical size is the closest safe
    // fallback when that binary is unavailable.
    if (currentPlatform === 'windows') return Number(stats.size)
    return typeof stats.blocks === 'number' ? stats.blocks * 512 : Number(stats.size)
  }

  const emitEntry = (itemPath: string, bytes: number, isDir: boolean, stats: Awaited<ReturnType<typeof fsp.lstat>>, duplicate = false, latestChange?: number, locked = false) => {
    entryCount += 1
    onEvent({
      protocolVersion: SCAN_PROTOCOL_VERSION,
      event: 'entry',
      scanId: options.scanId,
      rootId: options.rootId,
      name: path.basename(itemPath),
      path: itemPath,
      allocatedBytes: bytes,
      sizeKB: Math.ceil(bytes / 1024),
      isDir,
      device: !isDir && stats.nlink > 1 && Number.isFinite(stats.dev) ? String(stats.dev) : null,
      inode: !isDir && stats.nlink > 1 && Number.isFinite(stats.ino) ? String(stats.ino) : null,
      hardlinkDuplicate: duplicate,
      latestChange,
      ...(locked ? { locked: true } : {}),
    })
  }

  const modified = (ms: number | bigint) => {
    const value = Number(ms)
    return Number.isFinite(value) && value > 0 ? Math.floor(value / 1000) : 0
  }
  // Match the native scanner. Retry individual reads once before they emit
  // anything. A permanent denial or a missing file still belongs in the report.
  const transient = (error: unknown) => !cancelled &&
    ['EINTR', 'EAGAIN', 'EBUSY'].includes((error as NodeJS.ErrnoException)?.code ?? '')
  const scanStats = async (itemPath: string) => {
    try {
      return await fsp.lstat(itemPath)
    } catch (error) {
      if (!transient(error)) throw error
      return fsp.lstat(itemPath)
    }
  }
  async function walk(directory: string, directoryStats: Awaited<ReturnType<typeof fsp.lstat>>): Promise<[number, number]> {
    if (cancelled) return [0, 0]
    const before = issueCount
    let latest = modified(directoryStats.mtimeMs)
    const record = (time: number) => { latest = time && latest ? Math.max(latest, time) : 0 }
    let entries: Buffer[]
    try {
      const read = () => fsp.readdir(directory, { encoding: 'buffer' })
      entries = await read().catch(async error => {
        if (!transient(error)) throw error
        const current = await fsp.lstat(directory)
        if (!current.isDirectory() || current.dev !== directoryStats.dev || current.ino !== directoryStats.ino)
          throw new Error('Folder changed during the scan')
        return read()
      })
    } catch (error) {
      reportIssue(directory, error)
      return [0, 0]
    }

    let total = allocatedBytes(directoryStats)
    for (const nativeName of entries) {
      if (cancelled) break
      processedEntries += 1
      if (processedEntries % yieldEvery === 0) {
        await delay(yieldMs)
        const ready = options.waitForRoom?.()
        if (ready) await ready
        if (cancelled) break
      }
      const name = decodeExactUtf8Name(nativeName)
      if (name === null) {
        emitIssue(
          directory,
          'non_utf8_path',
          'Skipped an entry whose name is not valid UTF-8 and cannot be represented safely.',
        )
        continue
      }
      const childPath = path.join(directory, name)
      if (mirrors.has(childPath)) continue
      try {
        const stats = await scanStats(childPath)
        if (!stats.isDirectory()) record(modified(stats.mtimeMs))
        if (stats.isSymbolicLink()) continue
        if (stats.isDirectory()) {
          if (currentPlatform === 'macos' && virtualDirectory(childPath)) {
            emitEntry(childPath, 0, true, stats, false, 0, true)
            record(0)
            continue
          }
          const [bytes, changed] = await walk(childPath, stats)
          record(changed)
          total += bytes
          if (!cancelled) emitEntry(childPath, bytes, true, stats, false, changed)
        } else if (stats.isFile()) {
          const identity = `${stats.dev}:${stats.ino}`
          const duplicate = stats.nlink > 1 && seenHardlinks.has(identity)
          if (!duplicate && stats.nlink > 1) seenHardlinks.add(identity)
          const bytes = duplicate ? 0 : allocatedBytes(stats)
          total += bytes
          if (!cancelled) emitEntry(childPath, bytes, false, stats, duplicate)
        }
      } catch (error) {
        reportIssue(childPath, error)
      }
    }
    return [total, !cancelled && before === issueCount ? latest : 0]
  }

  void (async () => {
    try {
      const rootStats = await scanStats(dirPath)
      if (!rootStats.isDirectory()) {
        onDone({ summary: summary(options, { complete: false, fatalError: 'The selected location isn’t a folder' }) })
        return
      }
      mirrors = await volumeMirrors(dirPath)
      const [, latestChange] = await walk(dirPath, rootStats)
      onDone({ summary: summary(options, {
        complete: !cancelled && issueCount === 0,
        latestChange,
        cancelled,
        entryCount,
        issueCount,
      }) })
    } catch (error) {
      onDone({ summary: summary(options, { complete: false, fatalError: (error as Error).message }) })
    }
  })()

  return () => { cancelled = true }
}

function decodeExactUtf8Name(nativeName: Buffer): string | null {
  const decoded = nativeName.toString('utf8')
  return Buffer.from(decoded, 'utf8').equals(nativeName) ? decoded : null
}

export const scannerTesting = {
  virtualDirectory,
  decodeExactUtf8Name,
  nativeScannerLaunch,
  spawnNativeScanner,
  parseNativeEvent,
  spawnNodeFallback,
}

export function scanDirectoryStreaming(
  dirPath: string,
  options: ScanOptions,
  onEvent: (event: ScanEventV1) => void,
  onDone: (completion: ScanCompletion) => void,
): () => void {
  const binary = resolveScannerBinaryPath()
  if (binary) return spawnNativeScanner(binary, dirPath, options, onEvent, onDone)
  return spawnNodeFallback(dirPath, options, onEvent, onDone)
}
