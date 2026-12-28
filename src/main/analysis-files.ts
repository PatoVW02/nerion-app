import { constants } from 'node:fs'
import { lstat, open, realpath, opendir } from 'node:fs/promises'
import * as path from 'node:path'
import { TextDecoder } from 'node:util'
import { EXCERPT_BYTES, MAX_ANALYSIS_FILES, type Excerpt } from '../shared/analysis'

const textFile = /^(readme|makefile|dockerfile|podfile|gemfile|cargo\.lock|yarn\.lock|go\.mod|cachedir\.tag|package\.resolved|pubspec\.lock)$|\.(txt|md|rst|json|jsonc|yml|yaml|toml|xml|gradle|kt|kts|java|swift|m|mm|c|h|cpp|hpp|rs|go|py|rb|js|jsx|ts|tsx|mjs|cjs|css|html|dart|sh)$/i
const sensitiveName = /(?:^|[\\/])(?:\.env|\.git|\.ssh|\.aws|\.gnupg|\.kube|keychains?)(?:[\\/.]|$)|secret|password|passwd|private[-_ ]?key|credentials?|token|cookies?|api[-_ ]?key|auth\.json|service[-_ ]?account|id_rsa|id_ed25519|google-services\.json/i
const credential = /-----BEGIN [A-Z ]*PRIVATE KEY|(?:bearer\s+|sk-(?:proj-)?|gh[pousr]_|github_pat_|AKIA|eyJ|xox[baprs]-)[a-z0-9_.-]{8,}|(?:password|passwd|secret|api[_-]?key|private[_-]?key|access[_-]?key|token|authorization|database_url)["']?\s*[:=]\s*\S|:\/\/[^/\s]+:[^/\s]+@/i
const unsafeText = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/

export class AnalysisInputError extends Error {}

export async function folderForPreview(folder: string): Promise<string> {
  if (!path.isAbsolute(folder) || sensitiveName.test(folder) || !(await lstat(folder)).isDirectory()) {
    throw new AnalysisInputError('Select a regular project folder to add files.')
  }
  return realpath(folder)
}

// Paths stay in the main process. Recheck the opened file against the directory entry.
export async function readExcerpts(folder: string, selected: string[]): Promise<Excerpt[]> {
  if (!selected.length || selected.length > MAX_ANALYSIS_FILES || new Set(selected).size !== selected.length)
    throw new AnalysisInputError(`Select between one and ${MAX_ANALYSIS_FILES} different files.`)
  const root = await folderForPreview(folder)
  const files: Excerpt[] = []
  for (const candidate of selected) {
    const rel = path.relative(root, candidate)
    const parts = rel.split(path.sep)
    const name = path.basename(candidate)
    if (!path.isAbsolute(candidate) || path.isAbsolute(rel) || !rel || parts.some(part => part.startsWith('.') || part.includes(':')) ||
        !textFile.test(name) || unsafeText.test(rel) || sensitiveName.test(rel) || credential.test(rel))
      throw new AnalysisInputError('Choose non-sensitive text, source or manifest files inside this folder. Hidden files are excluded.')

    let current = root
    for (const segment of parts.slice(0, -1)) {
      current = path.join(current, segment)
      if (!(await lstat(current)).isDirectory()) throw new AnalysisInputError('Linked folders are excluded.')
    }
    const before = await lstat(candidate)
    if (!before.isFile() || before.nlink !== 1 || before.size > 2 * 1024 * 1024 ||
        path.relative(root, await realpath(candidate)) !== rel)
      throw new AnalysisInputError('Choose regular files up to 2 MB each. Links are excluded.')

    const file = await open(candidate, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try {
      const info = await file.stat()
      if (info.dev !== before.dev || info.ino !== before.ino || !info.isFile() || info.nlink !== 1 ||
          info.size !== before.size || path.relative(root, await realpath(candidate)) !== rel)
        throw new AnalysisInputError('A selected file changed. Choose the files again.')
      const buffer = Buffer.alloc(EXCERPT_BYTES)
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
      const truncated = info.size > bytesRead
      const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead), { stream: truncated })
      if (!text.trim() || unsafeText.test(text) || credential.test(text))
        throw new AnalysisInputError('The selection contains empty, binary or potentially sensitive text. Choose different files.')
      files.push({ name, text, truncated })
    } finally {
      await file.close()
    }
  }
  return files
}

// Fixed priority is independent of directory enumeration order. A folder of
// documents, downloads, arbitrary source code or photos is metadata-only.
const priority = [
  'package.json', 'cargo.toml', 'pyproject.toml', 'package.swift', 'go.mod',
  'pom.xml', 'pubspec.yaml', 'build.gradle.kts', 'build.gradle', 'podfile',
  'gemfile', 'cachedir.tag', 'manifest.json', 'readme.md', 'readme.rst', 'readme.txt', 'readme',
  'requirements.txt', 'cmakelists.txt', 'dockerfile', 'makefile', 'tsconfig.json',
  'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'cargo.lock', 'package.resolved', 'pubspec.lock',
]
const avoidSharing = /[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:[a-z0-9_+-]{32,})|(?:^|\s)(?:ssh-|Basic\s+\S+|\/Users\/|\/home\/)|(?:token|secret|password|access.key|api.key|authorization|credentials?|_auth|client.id|session.id|private.key)\b|https?:\/\/\S*[?@]/i

export async function automaticExcerpts(folder: string, signal?: AbortSignal): Promise<Excerpt[]> {
  const files: Excerpt[] = []
  if (path.resolve(folder) !== folder || folder.split(path.sep).some(part => part.startsWith('.')) ||
      sensitiveName.test(folder) || credential.test(folder)) return files
  try {
    const root = await folderForPreview(folder)
    if (path.relative(folder, root) !== '') return []
    const candidates = new Map<number, string>()
    let count = 0
    for await (const item of await opendir(root)) {
      if (signal?.aborted || ++count > 256) break
      if (!item.isFile()) continue
      const rank = priority.indexOf(item.name.toLowerCase())
      if (rank >= 0 && !candidates.has(rank)) candidates.set(rank, item.name)
    }
    for (const [, name] of [...candidates].sort(([a], [b]) => a - b)) {
      if (files.length >= MAX_ANALYSIS_FILES || signal?.aborted) break
      try {
        const [excerpt] = await readExcerpts(root, [path.join(root, name)])
        if (!avoidSharing.test(excerpt.text)) files.push(excerpt)
      } catch { /* Changed, unavailable or sensitive. Try another eligible file. */ }
    }
  } catch { /* Locations without readable context still get a metadata explanation. */ }
  return files
}
