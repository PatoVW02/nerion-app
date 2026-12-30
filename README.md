# Nerion

Nerion is a cross-platform disk space analyzer built with Electron, React, TypeScript, and a native Rust scanner.

It helps users:

- visualize storage with an interactive treemap
- find large files and folders quickly
- review cleanup suggestions with Smart Clean
- get AI-powered file analysis
- receive background scan updates and in-app release notes

## Stack

- Electron + `electron-vite`
- React + TypeScript
- Tailwind CSS
- `electron-builder` for packaging and GitHub Releases
- Rust for the native scanner binary in `resources/`

## Repo Layout

- `src/main`: Electron main-process code, IPC, updater, licensing, background behavior
- `src/renderer`: React UI
- `native/scanner-rs`: Rust source for the native scanner
- `scripts/release-mac.sh`: local macOS release script that triggers the Windows CI release
- `scripts/release-all.sh`: multi-architecture macOS release script
- `dist`: packaged app output

## Requirements

- Node.js and npm
- Rust toolchain with `cargo` and `rustc`
- macOS
- GitHub CLI (`gh`) for `npm run release:all`

Install the GitHub CLI if needed:

```bash
brew install gh
gh auth login
```

## Environment Variables

Create `.env.local` in the `App/` directory with the values you use locally.

Current variables referenced by the app:

- `VITE_MONTHLY_CHECKOUT_URL`
- `VITE_LIFETIME_CHECKOUT_URL`
- `VITE_MONTHLY_VARIANT_ID`
- `VITE_LIFETIME_VARIANT_ID`
- `GH_TOKEN`
- `APPLE_ID`
- `APPLE_APP_SPECIFIC_PASSWORD`
- `APPLE_TEAM_ID`
- `CSC_NAME`

Notes:

- `GH_TOKEN` is used by the GitHub publishing flow. Apple credentials and
  `CSC_NAME` are required only for a signed, notarized public release.
- Windows Authenticode signing is optional. When GitHub Actions has both
  `WINDOWS_CSC_LINK` and `WINDOWS_CSC_KEY_PASSWORD`, CI verifies signatures on
  the installer, app executable, and native scanner before upload. With neither
  secret configured, CI publishes an unsigned installer and skips signature
  verification. A partial one-secret configuration fails closed.
- Premium includes Nerion Cloud AI. After automatic explanations are enabled,
  opening Info sends evidence to https://nerionapp.com/api/ai/analyze. The main
  process supplies the active license and device ID for verification. Provider
  credentials and prompt selection stay on the server. A status check sends
  no item details or credentials. Previously selected local Ollama stays local.
- For local test packages, set the four public billing variables above in
  `.env.production.local` or the build environment before running `npm run build`.
  Lemon Squeezy can label either plan `Default`. The main process uses the
  configured numeric variant IDs to identify those plans. Keep customer
  license keys out of the build configuration.

## Finding space

- **Start Quick Scan** checks the folders listed under **Edit folders**.
  Available space on the home screen comes from the home drive.
- After either scan, **Overview** shows the four largest items first.
  Open a folder to explore it or choose **View all** to see the full map.
  These sizes include files worth keeping. The review amount follows your selected
  app caches or temporary files.
- During **Quick Scan** and **Deep Scan**, the line above the bottom controls
  shows estimated progress. The time left updates once a second using recent
  scan speed. For a first startup disk scan on a Mac, Nerion can use the disk's
  item count as a rough guide. When there’s no reliable total, the line moves
  while the count updates. Hover over the status to see elapsed time.
- Nerion remembers the last item count and day for up to 64 scan locations
  on this device. It uses a hash of each location instead of saving its path
  in this estimate history and ignores counts over 30 days old. Cancelled
  scans and failed locations do not replace these counts.
- Choose **Explore storage map** to
  browse while sizes update. You can zoom, open a folder or view smaller items
  without stopping the scan. Switch to **Overview** and back while scanning
  to return to the same folder, filter and zoom. With Reduce Motion on, the
  count and time still update.
