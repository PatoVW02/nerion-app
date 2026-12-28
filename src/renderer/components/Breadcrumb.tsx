import { ChevronLeft, ChevronRight } from 'lucide-react'
import { pathBasename } from '../utils/path'

interface BreadcrumbProps {
  stack: string[]
  quick: boolean
  onNavigate: (index: number) => void
}

export function Breadcrumb({ stack, quick, onNavigate }: BreadcrumbProps) {
  return <div className="map-heading">
    <nav aria-label="Folder path">
      <button type="button" title="Up one level" aria-label="Up one level" disabled={stack.length < 2}
        onClick={() => onNavigate(stack.length - 2)}><ChevronLeft size={16} /></button>
      {stack.map((path, index) => {
        const current = index === stack.length - 1
        const virtual = quick && index === 0
        const name = virtual ? 'Quick Scan folders' : path === '/' ? 'Startup disk' : pathBasename(path)
        return <span key={index}>
          {index > 0 && <ChevronRight size={12} />}
          <button type="button" onClick={() => onNavigate(index)} disabled={current}
            aria-current={current ? 'location' : undefined} title={virtual ? name : path}><bdi>{name}</bdi></button>
        </span>
      })}
    </nav>
    <p>Open a folder to explore or a file to see its details.</p>
  </div>
}
