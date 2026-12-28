import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Info, Sparkles } from 'lucide-react'
import { dockLayout, type PanelName } from '../utils/inspector'
import './inspector.css'

interface Props {
  clean: ReactNode
  info: ReactNode
  active: PanelName
  onActivate: (name: PanelName) => void
}

export function InspectorDock({ clean, info, active, onActivate }: Props) {
  const [viewport, setViewport] = useState(window.innerWidth)
  const [single, setSingle] = useState(416)
  const [double, setDouble] = useState(772)
  const [portion, setPortion] = useState(.535)
  const dock = useRef<HTMLElement>(null)
  const { paired, tabs, width, min, max, clean: left } = dockLayout(viewport, !!clean && !!info, single, double, portion)
  const size = paired ? setDouble : setSingle
  useEffect(() => {
    const resize = () => setViewport(window.innerWidth)
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  const separator = (inside: boolean) => {
    const low = inside ? 344 : min
    const high = inside ? width - 332 : max
    const current = inside ? left : width
    const change = (x: number) => {
      const next = Math.max(low, Math.min(high, x))
      if (inside) setPortion(next / width)
      else size(next)
    }
    return <div className={'dock-divider' + (inside ? ' between' : '')}
      role="separator" aria-orientation="vertical" tabIndex={0}
      aria-label={inside ? 'Resize Smart Clean and Info' : 'Resize side panel'}
      aria-valuemin={low} aria-valuemax={high} aria-valuenow={current}
      title="Drag to resize · Double-click to reset"
      onDoubleClick={() => inside ? setPortion(.535) : size(paired ? 772 : 416)}
      onKeyDown={event => {
        if (!['Home', 'End', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return
        event.preventDefault()
        change(event.key === 'Home' ? low : event.key === 'End' ? high
          : current + (event.key === 'ArrowLeft' ? -16 : 16) * (inside ? 1 : -1))
      }}
      onPointerDown={event => {
        if (event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={event => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId) || !dock.current) return
        const rect = dock.current.getBoundingClientRect()
        change(inside ? event.clientX - rect.left : rect.right - event.clientX)
      }} />
  }
  return <aside ref={dock} className="inspector-dock" aria-label="Storage tools" style={{ width }}>
    {separator(false)}
    {tabs && <nav className="dock-switch" aria-label="Visible panel">
      <button type="button" aria-pressed={active === 'clean'} onClick={() => onActivate('clean')}>
        <Sparkles size={14} />Smart Clean
      </button>
      <button type="button" aria-pressed={active === 'info'} onClick={() => onActivate('info')}>
        <Info size={14} />Info
      </button>
    </nav>}
    <div className="dock-panes">
      <div className="dock-column" hidden={!clean || (tabs && active !== 'clean')}
        style={paired ? { flex: '0 0 ' + left + 'px' } : undefined}>{clean}</div>
      {paired && separator(true)}
      <div className="dock-column" hidden={!info || (tabs && active !== 'info')}>{info}</div>
    </div>
  </aside>
}
