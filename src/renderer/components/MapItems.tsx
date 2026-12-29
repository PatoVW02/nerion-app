import type { CSSProperties, MouseEvent } from 'react'
import { Check, File, FileArchive, FileCode2, FileImage, FileText, FileVideo, Info, LockKeyhole, Minus, Music } from 'lucide-react'
import type { DiskEntry } from '../types'
import type { ProtectionFor } from '../../shared/protection'
import { isContentOnlyProtectedRoot } from '../utils/criticalPaths'
import { MAP_CONTROLS, share } from '../utils/storage-map'
import { normalizeUiPath } from '../utils/path'
import { formatSize } from '../utils/format'

const blues = ['ocean', 'blue', 'iris', 'turquoise', 'sky']
// A folder has the same colour in the list, map, search and detail view.
// Colours identify entries. Protection and selection use separate symbols.
function tone(entry: DiskEntry) {
  if (!entry.isDir) return 'file'
  const name = entry.name.toLowerCase()
  if (/^downloads$|^containers$/.test(name)) return 'blue'
  if (/^(gradle |app )?caches$/.test(name)) return 'turquoise'
  if (/^(development|developer|projects|applications)/.test(name)) return 'iris'
  if (/^(logs|desktop|documents)$/.test(name)) return 'sky'
  if (/^(trash|recycle bin|application support)$/.test(name)) return 'ocean'
  let hash = 0
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) | 0
  return blues[Math.abs(hash) % blues.length]
}

// Give the largest folders distinct colours without changing them when
// the user sorts the list, filters names, or opens a side panel.
export function folderTones(entries: readonly DiskEntry[]) {
  const tones = new Map<DiskEntry, string>()
  const recent: string[] = []
  for (const entry of entries.slice(0, MAP_CONTROLS)) {
    if (!entry.isDir) continue
    const preferred = tone(entry)
    const chosen = recent.includes(preferred) ? blues.find(t => !recent.includes(t))! : preferred
    tones.set(entry, chosen)
    recent.push(chosen)
    if (recent.length > 3) recent.shift()
  }
  return tones
}

function SymbolIcon({ entry }: { entry: DiskEntry }) {
  if (entry.isDir) return <svg className="map-symbol" viewBox="0 0 32 28" fill="currentColor" aria-hidden>
    <path d="M1 6a4 4 0 0 1 4-4h7.3c2.6 0 3.1 3.5 6 3.5H27a4 4 0 0 1 4 4V21a4 4 0 0 1-4 4H5a4 4 0 0 1-4-4Z" opacity=".66" />
    <path d="M4 9.5h24v12H4z" fill="white" opacity=".6"/>
    <path d="M1 12a3 3 0 0 1 3-3h24a3 3 0 0 1 3 3v10a4 4 0 0 1-4 4H5a4 4 0 0 1-4-4z"/>
    <path d="M1 13v-1a3 3 0 0 1 3-3h24a3 3 0 0 1 3 3v1a3 3 0 0 0-3-3H4a3 3 0 0 0-3 3" fill="white" opacity=".55"/>
  </svg>
  const Icon = /\.(png|jpe?g|webp|heic|gif|svg|tiff?)$/i.test(entry.name) ? FileImage
    : /\.(mp4|mov|avi|webm|mkv)$/i.test(entry.name) ? FileVideo
    : /\.(mp3|wav|m4a|aac|ogg)$/i.test(entry.name) ? Music
    : /\.(zip|rar|dmg|gz|tar|pkg|7z)$/i.test(entry.name) ? FileArchive
    : /\.(ts|tsx|js|py|swift|json|html|css|rs)$/i.test(entry.name) ? FileCode2
    : /\.(pdf|docx?|txt|md|rtf)$/i.test(entry.name) ? FileText : File
  return <Icon className="map-symbol" strokeWidth={1.65} aria-hidden />
}

