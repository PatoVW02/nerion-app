import { expect, it, vi } from 'vitest'
import { macRemovalProblems, validCleanupPath } from './removal-guard'

it('requires absolute canonical cleanup requests', () => {
  for (const path of ['.', '/tmp/../dev', '/Users//Shared', 'invalid\0', '/Users/home/', '/Users/\ufffd']) {
    expect(validCleanupPath(path, 'macos')).toBe(false)
  }
  expect(validCleanupPath('C:\\temp\\..\\Windows', 'windows')).toBe(false)
  expect(validCleanupPath('/Users/me/Documents/example', 'macos')).toBe(true)
})

it('refuses missing, failed, truncated or protected native checks in review and cleanup', async () => {
  const paths = ['/a', '/b', '/c']
  expect((await macRemovalProblems(paths, null, false)).size).toBe(3)
  for (const run of [async () => 'clear\n', async () => { throw new Error('timeout') }]) {
    expect((await macRemovalProblems(paths, 'scanner', true, run)).size).toBe(3)
  }
  const run = vi.fn(async () => 'clear\nprotected\nunchecked\n')
  for (const recursive of [false, true]) {
    const blocked = await macRemovalProblems(paths, 'scanner', recursive, run)
    expect([...blocked.keys()]).toEqual(['/b', '/c'])
    expect(run).toHaveBeenCalledWith('scanner', [recursive ? '--check-cleanup' : '--check-items', ...paths])
  }
})
