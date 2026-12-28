import { isElectronArchive, prebuiltPod } from './cache-rules'
import { detectRuntimePlatform, type AppPlatform } from './platform'
import { isCriticalPath, normalizePathForPlatform } from './policy'

export type StorageKind = 'build' | 'download' | 'app' | 'keep' | 'review' | 'dependency'
export interface StorageGuide {
  kind: StorageKind
  title: string
  impact: string
}

export const cautions = {
  symbols: 'app builds or files needed to read crash reports',
  credentials: 'sign-in files, keys or project history',
  project: 'project files or data from a test device',
  database: 'a database or disk image',
}
export type Caution = keyof typeof cautions

export function withCaution(guide: StorageGuide | null, caution?: Caution): StorageGuide | null {
  if (!caution || !Object.prototype.hasOwnProperty.call(cautions, caution)) return guide
  return {
    kind: 'keep', title: guide?.title ?? 'Different kinds of files',
    impact: `Nerion found ${cautions[caution]} inside. Smart Clean skips this folder. Open it to check each item.`,
  }
}

export const storageLabels: Record<StorageKind, string> = {
  build: 'Can be rebuilt',
  download: 'May need a download',
  app: 'Close the app first',
  keep: 'Keep',
  dependency: 'Package used by a project',
  review: 'Check what’s inside',
}

export const isCacheGuide = (g: StorageGuide) => g.kind === 'build' || g.kind === 'download' || g.kind === 'app'

const build = (title: string): StorageGuide => ({
  kind: 'build', title, impact: 'Your tools can make these files again. Wait for builds to finish. The next build may take longer.',
})
const download = (title: string): StorageGuide => ({
  kind: 'download', title, impact: 'Keep these files to work offline. You may need internet access and a sign-in to download them again.',
})
const keep = (title: string, impact: string): StorageGuide => ({ kind: 'keep', title, impact })
const review = (title: string, impact: string): StorageGuide => ({ kind: 'review', title, impact })

