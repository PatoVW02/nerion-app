import type { CacheReference, CacheReferences, CacheSignal } from '../../shared/cache-references'
import type { DiskEntry } from '../types'
import type { createProjectIndex, ProjectOwner } from './project-dependencies'
import { normalizeUiPath, pathParent } from './path'

type Index = ReturnType<typeof createProjectIndex>
interface Match {
  file: string
  owner: ProjectOwner
}
export interface CacheEvidence {
  kind: 'pinned' | 'related' | 'unmatched' | 'generated' | 'unknown'
  source?: string
  versionName?: string
  fragment?: boolean
  blocked?: string
  reason: string
  matches: Match[]
}
export interface SharedReview {
  checked: number
  coverage: 'pending' | 'missing' | 'partial' | 'checked'
  forItem: (tool: string, entry: DiskEntry) => CacheEvidence
}

const byTool: Record<string, [CacheSignal, string]> = {
  'npm & npx': ['node', 'Node projects may still use these files. Nerion couldn’t tell which packages they need.'],
  pnpm: ['pnpm', 'Projects using pnpm may share these downloads.'],
  'Swift Package Manager': ['swift', 'Swift projects may share these packages.'],
  CocoaPods: ['pods', 'A CocoaPods project may need these downloads. Nerion couldn’t tell which copies it uses.'],
  Playwright: ['playwright', 'Playwright projects may need these browsers.'],
  HyperFrames: ['hyperframes', 'HyperFrames projects may use the downloaded browser.'],
  pip: ['python', 'Python projects may reuse this package cache.'],
  Robolectric: ['robolectric', 'Android tests use Robolectric. The exact Android images needed can vary.'],
}

const unknown = (reason: string): CacheEvidence => ({ kind: 'unknown', reason, matches: [] })