export interface MapActions {
  protectionFor: ProtectionFor
  homeDir: string | null
  tones: ReadonlyMap<DiskEntry, string>
  selectedPaths: ReadonlySet<string>
  partialPaths: ReadonlySet<string>
  active: DiskEntry | null
  highlight: (entry: DiskEntry | null) => void
  onNavigate: (entry: DiskEntry) => void
  onContextMenu: (entry: DiskEntry, x: number, y: number) => void
  onToggleSelect: (entry: DiskEntry) => void
  onInfo: (entry: DiskEntry) => void
}

interface ItemProps {
  entry: DiskEntry
  actions: MapActions
  style?: CSSProperties
  date?: string
  total?: number
  layout: 'block' | 'row'
}

export function MapItem({ entry, actions, style, layout, date, total }: ItemProps) {
  const { homeDir, selectedPaths, highlight, onContextMenu, onToggleSelect, onNavigate, onInfo } = actions
  const selected = selectedPaths.has(entry.path)
  const partial = !selected && entry.isDir && actions.partialPaths.size > 0 && actions.partialPaths.has(normalizeUiPath(entry.path))
  const protection = actions.protectionFor(entry.path)
  const locked = !!protection
  const row = layout === 'row'
  const size = formatSize(entry.sizeKB)
  const portion = total ? share(entry.sizeKB, total) : null
  const label = (entry.isDir ? 'Open folder ' : 'Get info for ') + entry.name + ', ' + size +
    (portion ? ', ' + portion : '') + (locked ? ', protected' : '')
  function context(event: MouseEvent) {
    event.preventDefault()
    event.stopPropagation()
    onContextMenu(entry, event.clientX, event.clientY)
  }

  return <div className={row ? 'map-row' : 'map-tile'} data-layout={layout} data-tone={actions.tones.get(entry) ?? tone(entry)}
    data-active={actions.active === entry} data-selected={selected} data-partial={partial} style={style}
    onMouseEnter={() => highlight(entry)} onMouseLeave={() => highlight(null)}
    onFocus={e => { if (e.target.matches(':focus-visible')) highlight(entry) }}
    onBlur={() => highlight(null)} onContextMenu={context}>
    {/* The checkbox and opener are siblings, so toggling never opens a folder. */}
    <button type="button" className="map-check" aria-pressed={partial ? 'mixed' : selected}
      aria-description={partial ? 'Some items inside are selected.' : undefined}
      aria-label={(selected ? 'Deselect ' : 'Select ') + (isContentOnlyProtectedRoot(entry.path, homeDir) ? 'contents of ' : '') + entry.name}
      title={protection && !selected ? protection.title + ' · ' + protection.reason
        : partial ? 'Some items inside are selected. Click to select the whole folder.' : undefined}
      disabled={locked && !selected} onClick={() => onToggleSelect(entry)}>
      {partial ? <span><Minus size={12} strokeWidth={3} /></span>
        : locked && !selected ? <LockKeyhole size={13} /> : <span>{selected && <Check size={12} strokeWidth={3} />}</span>}
    </button>
    <button type="button" className="map-open" aria-label={label} aria-description={protection?.reason} onClick={() => onNavigate(entry)}
      title={row ? entry.name + ' · ' + size + '\n' + entry.path : undefined}>
      <SymbolIcon entry={entry} />
      <bdi className="map-filename">{partial && locked && <LockKeyhole className="map-protected" size={12} aria-hidden />}{entry.name}</bdi>
      {row ? <span className="map-values">
        <span>{size}</span><span data-created>{date}</span>
      </span> : <span className="map-metrics">
        <strong>{size}</strong>
        {portion && total !== undefined && <span className="map-share">
          <svg aria-hidden viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="3">
            <circle cx="10" cy="10" r="8" opacity=".23" />
            <circle cx="10" cy="10" r="8" pathLength={100} strokeDasharray={100 * entry.sizeKB / total + ' 100'}
              transform="rotate(-90 10 10)" />
          </svg>{portion}
        </span>}
      </span>}
    </button>
    {row && <button type="button" className="map-info" aria-label={'Info for ' + entry.name}
      title="What is this?" onClick={() => onInfo(entry)}><Info size={14} /></button>}
  </div>
}
