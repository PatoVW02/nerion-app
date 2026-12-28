export type PanelName = 'clean' | 'info'
export type Inspection = {
  path: string
  selected: boolean
  blocked?: string
  toggle?: () => void
  detail?: string
  category?: string
  cacheDays?: number
}

export function dockLayout(viewport: number, both: boolean, single: number, double: number, portion: number) {
  const paired = both && viewport >= 1040
  const min = paired ? 680 : 332
  const max = Math.max(min, Math.min(viewport - 340, paired ? 990 : 620))
  const width = Math.max(min, Math.min(max, paired ? double : single))
  const clean = Math.max(344, Math.min(width - 332, Math.round(width * portion)))
  return { paired, tabs: both && !paired, width, clean, min, max }
}