- **Review caches** (or **Review temporary files** on Windows) opens the
  Premium review for eligible items in your app cache or temporary folder.
  It skips incomplete candidates, flagged items, downloads, logs, Trash and
  developer dependencies. You can deselect anything before confirming.
  Files moved to Trash still take up space until you empty it.
- On macOS, **Overview → See breakdown** covers `~/Library/Caches`.
  **Recommended** caches start checked. Expand a group or search by name
  to change individual choices. **Check first** and **Better to keep**
  are optional. **Unavailable** explains why a path is blocked. For open
  apps, quit the app and choose **Recheck apps**.
- The breakdown shares your choices with Smart Clean. **Review caches** covers
  only your choices in this folder. Smart Clean also includes other locations
  such as logs and Xcode work files. **Build & app caches** shows eligible
  groups across the scan, including those left unchecked. Flagged items
  stay in **Security review**. Premium is required to review and clean.
- **Smart Clean** shows suggestions first, then items to check, then items to
  keep. Within each group, larger items appear first. Lists, counts and
  sizes only include items you can select. **Keep** is advice. Blocked items
  and empty groups stay hidden. Deselect a folder to choose individual items
  inside it. The free preview shows category summaries.
  The Review button only includes your selection. **Storage map** lets you
  browse manually. Open a folder to look inside, or use the info button to
  see details. Select files individually to prepare a manual review.
- In **Storage map**, **Auto** gives small files more room when needed.
  It adapts to the folder and the space available. Larger files still have
  larger blocks. Sizes and percentages always show actual disk use.
  Hover over a block for details or find the item in the list. Use the slider
  or **−** and **+** to set detail by hand. The reset arrow restores exact
  proportions. Choose **Auto** to resume automatic sizing.
  A blue minus on a folder means some items inside are selected.
  Hover over a shortened folder name in the path to see its full name.
- **Start Deep Scan** opens the map directly. Choose a folder first to narrow
  the search. **Scan options** lets you change scope or go back to the
  current results. Starting another scan replaces the previous selection.
- Press **⌘1** for Overview, **⌘2** for Storage map, or **⌘F** to filter
  the current folder. Use **Ctrl** on Windows.

## Developer storage and AI analysis

In **Settings → Scanning → Quick Scan folders**, enable **Development projects**
for `~/Development` or add a custom checkout. Select **Gradle caches**,
**npm caches** and **Android test images** as needed. The existing **Caches**,
**Developer** and **Application Support** locations cover additional macOS tools.
These extra project locations are opt-in.

Quick Scan walks the configured locations once, combining overlapping paths.
Deep Scan walks the selected folder. Both use the same Smart Clean rules for
the paths they can read, including direct children of the current user's
cache, log, Downloads and Trash folders. A narrower Deep Scan can miss Quick
Scan folders. A larger scan can find additional projects. An unrelated folder
named Downloads and personal folders such as Desktop are not cache roots.

On a Mac, Quick Scan can check two selected folders at once. Results still
appear in folder order, so files linked across folders count once. If one
folder gets too far ahead, it waits for the other to catch up. Saved results
still need confirmation from macOS that the folder has not changed.

On a Mac, scans you start read details for ordinary files in small groups.
Nerion still checks folders, links and files with missing details individually.
It keeps the system's disk limits in place and lets background scans run at
their usual slower pace.

On macOS a whole-volume scan skips a mirrored Data directory only after verifying
the canonical directory is accessible and has the same device and inode. Selecting
the Data directory directly still scans it. Volume roots, incomplete scans and
oversized scans are never saved as reusable indexes.

### Downloads in Smart Clean

Open **Smart Clean → Downloads** for a local check of eligible files directly
inside your Downloads folder. No download is preselected. Standard cleanup,
its Select all action and background cleanup exclude these files. You can
still browse and select specific items yourself in the file browser.

- **Exact duplicates** share the same byte contents. Only extra copies appear.
  Check the retained file using its name. Tags, metadata and locations can
  still matter. The check skips hard links, redirects and protected files.
- **Older installers** require matching filename and format evidence. Disk
  images also need an installer-style name or a local app name match.
  Verify that you have the version you need and can obtain it again.
