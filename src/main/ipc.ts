import type { AnalysisRequest, AnalysisResult } from '../shared/analysis'
import { AnalysisInputError, automaticExcerpts } from './analysis-files'
import { collectEvidence, explainItem, isLocalModel } from './analysis'
import { ipcMain, dialog, shell, net, Notification, app } from 'electron'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { stat, statfs, readdir, realpath } from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { nativeScannerLaunch } from './scanner'
import { scanRootsInOrder } from './scan-roots'
import { loadSettings, saveSettings, patchSettings, NerionSettings } from './settings'
import { rebuildTrayMenu, scheduleBackgroundScan, stopBackgroundScan, runBackgroundScanNow, updateLastScanPath, setTrayVisibility, setQuitting, testNotification } from './background'
import { getLicenseInfo, getCloudLicenseAuthorization, activateLicense, startLicenseValidationService, deactivateLicense } from './license'
import { runAutoUpdateCheck, installDownloadedUpdateNow, isUpdateReadyToInstall } from './updater'
import { isCriticalPath } from '../shared/policy'
import { pathProtection, scanProtection, type ProtectionFor } from '../shared/protection'
import { macRemovalProblems, validCleanupPath } from './removal-guard'
import { resolveScannerBinaryPath, getPlatformAppearance, getPlatformMeta, revealInFileManager, supportsFullDiskAccess } from './platform'
import { SCAN_PROTOCOL_VERSION, type DeleteBatchResult, type LeftoverScanResult, type ScanEventV1, type ScanIssue, type ScanIssueV1, type ScanSummaryV1, type ScanSuspiciousV1, type SuspiciousFinding } from '../shared/contracts'
import { crossRootAccounting } from './scan-hardlinks'
import { collapseOverlappingPaths } from '../shared/path-utils'
import { deleteRequestedPaths } from './deletion'
import { downloadGuard, inspectDownloads } from './downloads'
import type { DownloadFinding } from '../shared/downloads'
import { checkReviewedMode, previewCleanup } from './deletion-preview'
import { createCacheSurvey } from './cache-references'
import { readCacheActivity } from './cache-activity'
import { cacheGuard } from './cache-guard'
import { findAppLeftovers } from './leftovers'
import { inspectMasqueradingEntry, inspectSuspiciousPersistence } from './suspicious'
import { normalizeAiMode } from './ai-config'
import { checkCloudService } from './cloud-ai'
import { isAllowedExternalUrl } from './security'
import { isValidIpcPath, normalizeNonNegativeKilobytes, normalizeRendererSettings, parseOllamaPullRecord } from './runtime-policy'
import { beginForegroundScan, endForegroundScan } from './scan-coordination'
import { compactScanBatch, createBufferedEventSender } from './scan-event-buffer'
import { invalidateScanIndexesForPaths, scheduleScanIndexPersistence } from './scan-index'
import { clearLocalScanMetrics, recordLocalScanMetric } from './scan-performance'

const execFileAsync = promisify(execFile)

let cancelCurrentScan: (() => void) | null = null
let currentScanId: string | null = null
let completedSurvey: ReturnType<typeof createCacheSurvey> | null = null
let completedProtection: ProtectionFor | null = null
const host = process.platform === 'win32' ? 'windows' : 'macos'

function removalProblem(path: string) {
  if (currentScanId) return 'Wait for the scan to finish.'
  const protection = completedProtection ? completedProtection(path) : pathProtection(path, host, os.homedir())
  return protection?.title
}

let deletionInProgress = false
let leftoverScanInFlight: Promise<LeftoverScanResult> | null = null

// Keep only a short-lived answer and fingerprint. Never persist excerpts.
const answers = new Map<string, { until: number; result: AnalysisResult }>()
const activeAnalyses = new Map<number, AbortController>()
const FREE_DELETE_LIMIT_PER_MONTH = 15

export function disposeIpcRuntime(): void {
  cancelCurrentScan?.()
  cancelCurrentScan = null
  currentScanId = null
  for (const request of activeAnalyses.values()) request.abort()
  completedSurvey = null
  completedProtection = null
  activeAnalyses.clear()
  answers.clear()
  pullRequestSequence += 1
  pullAbort?.abort()
  pullAbort = null
}

async function checkNotificationPermissionStatus(): Promise<boolean | null> {
  if (process.platform === 'win32') return Notification.isSupported() ? true : null
  // Read the user-level TCC database — no FDA required, it lives in ~/Library.
  // Returns true (granted), false (denied), or null (no entry yet).
  try {
    const userTCC = path.join(os.homedir(), 'Library', 'Application Support', 'com.apple.TCC', 'TCC.db')
    const clientIds = Array.from(new Set([
      'com.patricio.nerion',
      'com.github.Electron',
      'com.github.electron',
    ].filter((value): value is string => !!value)))

    const quotedClients = clientIds.map((clientId) => `'${clientId.replace(/'/g, "''")}'`).join(', ')
    const { stdout: schemaOutput } = await execFileAsync('/usr/bin/sqlite3', [userTCC, 'PRAGMA table_info(access);'])
    const columns = new Set(
      schemaOutput
        .split(/\r?\n/)
        .map((line) => line.split('|')[1])
        .filter((column): column is string => typeof column === 'string' && column.length > 0),
    )
    const permissionExpression = columns.has('auth_value')
      ? 'auth_value'
      : columns.has('allowed') ? 'CASE WHEN allowed = 1 THEN 2 ELSE 0 END' : null
    if (!permissionExpression) return null
    const query = [
      'SELECT',
      `  ${permissionExpression} AS permission`,
      'FROM access',
      "WHERE service='kTCCServiceUserNotification'",
      `  AND client IN (${quotedClients})`,
      'ORDER BY permission DESC',
      'LIMIT 1;',
    ].join(' ')

    const { stdout } = await execFileAsync('/usr/bin/sqlite3', [userTCC, query])
    const value = stdout.trim()
    if (value === '2' || value === '3') return true
    if (value === '0' || value === '1') return false
    return null
  } catch {
    return null
  }
}

function currentMonthKey(): string {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  return `${now.getFullYear()}-${month}`
}

let pullAbort: AbortController | null = null
let pullRequestSequence = 0

// ── App leftover detection ────────────────────────────────────────────────────

// Locations under ~/Library that commonly hold per-app data
export const LEFTOVER_LOCATIONS = [
  path.join('Library', 'Application Support'),
  path.join('Library', 'Application Scripts'),
  path.join('Library', 'Autosave Information'),
  path.join('Library', 'Containers'),
  path.join('Library', 'Group Containers'),
  path.join('Library', 'HTTPStorages'),
  path.join('Library', 'Preferences'),  // .plist files
  path.join('Library', 'Saved Application State'),
  path.join('Library', 'WebKit'),
]

