import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ChevronRight, Minus, Plus, RotateCcw } from 'lucide-react'
import type { DiskEntry } from '../types'
import { formatSize } from '../utils/format'
import { mapLayout, MAP_GAP, share } from '../utils/storage-map'
import { getVirtualWindow } from '../utils/virtual-list'
import { MapScanActivity } from './ScanningLoader'
import { MapItem, type MapActions } from './MapItems'

interface MapProps {
  entries: DiskEntry[]
  actions: MapActions
  smaller: boolean
  openSmaller: (start: number) => void
  back: () => void
  scanning: boolean
  scannedCount: number
}

function countLabel(count: number) {
  return count.toLocaleString() + (count === 1 ? ' item' : ' items')
}

export function MapCanvas({ entries, actions, smaller, openSmaller, back, scanning, scannedCount }: MapProps) {
  const ref = useRef<HTMLDivElement>(null)
  const more = useRef<HTMLButtonElement>(null)
  const up = useRef<HTMLButtonElement>(null)
  const wasSmaller = useRef(smaller)
  const [dims, setDims] = useState({ w: 0, h: 0 })
  const [detail, setDetail] = useState(0)
  const [scrollTop, setScrollTop] = useState(0)
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    const observer = new ResizeObserver(([entry]) => {
      setDims({ w: Math.floor(entry.contentRect.width), h: Math.floor(entry.contentRect.height) })
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    setScrollTop(0)
    if (ref.current) ref.current.scrollTop = 0
  }, [entries])
  useLayoutEffect(() => {
    if (wasSmaller.current === smaller) return
    wasSmaller.current = smaller
    const target = smaller ? up.current : more.current ?? ref.current
    target?.focus({ preventScroll: true })
  }, [smaller])
  const { w, h } = dims
  const { blocks, remaining, previews, shelfHeight } = useMemo(
    () => mapLayout(smaller ? [] : entries, w, h, detail), [entries, smaller, w, h, detail])
  const total = useMemo(() => entries.reduce((sum, e) => sum + e.sizeKB, 0), [entries])
  const shown = blocks.reduce((sum, _, i) => sum + entries[i].sizeKB, 0)
  const hasShelf = remaining > 0 && shelfHeight > 0
  const active = actions.active
  const linked = active && entries.slice(0, blocks.length + previews).includes(active)
  const canZoom = !smaller && !scanning && h >= 120 && entries.length > 1 && entries[0].sizeKB !== entries.at(-1)?.sizeKB
  // Small entries use equal-sized tiles so they remain legible even when
  // their sizes differ by orders of magnitude. Mount only the visible rows.
  const columns = Math.max(1, Math.floor((w + MAP_GAP) / 172))
  const stride = 96
  const rows = getVirtualWindow(Math.ceil(entries.length / columns), scrollTop, h, stride, 2)
  const tileWidth = (w + MAP_GAP) / columns
  function step(delta: number) {
    setDetail(value => Math.max(0, Math.min(1, Math.round((value + delta) * 10) / 10)))
  }

  return <>
    <header className="map-tools">
      {smaller && <button ref={up} type="button" className="map-return" onClick={back} aria-label="Back to map">
        <ArrowLeft size={15} /><span>Back to map</span>
      </button>}
      <div className="map-readout" title={active?.path}>
        {active ? <>
          <bdi>{active.name}</bdi><strong>{formatSize(active.sizeKB)}</strong>
          <span>{share(active.sizeKB, total)}</span>
        </> : <>
          <strong>{formatSize(total)}</strong>
          <span>{smaller ? entries.length.toLocaleString() + (entries.length === 1 ? ' smaller item' : ' smaller items') : countLabel(entries.length)}</span>
        </>}
      </div>
      {scanning && <MapScanActivity scannedCount={scannedCount} />}
      {canZoom && <div className="map-detail">
        {detail > 0 ? <button type="button" className="map-reset" onClick={() => setDetail(0)}
          aria-label="Restore proportional sizes" title="Restore proportional sizes">
          <RotateCcw size={12} /><span>Reset</span>
        </button> : <span>Detail</span>}
        <button type="button" disabled={!detail} onClick={() => step(-.1)} aria-label="Reduce detail"
          title="Reduce detail"><Minus size={14} /></button>
        <input type="range" aria-label="Disk map zoom" title="Enlarge smaller items" min={0} max={1} step={.01}
          aria-valuetext={detail ? Math.round(detail * 100) + '% detail, smaller items enlarged' : 'Proportional sizes'}
          value={detail} onChange={e => setDetail(Number(e.target.value))} />
        <button type="button" disabled={detail >= 1} onClick={() => step(.1)} aria-label="Enlarge smaller items"
          title="Enlarge smaller items"><Plus size={14} /></button>
      </div>}
    </header>
    <div className="map-stage scrollbar-dark" data-grid={smaller} tabIndex={-1}
      aria-label={smaller ? 'Smaller items' : 'Storage by size'} role="group"
      onScroll={smaller ? e => { actions.highlight(null); setScrollTop(e.currentTarget.scrollTop) } : undefined} ref={ref}>
      {smaller ? <div style={{ height: rows.totalHeight - MAP_GAP }}>
        {entries.slice(rows.start * columns, rows.end * columns).map((entry, index) =>
          <MapItem key={entry.path} entry={entry} actions={actions} layout="grid"
            style={{ left: index % columns * tileWidth, width: tileWidth - MAP_GAP,
              top: rows.offsetTop + Math.floor(index / columns) * stride, height: stride - MAP_GAP }} />)}
      </div> : <>
        {blocks.map(({ x, y, w, h }, i) => <MapItem key={entries[i].path} entry={entries[i]}
          layout="block" actions={actions} total={total} style={{ left: x, top: y, width: w, height: h }} />)}
        {hasShelf && <section className="map-shelf" data-compact={!previews} data-linked={!!active && !linked} style={{ height: shelfHeight }}>
          <div className="shelf-heading">
            {previews > 0 && <h3>Smaller items <span>{formatSize(total - shown)}</span></h3>}
            {remaining > previews && <button type="button" ref={more} disabled={scanning}
              aria-label={'View ' + remaining.toLocaleString() + ' smaller items'}
              onClick={() => openSmaller(blocks.length)}>
              {previews ? 'View all ' + remaining.toLocaleString()
                : remaining.toLocaleString() + (remaining === 1 ? ' smaller item' : ' smaller items') + ' · ' + formatSize(total - shown)}
              <ChevronRight size={14} />
            </button>}
          </div>
          {previews > 0 && <div className="map-preview">
            {entries.slice(blocks.length, blocks.length + previews).map(entry =>
              <MapItem key={entry.path} entry={entry} actions={actions} layout="small" />)}
          </div>}
        </section>}
      </>}
    </div>
  </>
}
