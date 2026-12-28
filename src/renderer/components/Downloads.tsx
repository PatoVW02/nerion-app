import { useState } from 'react'
import { CheckCheck, FolderOpen, Info, LoaderCircle, RefreshCw, ShieldCheck } from 'lucide-react'
import { DOWNLOAD_AGE_DAYS, type DownloadFinding } from '../../shared/downloads'
import type { DiskEntry } from '../types'
import { pathBasename } from '../utils/path'
import { formatSize } from '../utils/format'
import { More, plural } from './CleanupGroupControls'

type Row = { entry: DiskEntry; file: DownloadFinding }
type Props = {
  rows: Row[]; checking: boolean; failed: boolean; limited: boolean; disabled: boolean
  inspectedPath?: string; selected: Set<string>; onCheck: () => void
  onToggle: (path: string) => void; onReveal: (path: string) => void; onInfo: (entry: DiskEntry) => void
}

function DownloadList(props: Props) {
  const [limit, setLimit] = useState(8)
  return <section className="download-section" aria-label="Downloads by size">
    {props.rows.slice(0, limit).map(({ entry, file }) => {
      const { path, name } = entry
      return <div className="download-row" key={path} data-inspected={props.inspectedPath === path}>
        <div>
          <input type="checkbox" disabled={props.disabled} aria-label={'Select ' + name}
            checked={props.selected.has(path)} onChange={() => props.onToggle(path)} />
          <button type="button" className="download-name" title={path} onClick={() => props.onInfo(entry)}>
            <strong>{name}</strong><Info size={13} />
          </button>
          <span>{formatSize(entry.sizeKB)}</span>
          <button type="button" className="icon-action" title="Show in folder" aria-label={'Show in folder ' + name}
            onClick={() => props.onReveal(path)}><FolderOpen size={15} /></button>
        </div>
        {file.kind === 'duplicate' ? <button type="button" className="download-kept" title={file.keeper}
          aria-label={'Show the copy you’re keeping ' + pathBasename(file.keeper)} onClick={() => props.onReveal(file.keeper)}>
          <CheckCheck size={14} />Duplicate · Keeping <span>{pathBasename(file.keeper)}</span>
        </button> : <p>{file.kind === 'partial' ? 'Possibly unfinished' : file.kind === 'image' ? 'Check disk image' : 'Older installer'}
          {' · Unchanged for ' + plural(file.ageDays, 'day')}</p>}
      </div>
    })}
    <More remaining={props.rows.length - limit} onClick={() => setLimit(v => v + 8)} />
  </section>
}

export function Downloads(props: Props) {
  const { checking, failed, limited, rows, onCheck } = props
  return <div className="group-browser download-browser">
    <div className="download-status">
      <span><ShieldCheck size={15} />You choose what to remove</span>
      {!checking && <button type="button" onClick={onCheck}><RefreshCw size={13} />Check again</button>}
    </div>
    {checking ? <p role="status"><LoaderCircle size={14} className="animate-spin" /> Checking files on this device…</p>
      : failed ? <p role="alert">Couldn’t check Downloads. Check folder access and try again.</p>
      : <>
        {rows.length ? <DownloadList {...props} />
          : <div className="download-empty">
            <strong>{limited ? 'No matches in the files checked' : 'Nothing to review'}</strong>
            <p>Nerion won’t select personal files just because they’re old.</p>
          </div>}
        {limited && <p className="limited-scan">Nerion couldn’t check some files or folders.</p>}
        <p className="download-policy">Checked on this device. Installers and unfinished downloads need {DOWNLOAD_AGE_DAYS}+ days without changes.</p>
      </>}
  </div>
}
