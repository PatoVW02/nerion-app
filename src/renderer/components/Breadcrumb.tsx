import { useLayoutEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { pathBasename } from '../utils/path'

interface BreadcrumbProps {
  stack: string[]
  quick: boolean
  onNavigate: (index: number) => void
}

export function Breadcrumb({ stack, quick, onNavigate }: BreadcrumbProps) {
  const [target, setTarget] = useState<HTMLElement | null>(null)
  const label = useRef<HTMLDivElement>(null)
  const trail = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const nav = trail.current
    if (nav && nav.scrollWidth > nav.clientWidth) nav.scrollLeft = nav.scrollWidth
  }, [stack])
  const show = (part: HTMLElement) => {
    const text = part.querySelector('bdi')
    setTarget(text && text.scrollWidth > text.clientWidth ? text : null)
  }
  // Measure only the clipped name being inspected. Its overlay never
  // participates in flex sizing, even at the very edges of the window.
  useLayoutEffect(() => {
    const hint = label.current
    if (!target || !hint) return
    const dismiss = () => setTarget(null)
    const position = () => {
      if (!target.isConnected || target.scrollWidth <= target.clientWidth) return dismiss()
      const rect = target.getBoundingClientRect()
      const left = rect.left + (rect.width - hint.offsetWidth) / 2
      hint.style.left = Math.max(8, Math.min(left, window.innerWidth - 8 - hint.offsetWidth)) + 'px'
      hint.style.top = Math.max(4, rect.top - hint.offsetHeight - 6) + 'px'
    }
    position()
    window.addEventListener('resize', position)
    return () => window.removeEventListener('resize', position)
  }, [target, stack])

  return <div className="map-heading">
    <nav ref={trail} aria-label="Folder path" onScroll={() => setTarget(null)}>
      <button type="button" title="Up one level" aria-label="Up one level" disabled={stack.length < 2}
        onClick={() => onNavigate(stack.length - 2)}><ChevronLeft size={16} /></button>
      {stack.map((path, index) => {
        const current = index === stack.length - 1
        const virtual = quick && index === 0
        const name = virtual ? 'Quick Scan folders' : path === '/' ? 'Startup disk' : pathBasename(path)
        return <span key={index + ':' + path} onMouseEnter={e => show(e.currentTarget)} onMouseLeave={() => setTarget(null)}
          onFocus={e => show(e.currentTarget)} onBlur={() => setTarget(null)}
          onKeyDown={e => { if (e.key === 'Escape') setTarget(null) }}>
          {index > 0 && <ChevronRight size={12} />}
          <button type="button" onClick={() => { setTarget(null); onNavigate(index) }} disabled={current}
            aria-current={current ? 'location' : undefined} aria-description={virtual ? undefined : path}><bdi>{name}</bdi></button>
        </span>
      })}
    </nav>
    {target && <div ref={label} aria-hidden="true" className="path-label"><bdi>{target.textContent}</bdi></div>}
    {stack.length < 6 && <p>Open a folder to explore or a file to see its details.</p>}
  </div>
}
