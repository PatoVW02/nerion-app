import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EXCERPT_BYTES } from '../shared/analysis'
import { automaticExcerpts, readExcerpts } from './analysis-files'

let temp: string, folder: string
async function fixture(name: string, data: string | Buffer = 'Example text') {
  const file = join(folder, name)
  await writeFile(file, data)
  return file
}

beforeEach(async () => {
  temp = await mkdtemp(join(await realpath(tmpdir()), 'nerion-preview-'))
  folder = join(temp, 'project')
  await mkdir(folder)
})
afterEach(async () => {
  await rm(temp, { recursive: true, force: true })
})

describe('automatic analysis context', () => {
  it('allows up to five UTF-8 files, truncating only at valid characters', async () => {
    const short = await fixture('package.json', '{"name":"example"}')
    const long = await fixture('README.md', 'a'.repeat(EXCERPT_BYTES - 1) + '☕')
    const chosen = [short, long, await fixture('Podfile'), await fixture('Package.swift'), await fixture('build.gradle.kts')]
    const samples = await readExcerpts(folder, chosen)
    expect(samples).toHaveLength(5)
    expect(samples[0]).toEqual({ name: 'package.json', text: '{"name":"example"}', truncated: false })
    expect(samples[1].text).toBe('a'.repeat(EXCERPT_BYTES - 1))
    expect(samples[1].truncated).toBe(true)
    await expect(readExcerpts(folder, [...chosen, await fixture('test.js')])).rejects.toThrow(/five|5/)
    await expect(readExcerpts(folder, [short, short])).rejects.toThrow()
  })

  it('rejects escapes, hard links, symlinks and linked ancestors', async () => {
    const outside = await fixture('../outside.txt')
    await symlink(outside, join(folder, 'linked.txt'))
    await symlink(temp, join(folder, 'alias'), 'junction')
    await link(outside, join(folder, 'shared.txt'))
    for (const name of ['../outside.txt', 'linked.txt', 'alias/outside.txt', 'shared.txt']) {
      await expect(readExcerpts(folder, [join(folder, name)])).rejects.toThrow()
    }
  })

  it('rejects hidden, common secret, binary, invalid UTF-8 and oversized files as a group', async () => {
    const good = await fixture('readme.md')
    const files = [
      await fixture('.env.json'), await fixture('credentials.json'), await fixture('service-account.json'),
      await fixture('config.json', '{"password":"example"}'), await fixture('source.js', 'sk-proj-pretend1234567890'),
      await fixture('sign.txt', '-----BEGIN PRIVATE KEY-----'), await fixture('binary.txt', 'a\0b'),
      await fixture('bad.txt', Buffer.from([255, 254])), await fixture('data.zip'), await fixture('large.txt', Buffer.alloc(2097153)),
    ]
    for (const file of files) await expect(readExcerpts(folder, [good, file])).rejects.toThrow()
  })

  it('chooses the best five direct project clues and skips risky or unrelated items', async () => {
    for (const name of ['personal.txt', '.env', 'notes.md', 'app.swift', 'my.json', 'readme.md', 'Cargo.toml',
      'Makefile', 'package.json', 'Podfile', 'build.gradle.kts', 'go.mod']) await fixture(name)
    await fixture('pyproject.toml', 'contact = "someone@example.com"')
    await fixture('Package.swift', 'token = "private"')
    await fixture('pom.xml', Buffer.from([0, 42]))
    await symlink(await fixture('../outside'), join(folder, 'Gemfile'))
    await link(await fixture('sibling.txt'), join(folder, 'pubspec.yaml'))
    const samples = await automaticExcerpts(folder)
    expect(samples.map(f => f.name)).toEqual(['package.json', 'Cargo.toml', 'go.mod', 'build.gradle.kts', 'Podfile'])
  })

  it('uses metadata only on hidden, linked, canceled, unrecognized and private folders', async () => {
    await fixture('diary.txt')
    await fixture('photos.json')
    expect(await automaticExcerpts(folder)).toEqual([])
    await fixture('README.md')
    await symlink(folder, join(temp, 'alias'), 'junction')
    expect(await automaticExcerpts(join(temp, 'alias'))).toEqual([])
    for (const name of ['.hidden', 'credentials']) {
      await mkdir(join(temp, name))
      await writeFile(join(temp, name, 'README.md'), 'no')
      expect(await automaticExcerpts(join(temp, name))).toEqual([])
    }
    expect(await automaticExcerpts(folder, AbortSignal.abort())).toEqual([])
  })
})