// Match the whole location, not a generic last segment such as "build" or "Cache".
// Only exact cache boundaries are offered in Smart Clean. The AI cannot add new ones.
export function storageGuide(
  itemPath: string, isDir: boolean, home: string | null, platform: AppPlatform = detectRuntimePlatform(),
): StorageGuide | null {
  const normalize = (s: string) => {
    const normalized = normalizePathForPlatform(s, platform)
    return platform === 'windows' ? normalized.replace(/\\/g, '/').toLowerCase() : normalized
  }
  const p = normalize(itemPath)
  const base = home ? normalize(home) : ''
  const rel = base && p.startsWith(base + '/') ? p.slice(base.length + 1) : ''
  if (/(^|\/)(\.ssh|\.aws|\.gnupg|\.secrets|\.git|\.env(?:\..*)?|\.npmrc|\.netrc|\.pypirc)(\/|$)|\.(pem|p12|key|jks|keystore|mobileprovision|pfx)$/i.test(p))
    return keep('Project history, keys or sign-in files', 'Removing these files could erase project history, remove signing keys or lock you out of a service.')
  if (/\.(xcarchive|dsym)(\/|$)|\.(ipa|aab|apk)$|\/[^/]*symbols[^/]*\.(zip|tgz|tar\.gz)$|\/Xcode\/Archives(\/|$)/i.test(p))
    return keep('App builds and crash report files', 'Keep this build and the files that help you read its crash reports. Files from a newer build may not work.')
  if (/\/XcodeDistPipeline\.[^/]+(\/|$)/i.test(p))
    return keep('Xcode files prepared for upload', 'Wait for uploads to finish. Keep the app (.ipa) and the matching files for reading crash reports (.dSYM).')
  if (/(^|\/)(CoreSimulator\/Devices|\.android\/avd)(\/|$)|\.avd(\/|$)/i.test(p))
    return keep('Test device data', 'Removing this can erase test apps, accounts, media and saved progress. Manage test devices in Xcode or Android Studio.')
  if (/\/(ndk|system-images|sdk\/platforms|sdk\/build-tools|coresimulator|developer\/commandlinetools|android-commandlinetools)(\/|$)/i.test(p))
    return keep('Developer tools or simulators', 'Your project may need this version. Check its build settings before you remove it in the app that installed it.')
  if (!isDir && /\/(?:Intermediates\.noindex|ios\/build)\/XCBuildData\/build\.db$/.test(p))
    return review('Xcode build database', 'Xcode uses this to track builds. Let Xcode manage it along with the other build files.')
  if (/\.(sqlite[0-9]?|db|sqlite-wal|sqlite-shm|realm|qcow2)$|\/(postgresql(@\d+)?|mongodb)\/(data|base|pg_wal)(\/|$)/i.test(p))
    return keep('Saved data', 'This could be your only copy of a database or disk image. Make sure you can restore it from a backup.')
  if (isCriticalPath(itemPath, platform, home))
    return keep('Protected location', 'Nerion keeps this location locked. Open the folder to see which items you can review.')
  if (!isDir && /^\.gradle\/jdks\/[^/]+\.(tar\.gz|zip)$/i.test(rel)) return download('Gradle JDK installer')
  if (!isDir && /^Library\/Caches\/ReactNative\/(hermes-ios|reactnative-(core|dependencies))-[\w.-]+\.tar\.gz$/.test(rel))
    return download('React Native download')
  if (rel.startsWith('Library/Caches/')) {
    const relative = rel.slice('Library/Caches/'.length)
    if (!isDir && isElectronArchive(relative)) return download('Electron installer download')
    const pod = isDir && prebuiltPod(relative)
    if (pod) return download('CocoaPods · ' + pod.name)
    if (/^(Spark Desktop|com\.readdle\.SparkDesktop\.helper|PassKit|electron)$/.test(relative)) {
      return review('Mixed app data', 'Keep app data, local AI models and messages. Only known downloads and separate caches show up for review.')
    }
    if (/^com\.readdle\.SparkDesktop\/org\.sparkle-project\.Sparkle\/Installation(?:\/|$)/.test(relative)) {
      return keep('Spark update files', 'Spark may be preparing an update. Let it finish first.')
    }
  }
  if (!isDir) return null
  if (/\.(app|framework|xcodeproj|xcworkspace)(\/|$)/i.test(p))
    return keep('App or project files', 'Removing individual parts can break the app or project.')
  if (/^\.gradle\/caches\/(?:\d+(?:\.\d+)+(?:-[\w.-]+)?\/(?:transforms|generated-gradle-jars)|build-cache-\d+|transforms-\d+)$/.test(rel))
    return build('Gradle build cache')
  if (/^\.gradle\/wrapper\/dists\/gradle-\d[\w.-]*-(bin|all)$/.test(rel)) return download('Gradle download')
  if (rel === '.gradle/caches/modules-2') return download('Gradle package downloads')
  if (rel === '.m2/repository/org/robolectric/android-all-instrumented') return download('Robolectric Android test images')
  if (/^(Library\/Caches\/pip|\.cache\/pip|appdata\/local\/pip\/cache)\/(http-v2|wheels)$/.test(rel)) return download('pip package downloads')
  if (rel === 'Library/Caches/Homebrew/downloads') return download('Homebrew downloads')
  if (/^(Library\/Caches|\.cache|appdata\/local)\/ms-playwright$/.test(rel)) return download('Playwright browsers')
  if (rel === '.npm/_cacache' || rel === 'appdata/local/npm-cache/_cacache') return download('npm package downloads')
  if (rel === '.npm/_npx' || rel === 'appdata/local/npm-cache/_npx') return download('npx tools')
  if (/^\.cargo\/registry\/src(\/|$)/.test(rel)) return review('Unpacked Rust packages', 'Check that you still have the matching .crate files and haven’t edited the unpacked files.')
  if (/^(\.gradle|\.gradle\/caches|\.m2|\.npm|\.cargo|\.cache|\.android|\.rustup|\.pyenv|\.codex|\.claude)$/.test(rel))
    return keep('Tool data', 'This folder may hold settings, installed tools, sign-in files or history. Check each cache folder separately.')
  if (/^(Library\/pnpm\/store|\.local\/share\/pnpm\/store|appdata\/local\/pnpm\/store)(\/|$)/.test(rel))
    return keep('pnpm package store', 'Projects may still need these packages. Use pnpm to clear only those it no longer uses.')
  if (rel === 'Library/Caches/org.swift.swiftpm/repositories') return download('Swift package copies')
  if (rel === 'Library/Caches/CocoaPods/Pods') return download('CocoaPods downloads')
  if (rel === 'Library/Caches/ReactNative') return download('React Native downloads')
  if (/^(Library\/Caches\/pnpm|\.cache\/pnpm)\/v\d+\/metadata(-full)?$/.test(rel)) return download('pnpm package details')
  if (/^(Library\/Caches\/dotslash\/\d+|\.cache\/hyperframes\/chrome)$/.test(rel)) return download('Downloaded developer tools')
  if (/^Library\/Developer\/Xcode\/DerivedData\/[^/]+\/(Build|Index\.noindex|TextIndex|SymbolCache)$/.test(rel))
    return build('Xcode build and index files')
  if (/^Library\/Application Support\/pyinstaller\/bincache[\w.-]+$/.test(rel)) return build('PyInstaller cache')
  if (rel === 'Library/Application Support/Google/GoogleUpdater/crx_cache')
    return { kind: 'app', title: 'Google update cache', impact: 'Wait for updates to finish. The updater may download these packages again.' }
  if (/^(Library\/(Caches|Application Support)\/(Google\/Chrome\/(Default|Profile \d+)|Codex\/Default(\/Partitions\/codex-browser-app)?|Code|Spark Desktop|pgAdmin 4)\/(Code Cache|Cache|CachedData|CachedExtensionVSIXs)|appdata\/(local\/google\/chrome\/user data\/(default|profile \d+)|roaming\/(code|codex|spark desktop))\/(code cache|cache|cacheddata|cachedextensionvsixs))$/.test(rel))
    return { kind: 'app', title: 'App cache', impact: 'Quit the app first. It may save these files again when it restarts. Keep profiles, cookies and databases.' }
  if (/^Library\/(Caches\/(CocoaPods|org\.swift\.swiftpm|Google|Codex|pnpm|pip|Homebrew|dotslash|com\.readdle\.SparkDesktop)|Developer\/Xcode\/DerivedData)$/.test(rel))
    return review('Mixed tool cache', 'Check each cache folder. The main folder may also hold project files, updates or files still in use.')
  if (/^Library\/Developer\/Xcode\/DerivedData\/[^/]+\/SourcePackages(?:\/|$)/.test(rel))
    return keep('Xcode package copies', 'Check for edits and make sure you can download the same package versions again before you reset them.')
  if (/^(Library\/(Application Support|Containers|Group Containers)|appdata\/(local|roaming))\/[^/]+$/.test(rel))
    return review('App data', 'This folder may hold settings, documents and databases. Check each cache folder first.')
  if (/(^|\/)(library\/(application support|containers|group containers)|appdata|\.npm|\.gradle|\.cargo|\.vscode|\.pyenv|\.rustup|\.cache)(\/|$)/i.test(p))
    return null
  if (/\/android\/(?:app\/)?\.cxx$|\/android\/(?:[^/]+\/)?build\/intermediates$|\/node_modules\/(?:@[^/]+\/)?[^/]+\/android\/(?:\.cxx|build\/intermediates)$/i.test(p))
    return build('Android native build files')
  if (/\/\.build\/(?:arm64|x86_64|aarch64)-apple-[a-z0-9.]+$/i.test(p) || /\/ios\/Packages\/[^/]+\/\.build\/out$/i.test(p))
    return build('Swift package build files')
  if (/\/ios\/build\/(Debug-iphone(os|simulator)|Pods\.build|ExplicitPrecompiledModules|SwiftExplicitPrecompiledModules|XCBuildData)$/i.test(p))
    return build('Xcode debug build files')
  if (/\/(node_modules|\.venv|venv|pods|vendor|bower_components)$/i.test(p))
    return { kind: 'dependency', title: 'Installed project packages', impact: 'The project may stop working until you reinstall these packages. Check for local edits and make sure the project lists the versions you need.' }
  if (/\/(build|dist|out|target|\.build|\.gradle|\.m2)$/i.test(p))
    return review('Possible build folder', 'The name alone can’t tell us if these are temporary files, finished builds, settings or your own work.')
  return null
}

// Never treat a tool's entire home, a distribution or a credential as a cache.
// This lightweight check is also used by the background scanner.
export function requiresStorageReview(itemPath: string, isDir: boolean, home: string | null, platform: AppPlatform): boolean {
  if (!isDir && !potentialStorageFile(itemPath)) return false
  return storageGuide(itemPath, isDir, home, platform) !== null
}

export function potentialStorageFile(name: string) {
  return /(\.env(?:\..+)?|\.npmrc|\.netrc|\.pypirc|\.git|\.ipa|\.aab|\.apk|\.jks|\.keystore|\.pem|\.p12|\.pfx|\.key|\.mobileprovision|\.db|\.sqlite\d*|\.sqlite-wal|\.sqlite-shm|\.realm|\.qcow2|\.tar\.gz|\.zip|symbols[^/\\]*\.(zip|tgz|tar\.gz))$/i.test(name)
}
