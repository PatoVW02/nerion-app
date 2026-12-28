// A miniature storage map. Only the light moves, even between scanner batches.
function ScanGraphic() {
  return <span className="scan-graphic" aria-hidden="true">
    <svg viewBox="0 0 144 108" fill="currentColor">
      <path d="M19 2H10a8 8 0 0 0-8 8v9m123-17h9a8 8 0 0 1 8 8v9M2 89v9a8 8 0 0 0 8 8h9m106 0h9a8 8 0 0 0 8-8v-9"
        fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
      <rect x="12" y="12" width="71" height="51" rx="6" opacity=".76" />
      <rect x="87" y="12" width="45" height="29" rx="5" opacity=".4" />
      <rect x="87" y="45" width="45" height="51" rx="6" opacity=".62" />
      <rect x="12" y="67" width="28" height="29" rx="5" opacity=".32" />
      <rect x="44" y="67" width="39" height="29" rx="5" opacity=".5" />
    </svg>
    <span className="scan-beam" />
  </span>
}

function scanCount(count: number) {
  if (!count) return 'Reading folders…'
  return count.toLocaleString() + (count === 1 ? ' item checked' : ' items checked')
}

export function MapScanActivity({ scannedCount }: { scannedCount: number }) {
  return <div className="map-scan-activity">
    <ScanGraphic />
    <span>{scanCount(scannedCount)}</span>
  </div>
}

export function ScanningLoader({ scannedCount, folderName }: { scannedCount: number; folderName?: string }) {
  return <div className="scan-progress scan-loading">
    <ScanGraphic />
    <h2 title={folderName}>Scanning{folderName && <> <bdi>{folderName}</bdi></>}…</h2>
    <p>{scanCount(scannedCount)}</p>
  </div>
}