// Prefixes that unconditionally mark a Library entry as system/Apple-owned.
// These never appear as app leftovers regardless of what's installed.
const SYSTEM_PREFIXES = [
  'com.apple.',
  // macOS UI server and core daemons write to Library under their own name
  'systemuiserver', 'loginwindow', 'notificationcenter', 'usernoted',
  'sharingd', 'coreaudiod', 'corebluetooth', 'coreduet',
  'findmydevice', 'cloudd', 'bird', 'rapportd',
  // Crash / diagnostic infrastructure
  'crashreporter', 'diagnosticreportingservice', 'submissionservice',
  // Python runtimes — any version
  'python',
  // Symbol caches (Xcode / Instruments)
  'symbolsource',
  // Common helper/agent suffix patterns that indicate spawned sub-processes, not apps
  // (handled by suffix check in isKnownApp rather than prefix here)
]

// Apple-branded app names whose Library data must never be flagged as leftovers.
// Covers apps that may not carry a com.apple. bundle prefix (e.g. MAS purchases,
// beta builds, apps renamed across OS versions).
const APPLE_APP_NAMES = new Set([
  // Developer tools
  'xcode', 'instruments', 'simulator', 'iphonesimulator', 'tvossimulator',
  'realitycomposer', 'createml', 'swift', 'swiftpm', 'xcodeextensionservice',
  // Pro media & creative
  'garageband', 'logic', 'logicpro', 'finalcut', 'imovie', 'motion',
  'compressor', 'mainstage', 'soundtrack',
  // iWork
  'pages', 'numbers', 'keynote',
  // Core system apps
  'itunes', 'music', 'podcasts', 'books', 'ibooks', 'news', 'stocks',
  'photos', 'facetime', 'messages', 'mail', 'notes', 'reminders',
  'calendar', 'contacts', 'maps', 'shortcuts', 'automator', 'scripteditor',
  'voicememos', 'freeform', 'journal', 'chess', 'textedit', 'preview',
  'quicklookd', 'quicklookuiservice',
  // iCloud / system background services
  'icloud', 'mobiledocuments', 'clouddocs', 'cloudkit', 'mobilesync',
  'mobiledevice', 'itunessync',
  // System UI / OS features
  'animoji', 'networkserviceproxy', 'storeaccountd', 'storeassetd',
  'akd', 'trustd', 'secd', 'apsd', 'dasd', 'assertiond',
  // Safari and WebKit
  'safari', 'webkit', 'safariextensionservice',
  // Accessibility
  'voiceover', 'accessibility',
  // Python runtimes and virtual envs (python.org, brew, conda)
  'python', 'python3', 'pip', 'conda', 'anaconda', 'miniconda',
  'virtualenv', 'virtualenvs', 'venv', 'pyenv',
  // This app — never recommend deleting Nerion's own data
  'nerion',
  // Firebase / Google infrastructure
  'firestore', 'firebase',
  // Developer tools and version managers — data is always valid
  'copilot', 'github', 'githubcopilot',
  'nvm', 'rbenv', 'asdf', 'mise',
  'homebrew', 'linuxbrew',
  'npm', 'yarn', 'pnpm', 'bun',
  'rustup', 'cargo', 'rust',
  'golang', 'gopath',
  'ruby', 'rbenv', 'rvm', 'gem', 'bundler',
  'node', 'nodejs', 'deno',
  // VS Code family — data is valid as long as the editor is installed
  'code', 'vscode', 'visual', 'cursor', 'windsurf', 'zed',
  // Package managers / build tools that write to Library
  'cocoapods', 'pods', 'carthage',
  'gradle', 'maven', 'sbt',
])

const NON_APP_WORDS = new Set([
  'agent', 'cache', 'cli', 'daemon', 'database', 'db', 'framework',
  'helper', 'runtime', 'sdk', 'service',
])
const NON_APP_SUFFIXES = [
  'agent', 'cache', 'caches', 'cli', 'daemon', 'database', 'db',
  'framework', 'helper', 'runtime', 'sdk', 'service', 'services',
]

function looksLikeBundleId(name: string): boolean {
  return /^[a-z0-9-]+(\.[a-z0-9-]+){1,}$/.test(name)
}

function looksLikeAppCandidate(rawName: string): boolean {
  const name = rawName.trim().toLowerCase()
  if (!name) return false

  // Bundle IDs are strong evidence of app-owned data.
  if (looksLikeBundleId(name)) return true

  const compact = name.replace(/[^a-z0-9]+/g, '')
  if (compact.length < 3) return false

  const words = name.split(/[\s._-]+/).filter(Boolean)
  if (words.length === 0) return false

  // Reject entries that are purely technical components / databases / runtimes.
  if (words.every((word) => NON_APP_WORDS.has(word))) return false
  if (words[words.length - 1] && NON_APP_WORDS.has(words[words.length - 1])) return false
  if (NON_APP_SUFFIXES.some((suffix) => compact.endsWith(suffix))) return false

  // Treat human-readable names as app candidates only when they are not
  // generic technical labels.
  return words.some((word) => /[a-z]/.test(word) && !NON_APP_WORDS.has(word))
}

function addWords(ids: Set<string>, text: string) {
  const normalized = text.trim().toLowerCase()
  if (!normalized) return

  // Always index the full string as-is
  ids.add(normalized)
  // Also index a compact alphanumeric form so "Google Chrome" and
  // "googlechrome" can match the same installed app identity.
  const compact = normalized.replace(/[^a-z0-9]+/g, '')
  if (compact.length >= 5) ids.add(compact)
  // Index each segment split on non-alphanumeric runs, min 5 chars to avoid noise
  // (e.g. 'com.google.chrome' → 'google', 'chrome'; NOT 'com' which is too generic)
  for (const word of normalized.split(/[\s.\-_]+/)) {
    if (word.length >= 5) ids.add(word)
  }
}

