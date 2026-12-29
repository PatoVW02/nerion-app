import { useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { Minus, Plus, RotateCcw } from 'lucide-react'
import type { DiskEntry } from '../types'
import { formatSize } from '../utils/format'
import { MAP_CONTROLS, mapLayout, share, tileGap } from '../utils/storage-map'
import { normalizeUiPath } from '../utils/path'
import { MapItem, type MapActions } from './MapItems'

interface MapProps {
  entries: DiskEntry[]
  actions: MapActions
}

const shades = ['#315996', '#316788', '#554f97', '#236767', '#3c5475']

function countLabel(count: number) {
  return count.toLocaleString() + (count === 1 ? ' item' : ' items')
}

export function MapCanvas({ entries, actions }: MapProps) {
  const ref = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [dims, setDims] = useState({ w: 0, h: 0 })
  const [manualDetail, setManualDetail] = useState<number | null>(null)
  const automatic = manualDetail === null
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    const observer = new ResizeObserver(([entry]) => {
      if (!entry.contentRect.width || !entry.contentRect.height) return
      setDims({ w: entry.contentRect.width, h: entry.contentRect.height })
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  const { w, h } = dims
  const { blocks, total, at, detail } = useMemo(
    () => mapLayout(entries, w, h, manualDetail), [entries, w, h, manualDetail])
  // When even the largest tile is tiny, use the canvas throughout.
  const controls = blocks.length > MAP_CONTROLS && blocks[0].w * blocks[0].h < 22 * 22 ? 0 : MAP_CONTROLS
  const { active, selectedPaths, partialPaths } = actions
  const activeIndex = active ? entries.indexOf(active) : -1
  const activeBox = blocks[activeIndex]
  const canZoom = entries.length > 1 && entries[0].sizeKB !== entries.at(-1)?.sizeKB

  // Paint very large folders once per layout or selection change. Hover
  // moves a single outline, without repainting every file or reading disk.
  useLayoutEffect(() => {
    const node = canvas.current
    const context = node?.getContext('2d')
    if (!node || !context) return
    const ratio = window.devicePixelRatio || 1
    node.width = Math.round(w * ratio)
    node.height = Math.round(h * ratio)
    context.scale(ratio, ratio)
    for (let i = controls; i < blocks.length; i++) {
      const rect = blocks[i]
      const space = tileGap(rect)
      const entry = entries[i]
      const selected = selectedPaths.size && selectedPaths.has(entry.path)
      const partial = !selected && partialPaths.size && entry.isDir && partialPaths.has(normalizeUiPath(entry.path))
      context.fillStyle = selected || partial ? '#2272e8' : entry.isDir ? shades[i % shades.length] : i % 2 ? '#414c63' : '#505c74'
      context.fillRect(rect.x + space, rect.y + space, rect.w - space * 2, rect.h - space * 2)
      if (partial && rect.w >= 10 && rect.h >= 8) {
        context.fillStyle = '#fff'
        context.fillRect(rect.x + rect.w / 2 - 3, rect.y + rect.h / 2 - 1, 6, 2)
      }
    }
  }, [blocks, controls, entries, w, h, selectedPaths, partialPaths])

  function entryAt(event: MouseEvent<HTMLCanvasElement>) {
    const index = at(event.nativeEvent.offsetX, event.nativeEvent.offsetY)
    return index >= controls ? entries[index] : undefined
  }

  function step(delta: number) {
    setManualDetail(Math.max(0, Math.min(1, Math.round((detail + delta) * 100) / 100)))
  }

  return <>
    <header className="map-tools">
      <div className="map-readout" title={active?.path}>
        {active ? <>
          <bdi>{active.name}</bdi><strong>{formatSize(active.sizeKB)}</strong>
          <span>{share(active.sizeKB, total)}</span>
        </> : <>
          <strong>{formatSize(total)}</strong>
          <span>{countLabel(entries.length)}</span>
        </>}
      </div>
      {canZoom && <div className="map-detail">
        <button type="button" className="map-auto" aria-pressed={automatic} aria-label="Automatic detail"
          title={automatic ? 'Auto adjusts small items to fit. Click for exact proportions.' : 'Adjust detail automatically'}
          onClick={() => setManualDetail(automatic ? 0 : null)}>Auto</button>
        <button type="button" disabled={!detail} onClick={() => step(-.1)} aria-label="Reduce detail"
          title="Reduce detail"><Minus size={14} /></button>
        <input type="range" aria-label="Disk map zoom" title="Enlarge smaller items" min={0} max={1} step={.01}
          aria-valuetext={(automatic ? 'Automatic, ' : '') + (detail ? Math.round(detail * 100) + '% detail, smaller items enlarged' : 'Proportional sizes')}
          value={detail} onChange={e => setManualDetail(Number(e.target.value))} />
        <button type="button" disabled={detail >= 1} onClick={() => step(.1)} aria-label="Enlarge smaller items"
          title="Enlarge smaller items"><Plus size={14} /></button>
        <button type="button" className="map-reset" onClick={() => setManualDetail(0)} disabled={!detail}
          aria-label="Restore proportional sizes" title="Restore proportional sizes">
          <RotateCcw size={13} />
        </button>
      </div>}
    </header>
    <div className="map-stage" aria-label="Storage by size" role="group" ref={ref}>
      {blocks.length > controls && <canvas ref={canvas} aria-hidden="true"
        onMouseMove={e => actions.highlight(entryAt(e) ?? null)}
        onMouseLeave={() => actions.highlight(null)}
        onClick={e => {
          const entry = entryAt(e)
          if (entry) actions.onNavigate(entry)
        }}
        onContextMenu={e => {
          e.preventDefault()
          const entry = entryAt(e)
          if (entry) actions.onContextMenu(entry, e.clientX, e.clientY)
        }} />}
      {blocks.slice(0, controls).map((box, i) => {
        const space = tileGap(box)
        const width = box.w - space * 2, height = box.h - space * 2
        return <MapItem key={entries[i].path} entry={entries[i]} layout="block" actions={actions} total={total}
          style={{ left: box.x + space, top: box.y + space, width, height,
            borderRadius: Math.min(11, width * .16, height * .16) }} />
      })}
      {activeBox && activeIndex >= controls && <div className="map-outline" style={{
        left: activeBox.x, top: activeBox.y, width: activeBox.w, height: activeBox.h,
      }} />}
      {activeBox && active && (activeIndex >= controls || activeBox.w < 118 || activeBox.h < 68) &&
        <div className="map-hint" aria-hidden="true" style={{
          left: Math.max(0, Math.min(w - 204, activeBox.x + activeBox.w / 2 - 102)),
          top: Math.max(0, Math.min(h - 76, activeBox.y >= 76 ? activeBox.y - 76 : activeBox.y + activeBox.h + 3)),
        }}>
          <bdi>{active.name}</bdi>
          <span>{formatSize(active.sizeKB)} · {share(active.sizeKB, total)}</span>
        </div>}
    </div>
  </>
}
