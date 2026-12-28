import { describe, expect, it } from 'vitest'
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { createCacheSurvey, parseCacheReferences } from './cache-references'

describe('project signals for shared caches', () => {
  it('distinguishes Electron versions from unrelated Node projects', () => {
    const plain = parseCacheReferences('package.json', '{"devDependencies":{"typescript":"5.0.0"}}')
    expect(plain.some(r => r.tool === 'electron')).toBe(false)
    const electron = parseCacheReferences('package.json', '{"devDependencies":{"electron":"43.0.5"}}')
    expect(electron).toContainEqual({ tool: 'electron', path: 'package.json', version: '43.0.5' })
  })
  it('extracts Gradle pins from wrapper URLs without disclosing URLs or credentials', () => {
    const refs = parseCacheReferences('gradle-wrapper.properties',
      'distributionUrl=https\\://internal.example/gradle-8.11.1-bin.zip?token=private')
    expect(refs).toEqual([{ tool: 'gradle', version: '8.11.1', path: 'gradle-wrapper.properties' }])
    const unclear = parseCacheReferences('gradle-wrapper.properties', 'distributionUrl=custom.zip')
    expect(unclear[0].version).toBeUndefined()
  })
  it('extracts native lock versions, package ranges and build tool declarations without running scripts', () => {
    const pods = parseCacheReferences('Podfile.lock',
      'PODS:\n  - React-Core (0.88.1)\n  - hermes-engine (260318099.0.5)\n    - React-Core (= 0.88.1)\n')
    expect(pods.map(r => r.version)).toEqual([undefined, '0.88.1', '260318099.0.5'])
    const node = parseCacheReferences('package.json', JSON.stringify({
      packageManager: 'pnpm@9', scripts: { build: 'private command' },
      dependencies: { 'react-native': '^0.88.0' }, devDependencies: { '@playwright/test': 'latest' },
    }))
    expect(node.map(r => r.tool)).toEqual(['node', 'pnpm', 'react', 'playwright'])
    expect(node.find(r => r.tool === 'react')?.version).toBeUndefined()
    expect(JSON.stringify(node)).not.toContain('private')
    const build = parseCacheReferences('build.gradle.kts',
      'sourceCompatibility = JavaVersion.VERSION_17\ntestImplementation(libs.robolectric)')
    expect(build.map(r => r.tool)).toEqual(['android', 'robolectric', 'java'])
    expect(parseCacheReferences('pyproject.toml', 'dependencies=["PyInstaller"]')[1].tool).toBe('pyinstaller')
  })
  it('recognizes build recipes and library overlap without returning commands or comments', () => {
    const data = parseCacheReferences('requirements-package.txt', '# pyinstaller\npolars>=1\nonnxruntime==1\nnumpy\n')
    expect(data).toEqual([{ tool: 'python', path: 'requirements-package.txt', libraries: ['Polars', 'ONNX Runtime'] }])
    expect(parseCacheReferences('build.sh', 'python -m PyInstaller secret.spec')).toEqual([{ path: 'build.sh', tool: 'pyinstaller', version: undefined }])
    expect(parseCacheReferences('Makefile', '# pyinstaller')).toEqual([])
    expect(parseCacheReferences('package.json', '{"scripts":{"build":"pyinstaller example.spec"}}').map(r => r.tool))
      .toContain('pyinstaller')
  })
  it('reads only observed project metadata once, ignoring installed copies, dotfolders and unrelated files', async () => {
    const home = await mkdtemp(join(await realpath(tmpdir()), 'nerion-ref-'))
    try {
      const root = join(home, 'Development', 'Example')
      await mkdir(root, { recursive: true })
      const file = join(root, 'package.json')
      await writeFile(file, '{"dependencies":{"react-native":"0.88.0"}}')
      const survey = createCacheSurvey('a', home)
      for (const path of [file, file, join(home, 'Downloads', 'Example', 'package.json'),
        ...['node_modules/pkg/package.json', '.git/package.json', 'src/app.js', '.env', 'build/package.json'].map(p => join(root, p))]) {
        survey.observe({ name: basename(path), path, isDir: false })
      }
      const result = await survey.inspect()
      expect(result).toMatchObject({ checked: 1, incomplete: false })
      expect(result.references[1]).toMatchObject({ tool: 'react', version: '0.88.0' })
      expect(await survey.inspect()).toBe(result)
    } finally { await rm(home, { recursive: true, force: true }) }
  })
  it('fails closed on symlinks, unreadable, oversize or malformed manifests and the survey cap', async () => {
    const home = await mkdtemp(join(await realpath(tmpdir()), 'nerion-ref-'))
    try {
      const root = join(home, 'Development', 'Demo')
      await mkdir(root, { recursive: true })
      await writeFile(join(root, 'target'), '{}')
      await symlink(join(root, 'target'), join(root, 'package.json'))
      await writeFile(join(root, 'Podfile.lock'), 'x'.repeat(512 * 1024 + 1))
      const survey = createCacheSurvey('one', home)
      for (const name of ['package.json', 'Podfile.lock', 'gradle-wrapper.properties']) {
        survey.observe({ name, path: join(root, name), isDir: false })
      }
      expect(await survey.inspect()).toMatchObject({ checked: 0, incomplete: true, references: [] })
      expect(() => parseCacheReferences('package.json', '{')).toThrow()
      const many = createCacheSurvey('two', home)
      for (let i = 0; i < 513; i++) many.observe({ name: 'Podfile', path: join(root, String(i), 'Podfile'), isDir: false })
      expect(await many.inspect()).toMatchObject({ checked: 512, incomplete: true })
    } finally { await rm(home, { recursive: true, force: true }) }
  })
})
