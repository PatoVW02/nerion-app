import { ScanLine } from 'lucide-react'

export function ScanningLoader({ scannedCount = 0, folderName }: { scannedCount?: number; folderName?: string }) {
  return <div className="scan-progress">
    <ScanLine size={32} strokeWidth={1.5} />
    <h2 role="status">Scanning{folderName ? ' ' + folderName : ''}…</h2>
    <div aria-hidden><span /></div>
    <p>{scannedCount ? scannedCount.toLocaleString() + (scannedCount === 1 ? ' item checked' : ' items checked') : 'Reading folders…'}</p>
  </div>
}