- **Possibly unfinished** files use common partial-download suffixes.
  Check whether the browser can resume them.

The latter two groups need at least 30 days since creation, file modification
and metadata change. These signals cannot establish whether a file is unused.
Review and cleanup recheck the selected download and any retained copy.
A change or missing copy blocks the suggestion.

This check runs on demand and never uploads files. It checks up to 4,096 paths,
with a five-second work budget, at most 2,048 comparisons and a 1 GiB comparison
read budget. A partial check can miss duplicates, particularly large downloads.

### Developer projects in Smart Clean

Pick **Development projects** in Quick Scan settings or Deep Scan the folder that
holds your checkouts. Smart Clean groups dependency folders under their nearest
Git repository. Without Git, it looks for a workspace or project manifest within
the scan. Nested packages inside an installation do not become separate projects.
Open **Developer projects** to see folder counts,
paths, sizes, and the reason for each recommendation.

The default threshold is 90 days. Change it in the panel to explore other windows.
Nerion uses the newest modification time across the checkout, including source,
Git metadata, generated files and dependencies. These times come from the
existing scan. Reading or running code can leave no trace, and automated changes
can make an unused checkout look recent. A scan error in a project, a missing or
future date, or a cancelled scan prevents an inactivity recommendation.

- Python bytecode needs matching source files and no mixed or shared contents.
  Only this category can honor the optional preselection preference.
- Installed packages with a manifest and matching lockfile need individual
  review. Verify local edits, private registry access and offline requirements
  before removing them. Nerion does not verify lockfile contents or run package
  managers.
- Managed folders, unassigned folders and recent projects stay out of the
  recommendations. You can inspect them manually. No project root is selected
  by the grouping controls.

Grouping works locally without reading file contents, invoking Git or calling AI.

### Build & app caches in Smart Clean

Choose the cache group count in Smart Clean to jump to the list. Each group
shows its owner and the size of the caches you can select. Search by project,
app or path. The 90-day default can be changed without selecting items. Smart Clean
and Info share that setting until the next scan, even if you close one panel.

- **Suggested** means both the app or project and its caches look inactive.
  You still choose whether to clear them.
- **Keep for now** means the app, project or cache shows recent activity.
- **Check first** means you should check for builds, files you need offline or
  other projects that might use the cache. A tool being able to rebuild files
  doesn’t mean you should remove them.

Nerion checks activity locally.

- Projects use the same checkout boundaries and newest edits as Developer
  projects. On macOS, Xcode Derived Data is linked by the workspace path in the
  local Xcode metadata. A matching project name alone is insufficient.
- Supported Mac apps use the later of the last use reported by Spotlight and
  the latest cache write. Apps that are running stay out of selection. Missing
  activity data, an unverified workspace or a partial scan prevents suggestions.
  Background updates may make unused caches appear recent.
- Shared tools such as Gradle, npm and Swift Package Manager serve multiple
  projects. Check these manually, especially when working offline. The date of
  a cache write is not a record of every read. **Older shared** filters to the
  unchanged items and separates them by evidence. Shared caches never count
  toward the suggested total or get selected automatically.

### Project references for shared caches

Include **Development projects** and the relevant cache locations in Quick Scan,
or Deep Scan their common parent. In **Smart Clean → Build & app caches**, choose
a tool and click **Related projects** under a cache to see all matching
projects, files and activity together. The same list is available in **Info**.

- **Keep for active projects** applies at any cache age. A project changed
  in the selected time period and lists this version or a related tool. Use the
  **Active projects** filter to see all these caches. The **Older shared**
  breakdown counts only the ones with older cache writes. Gradle wrappers
  and React Native or Hermes pins are version matches. Java targets, Robolectric tests and React Native DevTools are
  possible links. These signals cannot prove a particular binary was used.
- **No version match** is limited to older, replaceable, versioned downloads with no
  matching declaration among the checked projects. A Gradle distribution must
  include its unpacked directory and completion marker. Verify download access,
  offline needs, other checkouts and active builds before removing anything.