export async function getInstalledAppIdentifiers(): Promise<Set<string>> {
  const ids = new Set<string>()
  const home = os.homedir()
  const brewPrefixes = ['/opt/homebrew', '/usr/local']

  async function indexAppBundle(appPath: string, fallbackName: string) {
    addWords(ids, fallbackName.replace(/\.app$/, '').toLowerCase())

    const plistPath = path.join(appPath, 'Contents', 'Info.plist')
    for (const key of ['CFBundleIdentifier', 'CFBundleName', 'CFBundleDisplayName', 'CFBundleExecutable']) {
      try {
        const { stdout } = await execFileAsync(
          '/usr/bin/plutil',
          ['-extract', key, 'raw', '-o', '-', plistPath],
          { timeout: 1500 }
        )
        const value = stdout.trim().toLowerCase()
        if (value) addWords(ids, value)
      } catch {
        // plist key missing or unreadable — keep indexing whatever we can
      }
    }
  }

  async function indexHomebrewInstallations() {
    // 4a. Homebrew casks
    // Cask names often don't match the .app display name (e.g. "google-chrome" ≠ "Google Chrome").
    // The cask folder name is the canonical identifier we index here.
    for (const prefix of brewPrefixes) {
      const caskRoot = path.join(prefix, 'Caskroom')
      try {
        const casks = await readdir(caskRoot)
        for (const cask of casks) addWords(ids, cask.toLowerCase())
      } catch { /* not present on this machine */ }
    }

    // 4b. Homebrew formulas in the Cellar
    // Index formula names and common binary names shipped by each keg, so CLI tools
    // installed by brew also prevent matching Library data as leftovers.
    await Promise.allSettled(
      brewPrefixes.map(async (prefix) => {
        const cellarRoot = path.join(prefix, 'Cellar')
        try {
          const formulas = await readdir(cellarRoot)
          await Promise.allSettled(
            formulas.map(async (formula) => {
              addWords(ids, formula.toLowerCase())

              const formulaRoot = path.join(cellarRoot, formula)
              let versions: string[] = []
              try {
                versions = await readdir(formulaRoot)
              } catch {
                return
              }

              await Promise.allSettled(
                versions.map(async (version) => {
                  for (const relDir of ['bin', path.join('libexec', 'bin'), 'sbin']) {
                    const dir = path.join(formulaRoot, version, relDir)
                    try {
                      const entries = await readdir(dir)
                      for (const entry of entries) addWords(ids, entry.toLowerCase())
                    } catch {
                      // dir missing for this formula/version
                    }
                  }
                })
              )
            })
          )
        } catch {
          // Homebrew not installed at this prefix
        }
      })
    )

    // 4c. Homebrew-linked CLI shims in bin/sbin
    // Many active formulas expose executables here via symlinks into the Cellar.
    for (const prefix of brewPrefixes) {
      for (const relDir of ['bin', 'sbin']) {
        const linkDir = path.join(prefix, relDir)
        try {
          const entries = await readdir(linkDir)
          await Promise.allSettled(
            entries.map(async (entry) => {
              const fullPath = path.join(linkDir, entry)
              try {
                const resolved = await realpath(fullPath)
                if (resolved.includes(`${path.sep}Cellar${path.sep}`) || resolved.includes(`${path.sep}Caskroom${path.sep}`)) {
                  addWords(ids, entry.toLowerCase())
                }
              } catch {
                // broken symlink or unreadable target
              }
            })
          )
        } catch {
          // prefix/bin or prefix/sbin missing
        }
      }
    }
  }

  // ── 1. Installed .app bundles ────────────────────────────────────────────────
  // Scan standard app locations plus Setapp (if present).
  const appDirs = [
    '/Applications',
    '/System/Applications',
    '/System/Applications/Utilities',
    path.join(home, 'Applications'),
    '/Applications/Setapp',          // Setapp subscription apps
    path.join(home, 'Applications', 'Setapp'),
  ]
  await Promise.allSettled(
    appDirs.map(async (dir) => {
      try {
        const entries = await readdir(dir)
        const apps = entries.filter((n) => n.endsWith('.app'))
        await Promise.allSettled(apps.map((appName) => indexAppBundle(path.join(dir, appName), appName)))
      } catch {
        // directory does not exist
      }
    })
  )

  // ── 1b. Spotlight-discovered app bundles ───────────────────────────────────
  // Catches installed apps that live outside the standard folders, such as
  // custom locations or developer tools bundled inside dependencies.
  try {
    const { stdout } = await execFileAsync('/usr/bin/mdfind', [
      'kMDItemContentTypeTree == "com.apple.application-bundle"'
    ], { timeout: 4000, maxBuffer: 1024 * 1024 * 8 })
    const appPaths = stdout
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.endsWith('.app'))
    await Promise.allSettled(
      appPaths.slice(0, 4000).map((appPath) => indexAppBundle(appPath, path.basename(appPath)))
    )
  } catch {
    // Spotlight unavailable or timed out — standard app dirs above are still used.
  }

  // ── 2. ~/Library/Containers ─────────────────────────────────────────────────
  // The most authoritative source: macOS ONLY creates a container for a sandboxed
  // app that has actually been run on this machine. Every folder name here is the
  // exact bundle ID of an installed (or recently uninstalled but still present) app.
  // We include these because the user consciously ran these apps — their Library
  // data is not an orphan even if the .app has been moved outside /Applications.
  try {
    const containers = await readdir(path.join(home, 'Library', 'Containers'))
    for (const c of containers) addWords(ids, c.toLowerCase())
  } catch { /* directory missing or unreadable */ }

  // ── 3. ~/Library/Group Containers ───────────────────────────────────────────
  // Group containers are shared between a primary app and its extensions / helpers.
  // Their existence indicates the owning app group is active.
  try {
    const gcs = await readdir(path.join(home, 'Library', 'Group Containers'))
    for (const gc of gcs) addWords(ids, gc.toLowerCase())
  } catch { /* directory missing */ }

  // ── 4. Homebrew installs (casks + formulas + linked CLIs) ──────────────────
  await indexHomebrewInstallations()

  // ── 5. LaunchAgent / LaunchDaemon plists ────────────────────────────────────
  // Background services installed by apps write .plist files here. The filename
  // (without extension) is the service label, which is usually the bundle ID prefix.
  // Including these prevents flagging e.g. "com.dropbox.DropboxMacUpdate" Library data.
  const launchDirs = [
    path.join(home, 'Library', 'LaunchAgents'),
    '/Library/LaunchAgents',
    '/Library/LaunchDaemons',
    '/System/Library/LaunchAgents',
    '/System/Library/LaunchDaemons',
  ]
  for (const launchDir of launchDirs) {
    try {
      const plists = await readdir(launchDir)
      for (const p of plists.filter(n => n.endsWith('.plist'))) {
        addWords(ids, p.replace(/\.plist$/, '').toLowerCase())
      }
    } catch { /* directory missing or unreadable */ }
  }

  // ── 6. Preference panes ──────────────────────────────────────────────────────
  const prefPaneDirs = [
    path.join(home, 'Library', 'PreferencePanes'),
    '/Library/PreferencePanes',
  ]
  for (const ppDir of prefPaneDirs) {
    try {
      const panes = await readdir(ppDir)
      for (const p of panes.filter(n => n.endsWith('.prefPane'))) {
        addWords(ids, p.replace(/\.prefPane$/, '').toLowerCase())
      }
    } catch { /* directory missing */ }
  }

  // ── 7. VS Code–family extension publishers ───────────────────────────────────
  // Extension dirs are named {publisher}.{name}-{semver}. We strip the version
  // and index the publisher and extension name so their Application Support data
  // is never flagged.
  const editorExtDirs = [
    path.join(home, '.vscode', 'extensions'),
    path.join(home, '.cursor', 'extensions'),
    path.join(home, '.windsurf', 'extensions'),
  ]
  await Promise.allSettled(
    editorExtDirs.map(async (extDir) => {
      try {
        const entries = await readdir(extDir)
        for (const name of entries) {
          addWords(ids, name.replace(/-\d+\.\d+.*$/, '').toLowerCase())
        }
      } catch { /* directory missing */ }
    })
  )

  return ids
}

