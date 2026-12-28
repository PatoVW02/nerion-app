import { execFile } from 'node:child_process'
import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, join, posix, win32 } from 'node:path'
import { promisify } from 'node:util'
import type { AppPlatform } from '../shared/platform'
import { isContentOnlyProtectedRoot, isCriticalPath } from '../shared/policy'
import { pathComparisonKey } from '../shared/path-utils'
import { isValidIpcPath } from './runtime-policy'

export class ProtectedTarget extends Error {}

export function validCleanupPath(input: unknown, platform: AppPlatform): input is string {
  if (!isValidIpcPath(input)) return false
  const paths = platform === 'windows' ? win32 : posix
  const value = platform === 'windows' ? input.replace(/\//g, '\\') : input
  return paths.isAbsolute(value) && paths.normalize(value) === value &&
    (value === paths.parse(value).root || !value.endsWith(paths.sep)) && !value.includes('\ufffd')
}

export async function inspectRemovalTarget(target: string, platform: AppPlatform, home: string, contents = false) {
  const allowed = (path: string) => contents ? isContentOnlyProtectedRoot(path, platform, home) : !isCriticalPath(path, platform, home)
  if (!validCleanupPath(target, platform) || !allowed(target)) throw new ProtectedTarget('Protected location')
  const info = await lstat(target)
  if (contents && !info.isDirectory()) throw new ProtectedTarget('Protected folder changed')
  if (!info.isSymbolicLink() && !info.isDirectory() && !info.isFile()) throw new ProtectedTarget('Special system file')
  // A link itself can be removed, but never follow a linked ancestor, even
  // when the selected leaf happens to be a link too.
  const parent = dirname(target)
  const resolved = info.isSymbolicLink() ? join(await realpath(parent), basename(target)) : await realpath(target)
  if (pathComparisonKey(resolved, platform) !== pathComparisonKey(target, platform) || !allowed(resolved)) {
    throw new ProtectedTarget('Location changed or crosses a link')
  }
  if ((await lstat(parent)).dev !== info.dev) throw new ProtectedTarget('This folder is a separate drive')
  return info
}

const run = promisify(execFile)
export async function macRemovalProblems(paths: string[], binary: string | null, recursive: boolean,
  execute = async (file: string, args: string[]) => (await run(file, args, { timeout: recursive ? 60_000 : 10_000 })).stdout,
) {
  const problems = new Map<string, string>()
  for (let index = 0; index < paths.length; index += 64) {
    const batch = paths.slice(index, index + 64)
    let results: string[] = []
    if (binary) {
      try {
        const output = await execute(binary, [recursive ? '--check-cleanup' : '--check-items', ...batch])
        results = output.trim().split('\n')
      } catch { /* An incomplete check must never authorize removal. */ }
    }
    batch.forEach((path, i) => {
      const result = results.length === batch.length ? results[i] : null
      if (result !== 'clear') problems.set(path, result === 'protected'
        ? 'Locked by macOS or contains a protected item'
        : 'Nerion couldn’t check whether macOS protects this item. Scan again or update Nerion.')
    })
  }
  return problems
}