- **Check first** also includes files a tool can make again. Look for these
  under PyInstaller and Gradle alongside their other caches. A PyInstaller
  cache must have one recognized architecture and signing layout. Each binary
  must appear in its index, and other files or links disqualify the cache.
  A Gradle Wrapper fragment must be an incomplete ZIP with only an optional
  empty lock file and no unpacked distribution. Older items appear here only
  with adequate project coverage, no matching declaration and no open files
  detected. These files may take time to rebuild or download.
- **Manual check** includes older references, mixed contents and ambiguous
  evidence. Missing workspace coverage, unreadable files, an unresolved
  version or an exceeded limit prevents an absence-based recommendation.

Nerion reports which tool created a recognized cache. It cannot reliably name
the original checkout. PyInstaller specs, package declarations, build recipes,
a build table path or multiple distinctive matching Python libraries can link
a project. A library match is only a possible connection. Search for a tool,
project, Python version or displayed library name to narrow the list.

For these two cases Nerion checks up to six cache folders, only from paths
seen in the scan. It reads file metadata, up to 512 KiB of index text per
PyInstaller cache and the four-byte prefix of Gradle ZIP fragments. It never
evaluates index data. The macOS open-file check is limited to the named files
and a known open control. It is a snapshot, so finish builds first. Before
removal, Nerion rechecks the contents and open files of recognized caches. A
change, open file or failed recheck blocks that item.

The foreground scan records candidate paths under common home workspaces
(Development, Developer, Projects, Code, src, repos, Workspace, Workspaces, Work,
Documents and Desktop). Generated, hidden and installed dependency directories
are skipped except for PyInstaller build table markers. When Smart Clean
opens, the app checks project manifests, lockfiles and specific build recipes
(Makefile, justfile, build.sh, package.sh, build_mac.sh and build-mac.sh). It reads at most 512 candidates, 512 KiB each and
12 MiB total, two at a time. It skips symbolic links and never executes build
files. Only paths, tool and library names, version signals and cache metadata reach the UI. This
check uses no AI service and stores no manifest contents. Rescan after changes.

These checks run locally. No build or app cache is preselected. Expand a group
and choose each cache individually. The parent folder is never a cleanup target.
When a narrower cache matches, the enclosing dependency tree is excluded. A detected signing key, database, debug symbol or
release bundle can block the enclosing cache. Sizes are scan estimates. Shared
blocks and open files can reduce the space recovered. An incomplete scan can
miss protected files. Confirm your backups, finish builds and quit affected apps.

The **Scan report** icon beside the scan name or folder search opens a list of
skipped locations. A lock means only known protected locations were skipped
on the startup disk. A warning points to other gaps. Search by location or
error, copy a path or choose **Show details** for the system message.
A folder can have more than one message.

Quick Scan and Deep Scan retry a busy or interrupted read once. If macOS
blocks a personal folder and the access check confirms a restriction, Nerion
offers to open **Files & Folders** or **Full Disk Access**. After changing
access, reopen Nerion and scan again. You can dismiss the request. On Mac,
Nerion checks access from both the app and the scanner. Some locations stay
private to macOS or a different account even with Full Disk Access.
When scanning a larger folder, Nerion leaves the list of open files in
`/dev/fd` and paired device storage in `CoreDevice/DeviceFS` locked and
doesn’t count them as local disk space.
Privacy settings affect reading. They never disable Nerion’s cleanup rules.
Protected locations, locked files, incomplete subtrees and their containers
cannot be selected. Info explains each lock. Cleanup checks the path, file
identity, volume, macOS protection flags and access again before each operation.
If the Mac helper is missing or cannot finish checking, cleanup stops for that item.