function isKnownApp(itemName: string, installedIds: Set<string>): boolean {
  // Normalise: strip common extensions and lowercase
  const name = itemName.toLowerCase()
    .replace(/\.plist$/, '')
    .replace(/\.prefpane$/, '')
  const compactName = name.replace(/[^a-z0-9]+/g, '')

  if (!name) return true
  if (!looksLikeAppCandidate(name)) return true

  // ── System prefix check ───────────────────────────────────────────────────
  for (const prefix of SYSTEM_PREFIXES) {
    if (name.startsWith(prefix)) return true
  }

  // ── Apple app name check (exact + word-level) ─────────────────────────────
  if (APPLE_APP_NAMES.has(name)) return true
  for (const word of name.split(/[\s.\-_]+/)) {
    if (word.length >= 5 && APPLE_APP_NAMES.has(word)) return true
  }

  // ── Common helper/agent/daemon suffix patterns ────────────────────────────
  // Sub-process executables (e.g. "com.x.helper", "com.x.updater") always belong
  // to an installed app — they are never standalone orphans.
  const HELPER_SUFFIXES = ['.helper', '.agent', '.daemon', '.launcher',
    '.updater', '.crashreporter', '.xpc', '.loginhelper']
  for (const suf of HELPER_SUFFIXES) {
    if (name.endsWith(suf)) return true
  }

  // ── Exact match against installed identifiers ─────────────────────────────
  if (installedIds.has(name)) return true
  if (compactName.length >= 5 && installedIds.has(compactName)) return true

  // ── Segment-level match for bundle-ID–style names ─────────────────────────
  // "com.google.chrome" → segments: ['google', 'chrome']
  // "B8234FKSHK.com.tapbots.Tweetbot3" → MAS prefix + real bundle ID
  if (name.includes('.')) {
    const segments = name.split('.')
    for (const seg of segments) {
      if (seg.length >= 5 && installedIds.has(seg)) return true
    }
    // Prefix/suffix match: "com.google.chrome.helper" ↔ "com.google.chrome"
    for (const id of installedIds) {
      if (id.length >= 5 && (name.startsWith(id + '.') || id.startsWith(name + '.'))) return true
    }
  }

  // ── Substring match for display-name–style folders ────────────────────────
  // "Adobe Photoshop 2024" → every 5-char-or-longer word checked
  for (const word of name.split(/[\s.\-_]+/)) {
    if (word.length >= 5 && installedIds.has(word)) return true
  }

  return false
}

export interface AppLeftover {
  path: string
  name: string
  sizeKB: number
  location: string  // e.g. "Application Support"
}

/**
 * Recursively sum the size of all files under `entryPath` using only Node.js
 * fs APIs — no child processes. This avoids macOS TCC prompts that appear when
 * external binaries (e.g. `du`) access protected directories like ~/Library/Containers,
 * because TCC grants are per-binary and Electron's grant is not inherited by spawned processes.
 *
 * A deadline short-circuits the walk so deeply nested trees don't stall the scan.
 */
async function getEntrySizeKB(entryPath: string, deadlineMs = Date.now() + 8000): Promise<number> {
  let totalBytes = 0
  async function walk(p: string): Promise<void> {
    if (Date.now() > deadlineMs) return
    try {
      const s = await stat(p)
      if (s.isDirectory()) {
        const children = await readdir(p)
        await Promise.all(children.map((c) => walk(path.join(p, c))))
      } else {
        totalBytes += s.size
      }
    } catch {
      // permission denied or entry disappeared — skip
    }
  }
  await walk(entryPath)
  return Math.round(totalBytes / 1024)
}

export async function findLeftoversInDir(
  dirPath: string,
  locationLabel: string,
  installedIds: Set<string>,
  minSizeKB: number
): Promise<AppLeftover[]> {
  const results: AppLeftover[] = []
  try {
    const entries = await readdir(dirPath, { withFileTypes: true })
    await Promise.allSettled(
      entries.map(async (entry) => {
        const name = entry.name
        if (isKnownApp(name, installedIds)) return

        const fullPath = path.join(dirPath, name)
        const sizeKB = await getEntrySizeKB(fullPath)
        if (sizeKB >= minSizeKB) {
          results.push({ path: fullPath, name, sizeKB, location: locationLabel })
        }
      })
    )
  } catch {
    // location doesn't exist or permission denied
  }
  return results
}

// ─────────────────────────────────────────────────────────────────────────────

