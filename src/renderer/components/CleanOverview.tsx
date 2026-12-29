import { Braces, ChevronRight, Download, Files, HardDrive, Layers3, LockKeyhole, ScanLine } from 'lucide-react'
import type { CleanupPriority } from '../utils/cleanup-order'
import { formatSize } from '../utils/format'

export const categories = {
  standard: { title: 'Standard cleanup', icon: HardDrive },
  caches: { title: 'Build & app caches', icon: Layers3 },
  projects: { title: 'Developer projects', icon: Braces },
  downloads: { title: 'Downloads', icon: Download },
  leftovers: { title: 'App leftovers', icon: Files },
  security: { title: 'Security review', icon: ScanLine },
}

export type Category = keyof typeof categories
export type CategoryRow = {
  id: Category
  priority: CleanupPriority
  amount?: number
  description: string
  selected: number
}

export function CleanOverview({ rows, open, premium }: {
  rows: CategoryRow[]; open: (key: Category) => void; premium: boolean
}) {
  return <div className="clean-overview">
    <div className="category-head"><span>Category</span><span>Size found</span></div>
    <nav aria-label="Cleanup categories">
      {rows.map(({ id, amount, description, selected }) => {
        const { icon: Icon, title } = categories[id]
        return <button type="button" key={id} onClick={() => open(id)} className="category-link" data-category={id} data-selected={premium && selected > 0}>
          <span className="category-symbol"><Icon size={18} strokeWidth={1.75} /></span>
          <span className="category-content">
            <strong>{title}</strong>
            <small>{description}</small>
          </span>
          <span className="category-size">
            {amount !== undefined && formatSize(amount)}
            {premium && selected > 0 && <small>{selected.toLocaleString()} selected</small>}
          </span>
          {premium ? <ChevronRight size={15} aria-hidden /> : <LockKeyhole size={14} aria-label="Unlock Smart Clean" />}
        </button>
      })}
    </nav>
    {!premium && <p className="category-note">Preview only. Unlock Premium to review and clean these files.</p>}
  </div>
}
