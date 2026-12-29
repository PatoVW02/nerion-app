import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync, linkSync, utimesSync, truncateSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = fileURLToPath(new URL('..', import.meta.url))
const binary = process.env.NERION_SCANNER_BINARY
  ?? join(projectRoot, 'native', 'scanner-rs', 'target', 'debug', process.platform === 'win32' ? 'scanner-bin.exe' : 'scanner-bin')
const fixture = mkdtempSync(join(tmpdir(), 'nerion-scanner-'))

try {
  const nested = join(fixture, 'unicode-ñ')
  mkdirSync(nested)
  // NTFS rejects control characters in file names. Unix integration still
  // verifies tab/newline round-tripping, while Windows exercises Unicode,
  // hard-link identity, and the same JSONL protocol with a legal native name.
  const unusualName = process.platform === 'win32' ? 'unusual-ñame.txt' : 'tab\tline\nname.txt'
  const unusual = join(nested, unusualName)
  const hardlink = join(nested, 'hardlink.txt')
  writeFileSync(unusual, 'scanner protocol fixture')
  linkSync(unusual, hardlink)
  if (process.platform !== 'win32') symlinkSync(unusual, join(nested, 'ignored-symlink'))

  // A recent nested source edit must win over old folder timestamps.
  const project = join(fixture, 'project')
  const src = join(project, 'src')
  mkdirSync(src, { recursive: true })
  const source = join(src, 'main.ts')
  writeFileSync(source, 'sample')
  const modified = 1700000000
  utimesSync(source, modified, modified)
  for (const folder of [src, project]) utimesSync(folder, modified - 86400, modified - 86400)

  const output = execFileSync(binary, [fixture, 'integration-scan', 'root-fixture'], { encoding: 'utf8' })
  if (process.platform === 'darwin') {
    const checked = execFileSync(binary, ['--check-cleanup', fixture, join(fixture, 'missing'), '/'], { encoding: 'utf8' })
    assert.equal(checked.trim(), 'clear\nunchecked\nprotected')
    // Span several macOS directory pages. The background profile still
    // uses the ordinary per-entry lookup and gives us an independent check.
    const wide = join(fixture, 'wide')
    mkdirSync(wide)
    for (let i = 0; i < 600; i++) writeFileSync(join(wide, 'file-' + i), i % 2 ? 'test' : '')
    const sparse = join(wide, 'sparse')
    writeFileSync(sparse, '')
    truncateSync(sparse, 32 * 1024 * 1024)
    symlinkSync(wide, join(wide, 'loop'))
    writeFileSync(join(wide, 'a\\b'), 'test')
    const readWide = profile => execFileSync(binary, [wide, 'wide', 'root', profile], { encoding: 'utf8' })
      .trim().split('\n').map(line => JSON.parse(line))
    const fast = readWide('interactive')
    const ordinary = readWide('background')
    for (const result of [fast, ordinary]) {
      const end = result.pop()
      assert.equal(end.complete, true)
      assert.equal(end.entryCount, 602)
      assert.equal(new Set(result.map(row => row.path)).size, 602)
    }
    const byPath = rows => rows.sort((a, b) => a.path.localeCompare(b.path))
    assert.deepEqual(byPath(fast), byPath(ordinary), 'paged lookup must preserve file sizes, paths and flags')

    // Exercise a real user-immutable flag only on this disposable fixture.
    execFileSync('/usr/bin/chflags', ['uchg', source])
    try {
      const locked = execFileSync(binary, [fixture, 'locked-test', 'root'], { encoding: 'utf8' })
        .trim().split('\n').map(line => JSON.parse(line)).find(event => event.path === source)
      assert.equal(locked?.locked, true)
      for (const [flag, target] of [['--check-items', source], ['--check-cleanup', project]]) {
        assert.equal(execFileSync(binary, [flag, target], { encoding: 'utf8' }).trim(), 'protected')
      }
    } finally {
      execFileSync('/usr/bin/chflags', ['nouchg', source])
    }
  }
  const events = output.trim().split('\n').map((line) => JSON.parse(line))
  const entries = events.filter((event) => event.event === 'entry')
  const summary = events.at(-1)

  assert.equal(summary.event, 'summary')
  assert.equal(summary.scanId, 'integration-scan')
  assert.equal(summary.rootId, 'root-fixture')
  assert.equal(summary.complete, true)
  assert.equal(entries.find(e => e.path === project)?.latestChange, modified, 'propagate nested source edits')
  assert.ok(summary.latestChange > 0, 'root activity is missing')
  assert.ok(entries.filter(e => e.isDir).every(e => e.latestChange > 0), 'directory activity is missing')
  assert.ok(entries.filter(e => !e.isDir).every(e => e.latestChange === undefined), 'avoid per-file activity data')
  assert.ok(entries.some((entry) => entry.path === unusual), 'native Unicode path must round-trip through JSON')
  const linkedEntries = entries.filter((entry) => entry.path === unusual || entry.path === hardlink)
  assert.equal(linkedEntries.length, 2, 'both hard-link names must be reported')
  assert.equal(linkedEntries.filter((entry) => entry.hardlinkDuplicate === true).length, 1, 'exactly one hard-link name must be deduplicated')
  assert.equal(linkedEntries.find((entry) => entry.hardlinkDuplicate === true)?.allocatedBytes, 0, 'the duplicate must not be double-counted')
  assert.equal(new Set(linkedEntries.map((entry) => `${entry.device}:${entry.inode}`)).size, 1, 'hard-link names must share one native identity')
  assert.ok(!entries.some((entry) => entry.path.endsWith('ignored-symlink')), 'symlinks must not be followed or emitted')
} finally {
  rmSync(fixture, { recursive: true, force: true })
}