**Info** puts the path, dates and file size below the item name. **Cleanup advice**
works even with AI off. **AI summary** gives a short description. Open **Impact
and checks** for the full answer and the names of files used. Enable automatic explanations
in Settings or Info. Existing users must opt in once because the former setting
only displayed a manual action. With Premium enabled, opening Info starts analysis
after a short pause. It sends the selected path (home replaced by `~`), item
metadata, scan coverage for that item, local guidance, and counts and known project markers
from up to 256 immediate children. No child listing is sent. Cloud analysis
uses OpenAI gpt-6.2-sol through Nerion with storage disabled. The relay
returns only the explanation fields purpose, impact and check.
Local analysis uses the installed Ollama model through
the loopback API. It never silently switches to OpenAI.

Nerion automatically picks up to five recognized project or cache files in the
selected folder, such as a package list, README or cache tag. Each regular
UTF-8 file must be at most 2 MiB. Only its name and the first 2 KiB of text
are used. The app skips linked, hidden, binary, oversized and likely sensitive
files. Filters are imperfect. Use local AI for confidential work. Protected
and incomplete locations, individual files and folders without eligible files
use file details only. Info shows which files provided text. Identical requests can reuse
an in-memory answer for five minutes. Changing providers or turning AI off
clears the answer cache. This does not run in background scans or on hover.
Model output cannot select items or initiate cleanup.

## Development

Install dependencies:

```bash
npm install
```

Build the native scanner before starting development. Rebuild it when the
macOS protection checks change.

```bash
npm run build:scanner
npm run dev
```

Useful commands:

```bash
npm run build
npm run typecheck
npm run dist:arm64
npm run dist:x64
npm run dist:universal
```

## How Building Works

The app has two build layers:

1. `npm run build` compiles the Electron main process and renderer.
2. `npm run build:scanner*` compiles the native Rust scanner binary used by the app.

Architecture-specific scanner commands:

- `npm run build:scanner`
- `npm run build:scanner:x64`
- `npm run build:scanner:universal`

## Publish a New Version

### Quick release

For the fully gated macOS release plus a Windows CI release:

```bash
npm run release
```

This runs the same complete release pipeline as `release:all`.

### Full release

For arm64, x64, and universal artifacts with architecture-specific updater files:

```bash
npm run release:all
```

This script refuses to release a dirty or version-mismatched checkout. It:

1. validates the package, lockfile, What's New entry, billing checkout URLs,
   pushed default-branch commit, GitHub Actions billing configuration,
   Developer ID identity, and Apple notarization credentials
2. runs typecheck, unit/integration tests, and native scanner tests
3. builds, notarizes, staples, and verifies arm64, x64, and universal apps
4. creates and pushes the source tag only after every local artifact passes
5. uploads the verified macOS assets to an explicit draft, then publishes it
6. lets Windows CI build from that exact tag and attach its NSIS installer
7. keeps `latest-mac.yml` as universal for backward compatibility

Generated release assets should include:

- `latest-mac.yml`
- `universal-mac.yml`
- `arm64-mac.yml`
- `x64-mac.yml`

### Release checklist

1. Update `version` in `package.json`.
2. Update `src/renderer/whats-new.json`.
3. Export the release variables listed above (a gitignored `.env.local` is
   supported for local use) and confirm the Lemon Squeezy Share URLs are live.
4. Make sure `gh` is installed and authenticated.
5. Run `npm run typecheck`.
6. Run `npm run release` or `npm run release:all`; both execute the same gated multi-architecture flow.
7. Verify the GitHub Release includes the DMG/ZIP files, the Windows NSIS installer, and the three architecture-specific `*-mac.yml` assets when using `release:all`.
8. Install or update from the published builds and verify auto-update behavior.

## Troubleshooting

### `gh: command not found`

`npm run release:all` uses the GitHub CLI inside `scripts/release-all.sh` to download and re-upload updater metadata files.

Fix:

```bash
brew install gh
gh auth login
```

### Release publishes but updater files are missing

Check that:

- `gh` is installed
- `GH_TOKEN` is present
- the GitHub release tag matches the version in `package.json`
- the release was created successfully by `electron-builder`

## Product Notes

The public site and marketing assets live outside this app repo folder structure:

- sibling `Landing/` folder: marketing website
- sibling `Logos/` folder: brand assets

If you change the product positioning, pricing, or release messaging, it is worth updating both the app and landing site together.
