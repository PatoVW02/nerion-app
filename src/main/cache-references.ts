import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { basename, relative, sep } from 'node:path'
import { homedir } from 'node:os'
import { createOriginChecks } from './cache-origins'
import type { CacheReference, CacheReferences, CacheSignal } from '../shared/cache-references'
import type { ScanEntryV1 } from '../shared/contracts'

const gradleFiles = new Set(['build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts', 'libs.versions.toml'])
const markers = new Map<string, CacheSignal>([
  ['Package.swift', 'swift'], ['Package.resolved', 'swift'], ['Podfile', 'pods'],
  ['pnpm-lock.yaml', 'pnpm'], ['package-lock.json', 'node'], ['yarn.lock', 'node'],
])
const buildRecipes = new Set(['Makefile', 'justfile', 'build.sh', 'package.sh', 'build_mac.sh', 'build-mac.sh'])
const manifests = new Set([...gradleFiles, ...markers.keys(), ...buildRecipes, 'package.json', 'gradle-wrapper.properties',
  'Podfile.lock', 'requirements.txt', 'requirements-dev.txt', 'Pipfile', 'pyproject.toml', 'setup.cfg'])
const workRoots = new Set(['development', 'developer', 'projects', 'code', 'src', 'repos', 'workspace',
  'workspaces', 'work', 'documents', 'desktop'])
const excluded = /^(?:\.|node_modules$|pods$|vendor$|venv$|build$|dist$|out$|deriveddata$|sourcepackages$|site-packages$|dist-packages$)|\.(?:app|framework|bundle|xcarchive)$/i
const pythonLibraries: Record<string, string> = {
  polars: 'Polars', onnxruntime: 'ONNX Runtime', 'onnxruntime-gpu': 'ONNX Runtime',
  xgboost: 'XGBoost', 'scikit-learn': 'scikit-learn', tensorflow: 'TensorFlow', torch: 'PyTorch',
}
const maxFiles = 512
const maxBytes = 12 * 1024 * 1024
const perFile = 512 * 1024
const version = /^[0-9]+(?:\.[0-9]+){1,4}(?:-[a-zA-Z0-9.-]+)?$/

function supportedFile(file: string, home: string) {
  if (!file.startsWith(home + sep)) return false
  const parts = relative(home, file).split(sep)
  return parts.length >= 3 && workRoots.has(parts[0].toLowerCase()) &&
    !parts.slice(1, -1).some(part => excluded.test(part))
}