export function sharedReview(index: Index, home: string | null, survey: CacheReferences | null | undefined): SharedReview {
  const verified = survey && survey.scanId === index.scanId ? survey : null
  const origins = new Map(verified?.origins?.map(o => [normalizeUiPath(o.path), o]))
  const groups = new Map<CacheSignal, CacheReference[]>()
  for (const ref of verified?.references ?? []) {
    const list = groups.get(ref.tool) ?? []
    list.push(ref)
    groups.set(ref.tool, list)
  }
  const refs = (tool: CacheSignal) => groups.get(tool) ?? []
  const workspaces = home ? ['Development', 'Developer', 'Projects', 'Code', 'src', 'repos', 'Workspace', 'Workspaces', 'Work']
    .map(folder => home + '/' + folder) : []
  const hasWorkspace = workspaces.some(index.covers)
  const partial = home && [...workspaces, home + '/Documents', home + '/Desktop']
    .some(folder => index.isPartial(normalizeUiPath(folder)))
  const coverage = survey === undefined ? 'pending' : !verified || !verified.checked || !hasWorkspace ? 'missing'
    : verified.incomplete || partial ? 'partial' : 'checked'

  function owners(declarations: CacheReference[]) {
    const seen = new Map<string, Match>()
    for (const { path } of declarations) {
      const { project } = index.resolve(path)
      const key = project.root ? project.id : pathParent(path)
      if (!seen.has(key)) seen.set(key, { owner: project, file: path })
    }
    return [...seen.values()].sort((a, b) => (b.owner.changed ?? 0) - (a.owner.changed ?? 0) || a.file.localeCompare(b.file))
  }

  function related(declarations: CacheReference[], reason: string): CacheEvidence {
    if (declarations.length) return { kind: 'related', reason, matches: owners(declarations) }
    return unknown('No matching project found. Scripts and other tools may still use these files.')
  }

  function versioned(tool: 'gradle' | 'react' | 'hermes', version: string, downloadable: boolean): CacheEvidence {
    const name = { gradle: 'Gradle', react: 'React Native', hermes: 'Hermes' }[tool]
    const list = refs(tool)
    const pinned = list.filter(r => r.version === version)
    if (pinned.length) return {
      kind: 'pinned', versionName: name + ' ' + version,
      reason: 'Project files list ' + name + ' ' + version + '. ' + (downloadable
        ? 'Keep a copy if you work offline.' : 'Rebuilding this cache may slow down your next build.'),
      matches: owners(pinned),
    }
    if (!downloadable) return related(refs('android'), 'Other Gradle builds may still use these generated files.')
    const uncertain = list.filter(r => !r.version)
    if (uncertain.length) return related(uncertain, 'The version can change or couldn’t be checked. You may still need this download.')
    // Limit negative evidence to replaceable, versioned downloads. A partial
    // scan, a missing wrapper or a project with an unknown date is not proof.
    const checked = owners(list)
    // Android library modules can be consumed from several builds. Only a
    // wrapper pins a distribution. Standalone build roots need a wrapper.
    const ecosystems = tool === 'gradle'
      ? refs('android').filter(r => /[/\\]settings\.gradle(?:\.kts)?$/.test(r.path)) : refs('react')
    const roots = new Set(checked.map(m => m.owner.root))
    const gap = owners(ecosystems).some(m => !m.owner.root || !roots.has(m.owner.root))
    if (coverage !== 'checked' || !checked.length || gap ||
        checked.some(m => !m.owner.changed || m.owner.changed * 1000 > Date.now())) {
      return unknown('Nerion couldn’t check every project or version. Check your other project folders before removing this download.')
    }
    return {
      kind: 'unmatched',
      reason: 'No ' + name + ' ' + version + ' match in ' + checked.length + ' checked ' +
        (checked.length === 1 ? 'project.' : 'projects.') + ' Check your other project folders and make sure you can get this file again.',
      matches: [],
    }
  }

  function forItem(tool: string, entry: DiskEntry): CacheEvidence {
    if (!verified) return unknown(survey === undefined ? 'Checking which projects use these files…' : 'Nerion couldn’t check which projects use these files.')
    const key = normalizeUiPath(entry.path)
    const origin = origins.get(key)
    if (origin && entry.isDir && ((tool === 'Gradle' && origin.kind === 'gradle-part') ||
        (tool === 'PyInstaller' && origin.kind === 'pyinstaller'))) {
      const source = origin.kind === 'pyinstaller'
        ? 'PyInstaller · Python ' + origin.python + ' · ' + origin.arch
        : 'Gradle Wrapper · ' + origin.version
      const files = origin.kind === 'pyinstaller'
        ? origin.binaries + ' indexed build ' + (origin.binaries === 1 ? 'library' : 'libraries') +
          (origin.libraries.length ? ' including ' + origin.libraries.slice(0, 3).join(', ') : '') + '.'
        : 'The ZIP download didn’t finish. This folder has no installed copy.'
      const blocked = !origin.changed || origin.changed !== entry.latestChange
        ? 'The cache changed during the scan. Scan again before cleaning.'
        : origin.activity === 'open' ? 'Still in use. Finish the build and scan again.'
        : origin.activity !== 'idle' ? 'Nerion couldn’t check for open files. Scan again before cleaning.' : undefined
      if (blocked) return { ...unknown(files), source, blocked, fragment: origin.kind === 'gradle-part' }
      if (origin.kind === 'gradle-part') {
        const version = versioned('gradle', origin.version, true)
        if (version.kind !== 'unmatched') return { ...version, source, fragment: true,
          reason: files + ' ' + (version.kind === 'pinned'
            ? 'A project needs this version of Gradle. Let the download finish or try it again.'
            : version.reason) }
        return { kind: 'generated', source, fragment: true, matches: [],
          reason: files + ' No matching Gradle setup or open file found. Gradle can download it again.' }
      }
      const packaging = refs('pyinstaller')
      const overlap = refs('python').filter(ref =>
        (ref.libraries ?? []).filter(name => origin.libraries.includes(name)).length >= 2)
      const links = [...packaging, ...overlap]
      if (links.length) return {
        kind: 'related', source, matches: owners(links),
        reason: files + (packaging.length
          ? ' These projects have build files that may use this cache.'
          : ' Several libraries match, but Nerion couldn’t tell which project made these files.'),
      }
      if (coverage !== 'checked') return { ...unknown(files + ' Nerion couldn’t check every project.'), source }
      return { kind: 'generated', source, matches: [], reason: files +
        ' No matching project or open file found. PyInstaller can make these copies again.' }
    }
    if (tool === 'PyInstaller') {
      if (refs('pyinstaller').length) return related(refs('pyinstaller'), 'A project has PyInstaller packaging files.')
      return unknown('Nerion couldn’t check all the files in this PyInstaller cache. Look inside before cleaning.')
    }
    if (tool === 'Gradle') {
      const dist = /^gradle-(\d+(?:\.\d+){1,3}(?:-[a-zA-Z0-9.-]+)?)-(?:bin|all)$/.exec(entry.name)
      if (dist && /\/wrapper\/dists\//.test(key)) {
        const evidence = versioned('gradle', dist[1], true)
        if (evidence.kind !== 'unmatched') return evidence
        const buckets = index.children(key)
        const complete = buckets.length && buckets.every(bucket => {
          if (!bucket.isDir) return false
          const content = index.children(bucket.path)
          const zip = entry.name + '.zip'
          return content.some(e => e.isDir && e.name === 'gradle-' + dist[1]) &&
            content.some(e => !e.isDir && e.name === zip + '.ok') &&
            content.every(e => e.isDir ? e.name === 'gradle-' + dist[1] : [zip, zip + '.ok', zip + '.lck'].includes(e.name))
        })
        return complete ? evidence : unknown('This Gradle download may be incomplete. Check for downloads in progress.')
      }
      const generated = /\/caches\/([^/]+)\/(?:transforms|generated-gradle-jars)$/.exec(key)
      if (generated) return versioned('gradle', generated[1], false)
      if (!entry.isDir && /\/jdks\//.test(key)) {
        const jdk = /jdk[_-]?(\d{1,2})u?(?=[._+-]|$)/i.exec(entry.name)
        if (!jdk) return unknown('Nerion couldn’t tell which Java version this installs.')
        return related(refs('java').filter(r => r.version === jdk[1]),
          'Projects target Java ' + jdk[1] + '. That does not confirm which installer they use.')
      }
      return related([...refs('gradle'), ...refs('android')], 'Several builds can reuse this shared Gradle cache.')
    }
    if (tool === 'Electron') {
      const version = /^electron-v(\d+\.\d+\.\d+)-darwin-/.exec(entry.name)?.[1]
      const matches = refs('electron').filter(r => version && r.version === version)
      if (matches.length) return {
        kind: 'pinned', versionName: 'Electron ' + version, reason: 'A project requests Electron ' + version + '. Keep this download for offline builds.',
        matches: owners(matches),
      }
      return related(refs('electron').filter(r => !r.version), 'Projects using Electron may need this version.')
    }
    if (tool === 'CocoaPods' && key.includes('/Pods/External/')) {
      return related([...refs('react'), ...refs('hermes'), ...refs('pods')],
        'React Native projects may need these files. Nerion couldn’t check the version.')
    }
    if (tool === 'React Native') {
      const archive = /^(hermes-ios|reactnative-(?:core|dependencies))-(\d+(?:\.\d+){1,3})-(?:debug|release)\.tar\.gz$/.exec(entry.name)
      if (archive && !entry.isDir) return versioned(archive[1] === 'hermes-ios' ? 'hermes' : 'react', archive[2], true)
      return related(refs('react'), 'React Native builds may reuse these downloads.')
    }
    if (tool === 'DotSlash') {
      const devTools = index.children(key).some(folder => folder.isDir &&
        index.children(folder.path).some(e => e.name === 'React Native DevTools.app' && e.isDir))
      if (devTools) return related(refs('react'), 'Contains React Native DevTools. React Native projects may use it.')
      return related(refs('dotslash'), 'A project lists DotSlash.')
    }
    const info = byTool[tool]
    return info ? related(refs(info[0]), info[1]) : unknown('Nerion couldn’t match this to a project. Check the tool that made these files.')
  }
  return { forItem, coverage, checked: verified?.checked ?? 0 }
}

export function activeMatches(evidence: CacheEvidence, days: number, now: number) {
  return evidence.matches.filter(m => {
    const latest = m.owner.changed
    return latest && latest <= now / 1000 && latest > now / 1000 - days * 86400
  })
}
