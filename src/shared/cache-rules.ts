import type { CacheApp } from './cache-activity'

// The path must be relative to the user's actual macOS Caches directory.
// Package identities come from the cache layout, never a user-supplied name.
export function prebuiltPod(relative: string) {
  const match = /^CocoaPods\/Pods\/External\/(React-Core-prebuilt|ReactNativeDependencies|hermes-engine)\/([a-f0-9]{32}-[a-f0-9]{5})$/.exec(relative)
  if (!match) return null
  const [, name, key] = match
  const directories = name === 'React-Core-prebuilt' ? ['Headers', 'React.xcframework']
    : name === 'ReactNativeDependencies' ? ['framework', 'Headers'] : ['destroot']
  return { name, key, directories, spec: 'CocoaPods/Pods/Specs/External/' + name + '/' + key + '.podspec.json' }
}

export function matchesPrebuilt(pod: NonNullable<ReturnType<typeof prebuiltPod>>,
  items: readonly { name: string; isDir: boolean }[]) {
  return pod.directories.every(name => items.some(item => item.name === name && item.isDir)) &&
    items.every(item => item.isDir ? pod.directories.includes(item.name)
      : item.name === '.DS_Store' || (pod.name === 'hermes-engine' && item.name === 'LICENSE'))
}

export function isElectronArchive(relative: string) {
  return /^electron\/[0-9a-f]{64}\/electron-v\d+\.\d+\.\d+-darwin-(arm64|x64|universal)\.zip$/.test(relative)
}

export function webCacheOwner(relative: string): CacheApp | undefined {
  if (/^Google\/Chrome\/(Default|Profile \d+)\/(Cache|Code Cache)$/.test(relative)) return 'Google Chrome'
  if (/^Codex\/Default\/(Partitions\/codex-browser-app\/)?(Cache|Code Cache)$/.test(relative)) return 'Codex'
  if (/^Spark Desktop\/(Cache|Code Cache)$/.test(relative)) return 'Spark Desktop'
  if (/^Code\/(Cache|Code Cache)$/.test(relative)) return 'Visual Studio Code'
  if (/^pgAdmin 4\/(Cache|Code Cache)$/.test(relative)) return 'pgAdmin 4'
  return undefined
}

export function verifiedWebLayout(name: string, items: readonly { name: string; isDir: boolean }[]) {
  const expected = name === 'Cache' ? ['Cache_Data', 'No_Vary_Search'] : ['js', 'wasm']
  return items.some(e => e.isDir && expected.includes(e.name)) &&
    items.every(e => e.isDir ? expected.includes(e.name) : e.name === '.DS_Store')
}