// Read declarations, never execute build scripts, resolve packages or run Git.
export function parseCacheReferences(file: string, text: string): CacheReference[] {
  const name = basename(file)
  const refs: CacheReference[] = []
  const add = (tool: CacheSignal, value?: string) => {
    const v = value && value.length <= 64 && (tool === 'java' ? /^\d{1,2}$/ : version).test(value) ? value : undefined
    if (!refs.some(r => r.tool === tool && r.version === v)) refs.push({ path: file, tool, version: v })
  }
  const packaging = /(?:^|[\s/'"=])(?:pyinstaller|PyInstaller)(?:\s|$|[<>=!~\[\]'";@])/im
  const marker = markers.get(name)
  if (marker) add(marker)
  else if (name === 'gradle-wrapper.properties') {
    const values = [...text.matchAll(/^[ \t]*distributionUrl[ \t]*[=:][ \t]*([^\r\n]+)/gm)]
    const v = values.length === 1 && /\/gradle-([\w.-]+)-(?:bin|all)\.zip(?:[?#]\S*)?\s*$/.exec(values[0][1])
    add('gradle', v ? v[1] : undefined)
  } else if (gradleFiles.has(name)) {
    add('android')
    if (/\brobolectric\b/i.test(text)) add('robolectric')
    for (const m of text.matchAll(/(?:JavaVersion\.VERSION_|JavaLanguageVersion\.of\(\s*|jvmToolchain\(\s*|jvmTarget\s*=\s*["'])(\d{1,2})\b/g)) {
      add('java', m[1])
    }
  } else if (name === 'Podfile.lock') {
    add('pods')
    for (const m of text.matchAll(/^[ \t]*- (React-Core|React|hermes-engine) \(([^)\r\n]+)\)/gm)) {
      add(m[1] === 'hermes-engine' ? 'hermes' : 'react', m[2].replace(/^=\s*/, ''))
    }
    if (/\bReact-Core\b/.test(text) && !refs.some(r => r.tool === 'react')) add('react')
  } else if (name === 'package.json') {
    const pkg = JSON.parse(text)
    if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) throw Error('Invalid package manifest')
    add('node')
    if (pkg.scripts && typeof pkg.scripts === 'object' &&
        Object.values(pkg.scripts).some(command => typeof command === 'string' && packaging.test(command))) add('pyinstaller')
    if (typeof pkg.packageManager === 'string' && pkg.packageManager.startsWith('pnpm@')) add('pnpm')
    for (const deps of [pkg.dependencies, pkg.devDependencies, pkg.optionalDependencies, pkg.peerDependencies]) {
      if (!deps || typeof deps !== 'object') continue
      for (const [dep, spec] of Object.entries(deps)) {
        if (dep === 'electron') add('electron', typeof spec === 'string' ? spec : undefined)
        if (dep === 'react-native') add('react', typeof spec === 'string' ? spec : undefined)
        if (/^(?:@playwright\/test|playwright(?:-core)?)$/.test(dep)) add('playwright')
        if (/^(?:@hyperframes\/|hyperframes$)/.test(dep)) add('hyperframes')
        if (dep === 'dotslash') add('dotslash')
      }
    }
  } else if (buildRecipes.has(name)) {
    if (packaging.test(text.replace(/^[ \t]*#.*$/gm, ''))) add('pyinstaller')
  } else if (name.endsWith('.spec')) {
    if (/\b(?:PyInstaller|Analysis\s*\(|PYZ\s*\()/i.test(text)) add('pyinstaller')
  } else {
    const declarations = text.replace(/^[ \t]*#.*$/gm, '')
    const libraries = new Set<string>()
    for (const match of declarations.matchAll(/\b(polars|onnxruntime(?:-gpu)?|xgboost|scikit-learn|tensorflow|torch)\b/gi)) {
      libraries.add(pythonLibraries[match[1].toLowerCase()])
    }
    refs.push({ path: file, tool: 'python', libraries: [...libraries] })
    if (packaging.test(declarations)) add('pyinstaller')
  }
  return refs
}

async function readBounded(file: string, reserve: (n: number) => boolean) {
  if (await realpath(file) !== file) throw Error('Not a direct file')
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > perFile || !reserve(stat.size)) throw Error('Unavailable manifest')
    const buffer = Buffer.alloc(stat.size + 1)
    let offset = 0
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    if (offset !== stat.size || (await handle.stat()).mtimeMs !== stat.mtimeMs) throw Error('Manifest changed')
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, offset))
  } finally {
    await handle.close()
  }
}

// Tied to the foreground scan. IPC accepts just its ID, never a renderer-supplied
// filesystem path. Opening Smart Clean inspects the small list once per scan.
export function createCacheSurvey(scanId: string, home = homedir()) {
  const origins = createOriginChecks(home)
  const files = new Set<string>()
  const builds = new Set<string>()
  let limited = false
  let result: Promise<CacheReferences> | undefined
  function observe(entry: Pick<ScanEntryV1, 'name' | 'path' | 'isDir'>) {
    origins.observe(entry)
    if (entry.isDir) return
    if (entry.name === 'Analysis-00.toc' && entry.path.startsWith(home + sep)) {
      // Only use the path of a generated PyInstaller table. Never read a build script or TOC here.
      const root = entry.path.replace(/[/\\]build[/\\][^/\\]+[/\\]Analysis-00\.toc$/, '')
      if (root !== entry.path && supportedFile(root + sep + 'build', home)) {
        if (builds.size < 64 && files.size + builds.size < maxFiles) builds.add(entry.path)
        else limited = true
      }
      return
    }
    if (!manifests.has(entry.name) && !entry.name.endsWith('.spec') &&
        !/^requirements(?:[-_.][\w-]+)?\.(?:txt|in)$/.test(entry.name)) return
    if (entry.name !== basename(entry.path) || !supportedFile(entry.path, home)) return
    if (files.size + builds.size >= maxFiles) limited = true
    else files.add(entry.path)
  }
  async function inspect(): Promise<CacheReferences> {
    const queue = [...files]
    const references: CacheReference[] = [...builds].map(path => ({ path, tool: 'pyinstaller' }))
    let checked = 0, remaining = maxBytes, incomplete = limited
    const reserve = (n: number) => (remaining -= n) >= 0
    async function worker() {
      while (queue.length) {
        const path = queue.pop()!
        try {
          const text = markers.has(basename(path)) ? '' : await readBounded(path, reserve)
          references.push(...parseCacheReferences(path, text))
          checked++
        } catch { incomplete = true }
      }
    }
    await Promise.all([worker(), worker()])
    return { scanId, checked: checked + builds.size, incomplete, references, origins: await origins.inspect() }
  }
  return { scanId, observe, beforeRemove: origins.beforeRemove, inspect: () => result ??= inspect() }
}