export function registerIpcHandlers(): void {
  let startupItems: number | undefined

  // ── Scanner ──────────────────────────────────────────────────────────────

  ipcMain.on('scan-start', (event, request: string | string[] | { scanId: string; paths: string[] }) => {
    if (cancelCurrentScan) {
      cancelCurrentScan()
      cancelCurrentScan = null
    }
    const structuredRequest = request !== null && typeof request === 'object' && !Array.isArray(request) ? request : null
    const requestedScanId = structuredRequest && typeof structuredRequest.scanId === 'string' && structuredRequest.scanId
      && /^[A-Za-z0-9_-]{1,128}$/.test(structuredRequest.scanId)
      ? structuredRequest.scanId
      : randomUUID()
    const requestedPaths = structuredRequest && Array.isArray(structuredRequest.paths)
      ? structuredRequest.paths
      : Array.isArray(request) ? request : typeof request === 'string' ? [request] : []
    const platform = process.platform === 'win32' ? 'windows' : 'macos'
    const paths = collapseOverlappingPaths(
      requestedPaths
        .filter(isValidIpcPath)
        .filter((value) => platform === 'windows' ? path.win32.isAbsolute(value) : path.posix.isAbsolute(value))
        .slice(0, 64),
      platform,
    )
    const securityEnabled = getLicenseInfo().active
    completedSurvey = null
    completedProtection = null
    const home = os.homedir()
    const locks = new Set<string>()
    const scanIssues: ScanIssue[] = []
    const survey = createCacheSurvey(requestedScanId)
    currentScanId = requestedScanId
    beginForegroundScan(requestedScanId)

    const summaries: ScanSummaryV1[] = []
    const keys = paths.map(root => createHash('sha256').update(root).digest('hex'))
    let reportedRoots = -1
    const dispatcher = createBufferedEventSender<ScanEventV1>((events) => {
      if (currentScanId === requestedScanId && !event.sender.isDestroyed()) {
        const batch = compactScanBatch(requestedScanId, events)
        if (reportedRoots !== summaries.length) {
          reportedRoots = summaries.length
          batch.work = {
            keys, finished: summaries.map(root => root.entryCount),
            volumeItems: paths.length === 1 && paths[0] === '/' ? startupItems : undefined,
          }
        }
        // Cross the isolated renderer bridge once per packet. Sending a tree
        // of arrays makes Electron copy and freeze every individual row.
        event.sender.send('scan-events', JSON.stringify(batch))
      }
    }, { maxBatchSize: 512 })
    const send = (event: ScanEventV1) => {
      if (event.event === 'issue') scanIssues.push(event.issue)
      dispatcher.enqueue(event)
    }

    if (paths.length === 0) {
      send({
        protocolVersion: SCAN_PROTOCOL_VERSION,
        event: 'summary',
        scanId: requestedScanId,
        rootId: null,
        complete: false,
        cancelled: false,
        entryCount: 0,
        issueCount: 0,
        rootsCompleted: 0,
        rootsRequested: 0,
        fatalError: 'No readable scan roots were provided.',
        securityAnalysis: securityEnabled ? 'partial' : 'disabled',
        suspiciousCount: 0,
        source: 'filesystem',
        durationMs: 0,
        journalId: null,
      } satisfies ScanSummaryV1)
      dispatcher.dispose(true)
      endForegroundScan(requestedScanId)
      currentScanId = null
      return
    }

    const seenHardlinks = new Set<string>()
    const suspiciousFindings = new Map<string, SuspiciousFinding>()
    const persistenceInspection = securityEnabled
      ? inspectSuspiciousPersistence(platform, os.homedir()).catch(() => ({
          findings: [] as SuspiciousFinding[],
          complete: false,
          inaccessiblePaths: [] as string[],
        }))
      : Promise.resolve({ findings: [] as SuspiciousFinding[], complete: true, inaccessiblePaths: [] as string[] })
    const scanStarted = performance.now()

    const sendSuspiciousFinding = (finding: SuspiciousFinding, rootId: string) => {
      if (!securityEnabled) return
      const existing = suspiciousFindings.get(finding.id)
      const combinedFinding: SuspiciousFinding = existing ? {
        ...finding,
        category: existing.category === 'background-item' || finding.category === 'background-item'
          ? 'background-item'
          : 'masquerading-file',
        risk: existing.risk === 'elevated' || finding.risk === 'elevated' ? 'elevated' : 'review',
        summary: existing.category !== finding.category
          ? 'This startup item also has a filename that deserves closer review.'
          : finding.summary,
        evidence: [...existing.evidence, ...finding.evidence].filter((item, index, values) => (
          values.findIndex((candidate) => candidate.code === item.code && candidate.detail === item.detail) === index
        )),
        targetPath: finding.targetPath ?? existing.targetPath,
      } : finding
      suspiciousFindings.set(finding.id, combinedFinding)
      send({
        protocolVersion: SCAN_PROTOCOL_VERSION,
        event: 'suspicious',
        scanId: requestedScanId,
        rootId,
        finding: combinedFinding,
      } satisfies ScanSuspiciousV1)
    }

    const finishScan = async () => {
      const persistence = await persistenceInspection
      if (currentScanId !== requestedScanId) return
      for (const finding of persistence.findings) sendSuspiciousFinding(finding, 'security-persistence')

      const fatalErrors = summaries.map((item) => item.fatalError).filter((value): value is string => !!value)
      if (!summaries.some(s => s.cancelled || s.fatalError)) completedSurvey = survey
      const scanComplete = summaries.every((item) => item.complete)
      const issueCount = Math.max(scanIssues.length, summaries.reduce((n, item) => n + item.issueCount, 0))
      const lockedPaths = [...locks]
      completedProtection = scanProtection(platform, home, scanIssues, lockedPaths,
        issueCount > scanIssues.length || scanIssues.some(issue => issue.code === 'invalid-event'))
      const summary: ScanSummaryV1 = {
        protocolVersion: SCAN_PROTOCOL_VERSION,
        event: 'summary',
        scanId: requestedScanId,
        rootId: null,
        complete: scanComplete,
        cancelled: summaries.some((item) => item.cancelled),
        entryCount: summaries.reduce((total, item) => total + item.entryCount, 0),
        issueCount,
        lockedPaths,
        rootsCompleted: summaries.filter((item) => !item.fatalError).length,
        rootsRequested: paths.length,
        fatalError: fatalErrors.length === paths.length ? fatalErrors[0] : null,
        securityAnalysis: securityEnabled
          ? (persistence.complete && scanComplete ? 'complete' : 'partial')
          : 'disabled',
        suspiciousCount: suspiciousFindings.size,
        source: summaries.length > 0 && summaries.every((item) => item.source === 'index') ? 'index' : 'filesystem',
        durationMs: performance.now() - scanStarted,
        rootChanges: Object.fromEntries(paths.map((path, i) => [path, summaries[i]?.latestChange ?? 0])),
        journalId: null,
      }
      send(summary)
      // Per-folder durations overlap, so their sum is no longer elapsed time.
      if (paths.length > 1) recordLocalScanMetric('interactive', summary)
      dispatcher.dispose(true)
      scheduleScanIndexPersistence(1_500)
      cancelCurrentScan = null
      endForegroundScan(requestedScanId)
      currentScanId = null
    }

    const accounts = paths.length > 1
      ? paths.map(dir => crossRootAccounting(dir, platform, seenHardlinks)) : null
    const cancelRoots = scanRootsInOrder(
      paths, requestedScanId, platform === 'macos' && paths.length > 1 ? 2 : 1,
      (index, scanEvent) => {
        if (currentScanId !== requestedScanId) return
        if (scanEvent.event === 'entry') {
          survey.observe(scanEvent)
          if (scanEvent.locked && !isCriticalPath(scanEvent.path, platform, home)) locks.add(scanEvent.path)
          if (securityEnabled) {
            const finding = inspectMasqueradingEntry(scanEvent, platform)
            if (finding) sendSuspiciousFinding(finding, scanEvent.rootId)
          }
        }
        if (scanEvent.event !== 'summary') {
          const account = accounts?.[index]
          send(account && scanEvent.event === 'entry' ? account(scanEvent) : scanEvent)
        }
      },
      (index, summary) => {
        if (currentScanId !== requestedScanId) return
        // A failed root has no native issue. Keep it visible in the report.
        if (summary.fatalError) {
          send({
            protocolVersion: SCAN_PROTOCOL_VERSION,
            event: 'issue',
            scanId: requestedScanId,
            rootId: 'root-' + index,
            issue: { path: paths[index], code: 'scanner-error', message: summary.fatalError },
          } satisfies ScanIssueV1)
        }
        summaries.push(summary.fatalError ? { ...summary, issueCount: summary.issueCount + 1 } : summary)
      },
      () => { void finishScan() },
    )

    cancelCurrentScan = () => {
      currentScanId = null
      dispatcher.dispose()
      cancelRoots()
      endForegroundScan(requestedScanId)
      cancelCurrentScan = null
    }
  })

  ipcMain.on('scan-cancel', () => {
    if (cancelCurrentScan) cancelCurrentScan()
  })

  // ── File operations ───────────────────────────────────────────────────────

  ipcMain.handle('open-directory', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory'],
      title: 'Choose a folder to analyze'
    })
    return result.canceled ? null : result.filePaths[0]
  })

  ipcMain.handle('open-external', async (_event, url: unknown) => {
    if (!isAllowedExternalUrl(url)) throw new Error('This link type is not allowed.')
    await shell.openExternal(url)
  })

  ipcMain.handle('reveal-in-file-manager', (_event, filePath: unknown) => {
    if (!isValidIpcPath(filePath)) throw new Error('Invalid file path.')
    revealInFileManager(filePath)
  })

  ipcMain.handle('inspect-downloads', (_event, paths: unknown) => inspectDownloads(paths))

  ipcMain.handle('preview-cleanup', async (_event, paths: string[], checks: DownloadFinding[]) => {
    const result = await previewCleanup(paths, loadSettings().deleteImmediately === true)
    const validate = downloadGuard(checks, paths)
    const checkCache = cacheGuard(os.homedir(), undefined, true)
    const blocked = process.platform === 'darwin'
      ? await macRemovalProblems(result.items.filter(item => !item.problem).map(item => item.path), resolveScannerBinaryPath(), false)
      : new Map<string, string>()
    for (const item of result.items) {
      if (item.problem) continue
      const problem = removalProblem(item.path) || blocked.get(item.path)
      if (problem) {
        item.disposition = 'unavailable'
        item.problem = problem
        continue
      }
      try { await checkCache(item.path) }
      catch (error) {
        item.disposition = 'unavailable'
        item.problem = error instanceof Error ? error.message : 'Check this cache again.'
        continue
      }
      try { await validate(item.path) }
      catch {
        item.disposition = 'unavailable'
        item.problem = 'The download or the copy you’re keeping changed. Check Downloads again.'
      }
    }
    return result
  })

  ipcMain.handle('trash-entries', async (_event, paths: string[], reviewedMode: unknown, checks: DownloadFinding[]) => {
    if (!Array.isArray(paths) || paths.some(item => !validCleanupPath(item, host))) throw new Error('Invalid cleanup selection.')
    const requestedPaths = paths
    const initialProtection = completedProtection
    for (const path of paths) {
      const problem = removalProblem(path)
      if (problem) throw new Error(problem)
    }
    if (deletionInProgress) {
      const message = 'Another deletion is already in progress.'
      return {
        items: requestedPaths.map((requestedPath) => ({
          requestedPath,
          status: 'skipped',
          movedToTrash: false,
          reclaimedBytes: 0,
          movedToTrashBytes: 0,
          operations: [],
          error: message,
        })),
        requestedCount: requestedPaths.length,
        successfulCount: 0,
        failedCount: 0,
        quotaUsed: 0,
        reclaimedBytes: 0,
        movedToTrashBytes: 0,
        error: message,
      } satisfies DeleteBatchResult
    }

    deletionInProgress = true
    try {
    const premium = getLicenseInfo().active
    const settingsAtStart = loadSettings()
    checkReviewedMode(reviewedMode, settingsAtStart.deleteImmediately === true)
    const monthKey = currentMonthKey()
    const usedAtStart = settingsAtStart.deleteQuota.monthKey === monthKey ? settingsAtStart.deleteQuota.used : 0
    const checkDownload = downloadGuard(checks, requestedPaths)
    const recheckCache = cacheGuard()
    const checkCache = completedSurvey?.beforeRemove
    const result = await deleteRequestedPaths(requestedPaths, {
      deleteImmediately: settingsAtStart.deleteImmediately === true,
      beforeRemove: async path => {
        await checkCache?.(path)
        await checkDownload(path)
        await recheckCache(path)
        if (process.platform === 'darwin') {
          const problem = (await macRemovalProblems([path], resolveScannerBinaryPath(), true)).get(path)
          if (problem) throw new Error(problem)
        }
        const problem = removalProblem(path)
        if (problem || initialProtection !== completedProtection) throw new Error(problem || 'Scan changed. Review again.')
      },
      premium,
      remainingQuota: Math.max(0, FREE_DELETE_LIMIT_PER_MONTH - usedAtStart),
      onProgress: (progress) => {
        if (!_event.sender.isDestroyed()) _event.sender.send('trash-progress', progress)
      },
    })

    if (!premium && result.quotaUsed > 0) {
      const settings = loadSettings()
      const used = settings.deleteQuota.monthKey === monthKey ? settings.deleteQuota.used : 0
      patchSettings({
        deleteQuota: {
          monthKey,
          used: Math.min(FREE_DELETE_LIMIT_PER_MONTH, used + result.quotaUsed),
        }
      })
    }
    invalidateScanIndexesForPaths(
      result.items
        .filter((item) => item.status === 'moved-to-trash'
          || item.status === 'permanently-removed'
          || item.status === 'already-missing')
        .map((item) => item.requestedPath),
    )
    return result
    } finally {
      deletionInProgress = false
    }
  })

  ipcMain.handle('cache-references', async (_event, scanId: unknown) => {
    const survey = completedSurvey
    if (!survey || scanId !== survey.scanId) return null
    const result = await survey.inspect()
    return survey === completedSurvey ? result : null
  })

  ipcMain.handle('cache-activity', (_event, value: unknown) => readCacheActivity(value))

  ipcMain.handle('get-item-stats', async (_event, filePath: unknown) => {
    if (!isValidIpcPath(filePath)) return { error: 'Invalid file path.' }
    try {
      const s = await stat(filePath)
      return {
        modified: s.mtime.toISOString(),
        created: s.birthtime.toISOString(),
        sizeBytes: s.size
      }
    } catch (err) {
      return { error: String(err) }
    }
  })

  // ── App leftover detection ────────────────────────────────────────────────

  ipcMain.handle('find-app-leftovers', async () => {
    if (!leftoverScanInFlight) {
      leftoverScanInFlight = findAppLeftovers().finally(() => {
        leftoverScanInFlight = null
      })
    }
    return leftoverScanInFlight
  })

  // ── AI Analysis (Cloud or Ollama) ─────────────────────────────────────────

  function checkAnalysisAccess(mode: unknown) {
    if (!getLicenseInfo().active) throw new AnalysisInputError('A paid license is required for AI analysis.')
    const settings = loadSettings()
    if (mode !== normalizeAiMode(settings.aiMode) || settings.automaticAnalysis !== mode)
      throw new AnalysisInputError('Check your AI choice and automatic explanations in Settings.')
  }

  ipcMain.handle('analysis:run', async (event, request: AnalysisRequest): Promise<AnalysisResult> => {
    const sender = event.sender.id
    activeAnalyses.get(sender)?.abort()
    const controller = new AbortController()
    activeAnalyses.set(sender, controller)
    const timeout = setTimeout(() => controller.abort(), 90_000)
    const cancel = () => controller.abort()
    event.sender.once('destroyed', cancel)
    try {
      if (!request || (request.caution !== undefined && typeof request.caution !== 'string') ||
          !isValidIpcPath(request.path) || !path.isAbsolute(request.path) ||
          typeof request.isDir !== 'boolean' || typeof request.scanComplete !== 'boolean' ||
          normalizeNonNegativeKilobytes(request.sizeKB) === null || !validCleanupPath(request.path, host))
        throw new AnalysisInputError('Select a valid item from the scan.')
      checkAnalysisAccess(request.mode)
      const files = request.isDir && !removalProblem(request.path)
        ? await automaticExcerpts(request.path, controller.signal) : []
      controller.signal.throwIfAborted()
      const evidence = await collectEvidence(request, files)
      checkAnalysisAccess(request.mode)
      controller.signal.throwIfAborted()
      const auth = request.mode === 'cloud' ? getCloudLicenseAuthorization() : null
      if (request.mode === 'cloud' && !auth) throw new AnalysisInputError('An active Premium license is required.')
      const key = createHash('sha256').update(JSON.stringify([sender, request.mode, loadSettings().preferredOllamaModel, evidence])).digest('hex')
      const recent = answers.get(key)
      if (recent && recent.until > Date.now()) return recent.result
      const result = await explainItem(evidence, request.mode === 'cloud'
        ? { mode: 'cloud', auth: auth! }
        : { mode: 'ollama', preferred: loadSettings().preferredOllamaModel },
        (url, options) => net.fetch(url, options), controller.signal)
      controller.signal.throwIfAborted()
      const answer: AnalysisResult = { ok: true, ...result, contextFiles: files.map(file => file.name) }
      for (const [id, item] of answers) {
        if (item.until <= Date.now() || answers.size >= 48) answers.delete(id)
      }
      answers.set(key, { until: Date.now() + 5 * 60_000, result: answer })
      return answer
    } catch (error) {
      if (controller.signal.aborted) return { ok: false, error: 'AI stopped or took too long.' }
      const fallback = request?.mode === 'ollama'
        ? 'Check that you can open the item and that Ollama is running on this device.'
        : 'Check that you can open the item and that you’re online.'
      return { ok: false, error: error instanceof AnalysisInputError ? error.message : fallback }
    } finally {
      clearTimeout(timeout)
      if (!event.sender.isDestroyed()) event.sender.removeListener('destroyed', cancel)
      if (activeAnalyses.get(sender) === controller) activeAnalyses.delete(sender)
    }
  })

  ipcMain.on('analysis:cancel', event => activeAnalyses.get(event.sender.id)?.abort())

  ipcMain.handle('cloud-ai:status', () => checkCloudService((url, options) => net.fetch(url, options)))
  ipcMain.handle('get-ai-mode', () => normalizeAiMode(loadSettings().aiMode))
  ipcMain.handle('set-ai-mode', (_event, mode: unknown, enabled?: unknown) => {
    const normalizedMode = normalizeAiMode(mode)
    if (mode !== normalizedMode) throw new Error('Unknown provider')
    for (const request of activeAnalyses.values()) request.abort()
    answers.clear()
    patchSettings({ aiMode: normalizedMode, automaticAnalysis: enabled === true ? normalizedMode : null })
    return normalizedMode
  })

  // ── Settings ───────────────────────────────────────────────────────────────
  ipcMain.handle('get-settings', () => loadSettings())
  ipcMain.handle('get-platform-info', () => getPlatformMeta())
  ipcMain.handle('appearance:get', () => getPlatformAppearance(true))
  ipcMain.handle('get-home-dir', () => os.homedir())
  // Capacity is a point-in-time reading for the user's volume, independent
  // of scan targets (which can overlap or live on an external disk).
  ipcMain.handle('get-drive-space', async () => {
    try {
      const { blocks, bsize, bavail, files, ffree } = await statfs(os.homedir())
      // On a first startup-disk scan, APFS can give a rough count for the
      // system and data volumes. Warm this alongside the home screen, never
      // wait for it to start scanning, and prefer actual previous counts.
      if (host === 'macos' && !startupItems && os.homedir().startsWith('/Users/') && files > ffree) {
        void statfs('/').then(system => {
          const count = files - ffree + (system.files - system.ffree)
          if (system.files > system.ffree && Number.isSafeInteger(count)) startupItems = count
        }).catch(() => {})
      }
      const total = blocks * bsize
      const available = bavail * bsize
      if (!Number.isSafeInteger(total) || !Number.isSafeInteger(available) ||
          total <= 0 || available < 0 || available > total) return null
      return { total, available }
    } catch {
      return null
    }
  })
  ipcMain.handle('get-app-version', () => app.getVersion())
  ipcMain.handle('get-app-arch', () => process.arch)

  ipcMain.handle('save-settings', (_event, settings: unknown) => {
    const prev = loadSettings()
    const premium = getLicenseInfo().active
    // Keep runtime-managed counters from the source of truth in main process,
    // so stale renderer state can't overwrite delete quota or scan history.
    const validatedSettings = normalizeRendererSettings(settings, prev, {
      premium,
      allowedQuickFolderPresets: new Set(getPlatformMeta().quickScanOptions.map((option) => option.name)),
    })
    const mergedSettings: NerionSettings = {
      ...validatedSettings,
      aiMode: normalizeAiMode(prev.aiMode),
    }
    saveSettings(mergedSettings)
    if (mergedSettings.backgroundScan.enabled !== prev.backgroundScan.enabled ||
        mergedSettings.backgroundScan.intervalHours !== prev.backgroundScan.intervalHours ||
        mergedSettings.backgroundScan.scanTimeHour !== prev.backgroundScan.scanTimeHour) {
      if (mergedSettings.backgroundScan.enabled) scheduleBackgroundScan()
      else stopBackgroundScan()
    }
    if (mergedSettings.showMenuBarIcon !== prev.showMenuBarIcon) {
      setTrayVisibility(mergedSettings.showMenuBarIcon)
    }
    if (mergedSettings.autoUpdateEnabled && !prev.autoUpdateEnabled) {
      runAutoUpdateCheck('settings-enabled').catch(() => {})
    }
    if (!mergedSettings.localPerformanceDiagnostics && prev.localPerformanceDiagnostics) {
      clearLocalScanMetrics()
    }
    rebuildTrayMenu()
    return mergedSettings
  })

  ipcMain.handle('test-notification', () => testNotification())

  ipcMain.handle('check-for-updates', () => {
    return runAutoUpdateCheck('manual')
  })

  ipcMain.handle('install-update-now', () => {
    return installDownloadedUpdateNow()
  })

  ipcMain.handle('is-update-ready-to-install', () => {
    return isUpdateReadyToInstall()
  })

  ipcMain.handle('request-notification-permission', () => {
    if (Notification.isSupported()) {
      new Notification({
        title: 'Nerion',
        body: "Nerion will let you know when a scan finds space you could free up."
      }).show()
    }
  })

  ipcMain.handle('mark-onboarding-complete', () => {
    patchSettings({ onboardingComplete: true })
  })

  ipcMain.handle('get-login-item', () => {
    return app.getLoginItemSettings(process.platform === 'win32' ? { args: ['--hidden'] } : {}).openAtLogin
  })

  ipcMain.handle('set-login-item', (_event, enable: unknown) => {
    if (typeof enable !== 'boolean') throw new Error('Invalid startup setting.')
    app.setLoginItemSettings(process.platform === 'win32'
      ? { openAtLogin: enable, args: ['--hidden'] }
      : { openAtLogin: enable, openAsHidden: enable })
  })

  ipcMain.handle('check-full-disk-access', async () => {
    if (!supportsFullDiskAccess()) return true
    try {
      // The helper does the actual scan. Don't report access solely because
      // the Electron process can open a privacy-protected directory.
      await readdir('/Library/Application Support/com.apple.TCC')
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      return code === 'EPERM' || code === 'EACCES' ? false : null
    }
    try {
      const scanner = resolveScannerBinaryPath()
      if (!scanner) return true // The fallback runs inside this process.
      const { command, args } = nativeScannerLaunch(scanner, ['--check-scan-access'], 'interactive', process.platform)
      const result = await execFileAsync(command, args, { timeout: 4000, maxBuffer: 256 })
      const status = result.stdout.trim()
      return status === 'available' ? true : status === 'restricted' ? false : null
    } catch {
      // A helper launch error or timeout is not evidence of a missing permission.
      return null
    }
  })

  ipcMain.handle('relaunch-app', () => {
    setQuitting()
    app.relaunch()
    app.exit(0)
  })

  ipcMain.handle('get-electron-exe-path', () => {
    // Returns the path to the running executable.
    // In dev mode this points into node_modules/electron/dist/Electron.app.
    return app.getPath('exe')
  })

  ipcMain.handle('check-notification-permission', () => checkNotificationPermissionStatus())

  ipcMain.handle('check-ollama', async () => {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 3000)
      const res = await net.fetch('http://localhost:11434/api/tags', { signal: controller.signal })
      clearTimeout(timer)
      if (!res.ok) return { installed: false }
      const data = await res.json() as { models?: { name: string }[] }
      return { installed: true, hasModels: data.models?.some(isLocalModel) ?? false }
    } catch {
      return { installed: false }
    }
  })

  ipcMain.handle('get-ollama-models', async () => {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 4000)
      const res = await net.fetch('http://localhost:11434/api/tags', { signal: controller.signal })
      clearTimeout(timer)
      if (!res.ok) return { ok: false, models: [] }
      const data = await res.json() as {
        models?: Array<{ name: string; size: number; modified_at: string }>
      }
      return { ok: true, models: data.models?.filter(isLocalModel) ?? [] }
    } catch {
      return { ok: false, models: [] }
    }
  })

  ipcMain.on('pull-model', async (event, modelName: string) => {
    if (!getLicenseInfo().active) {
      if (!event.sender.isDestroyed()) event.sender.send('pull-done', { model: modelName, error: 'A paid license is required to download AI models.' })
      return
    }
    if (typeof modelName !== 'string' || !/^[A-Za-z0-9._:/-]{1,128}$/.test(modelName)) {
      if (!event.sender.isDestroyed()) event.sender.send('pull-done', { model: String(modelName), error: 'Invalid model name.' })
      return
    }
    if (pullAbort) pullAbort.abort()
    const requestSequence = ++pullRequestSequence
    const controller = new AbortController()
    pullAbort = controller

    const send = (channel: string, data: unknown) => {
      if (requestSequence === pullRequestSequence && !event.sender.isDestroyed()) event.sender.send(channel, data)
    }

    const layerProgress = new Map<string, { total: number; completed: number }>()

    try {
      const res = await net.fetch('http://localhost:11434/api/pull', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: modelName, stream: true }),
        signal: controller.signal
      })

      if (!res.ok || !res.body) {
        send('pull-done', { model: modelName, error: `Ollama returned ${res.status}` })
        return
      }

      const reader = res.body.getReader()
      const dec = new TextDecoder()
      let buf = ''
      let explicitSuccess = false

      const consumePullLine = (line: string): boolean => {
        const obj = parseOllamaPullRecord(line)
        if (!obj) return false
        if (obj.error) throw new Error(obj.error)
        if (obj.digest && obj.total) {
          layerProgress.set(obj.digest, { total: obj.total, completed: obj.completed })
        }
        const totalBytes = [...layerProgress.values()].reduce((s, v) => s + v.total, 0)
        const completedBytes = [...layerProgress.values()].reduce((s, v) => s + v.completed, 0)
        const progress = totalBytes > 0 ? Math.round((completedBytes / totalBytes) * 100) : null
        send('pull-progress', { model: modelName, progress, status: obj.status })
        return obj.status === 'success'
      }

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        buf += dec.decode(value, { stream: true })
        if (buf.length > 1_048_576) throw new Error('Ollama returned an invalid oversized response.')
        const lines = buf.split('\n')
        buf = lines.pop() ?? ''
        for (const line of lines) {
          if (consumePullLine(line)) {
            explicitSuccess = true
            break
          }
        }
        if (explicitSuccess) break
      }
      if (!explicitSuccess && buf.trim()) explicitSuccess = consumePullLine(buf)
      if (!explicitSuccess) throw new Error('The Ollama download stream ended before the model was ready.')
      send('pull-done', { model: modelName, error: null })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (!msg.includes('abort') && !msg.includes('AbortError')) {
        send('pull-done', { model: modelName, error: msg })
      }
    } finally {
      if (pullAbort === controller) pullAbort = null
    }
  })

  ipcMain.on('cancel-pull', () => {
    pullRequestSequence += 1
    if (pullAbort) { pullAbort.abort(); pullAbort = null }
  })

  // ── License ────────────────────────────────────────────────────────────────
  ipcMain.handle('license:get', () => getLicenseInfo())
  ipcMain.handle('license:activate', (_event, key: unknown) => {
    if (typeof key !== 'string' || key.length === 0 || key.length > 512) {
      return { ok: false, error: 'Enter a valid license key.' }
    }
    return activateLicense(key)
  })
  ipcMain.handle('license:deactivate', () => deactivateLicense())

  // Single-flight startup + recurring entitlement refresh service.
  startLicenseValidationService()

  ipcMain.handle('run-bg-scan', () => runBackgroundScanNow())

  ipcMain.on('update-last-scan-path', (_event, scanPath: unknown) => {
    if (isValidIpcPath(scanPath)) updateLastScanPath(scanPath)
  })

  ipcMain.on('notify-manual-scan-done', (_event, foundKB: unknown) => {
    const normalizedFoundKB = normalizeNonNegativeKilobytes(foundKB)
    if (normalizedFoundKB === null) return
    patchSettings({
      lastManualScanTime: Date.now(),
      lastManualScanFoundKB: normalizedFoundKB,
      // Reset cleaned state so tray shows "Found" for the new scan
      lastCleanedTime: null,
      lastCleanedKB: 0
    })
    rebuildTrayMenu()
  })

  ipcMain.on('notify-cleaned', (_event, cleanedKB: unknown) => {
    const normalizedCleanedKB = normalizeNonNegativeKilobytes(cleanedKB)
    if (normalizedCleanedKB === null) return
    patchSettings({ lastCleanedTime: Date.now(), lastCleanedKB: normalizedCleanedKB })
    rebuildTrayMenu()
  })
}
