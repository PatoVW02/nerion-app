import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AlertTriangle, Check, ChevronDown, ChevronRight, File, Folder, FolderOpen, HardDrive, Info, LoaderCircle, LockKeyhole, Trash2, X } from 'lucide-react'
import type { DownloadFinding } from '../../shared/downloads'
import type { CleanupPreview, DeleteBatchResult } from '../../shared/contracts'
import type { DiskEntry } from '../types'
import { formatSize } from '../utils/format'
import { normalizeUiPath } from '../utils/path'
import { reviewGroups, reviewTotals, type ReviewRequest, type ReviewRow } from '../utils/cleanup-review'
import { displayPath, plural } from './CleanupGroupControls'
import './review.css'

type Tree = ReadonlyMap<string, readonly DiskEntry[]>
type Group = ReturnType<typeof reviewGroups>[number]
type Preview = { groups: Group[]; mode: boolean }

interface ReviewPanelProps {
  request: ReviewRequest
  tree: Tree
  homeDir: string | null
  partial: boolean
  isPremium: boolean
  deleteImmediately: boolean
  remainingQuota: number
  onConfirm: (paths: string[], reviewedMode: boolean, checks: DownloadFinding[]) => Promise<DeleteBatchResult>
  onCancel: () => void
  onDone: () => void
  onUpgradeClick: () => void
}

const size = (bytes: number) => bytes ? formatSize(Math.ceil(bytes / 1024)) : '0 KB'
const actions = { trash: 'Move to Trash', permanent: 'Delete permanently', unavailable: 'Skip' }
const source = { overview: 'Scan overview', smart: 'Smart Clean', files: 'File selection', background: 'Background scan' }

function Box({ label, checked, partial, disabled, onChange }: {
  label: string; checked: boolean; partial?: boolean; disabled?: boolean; onChange: () => void
}) {
  return <input type="checkbox" ref={el => { if (el) el.indeterminate = !!partial }}
    aria-label={label} checked={checked} disabled={disabled} onChange={onChange} />
}

function FileRow({ row, tree, checked, covered, toggle, amount }: {
  amount: number; row: ReviewRow; tree: Tree; checked: boolean; covered: boolean; toggle: () => void
}) {
  const [open, setOpen] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const { entry, path, problem, contentsOnly } = row
  const Icon = entry.isDir ? Folder : File
  const children = open && entry.isDir && !row.link ? tree.get(normalizeUiPath(path)) : null
  const label = problem || (covered ? 'Included with the selected parent' : contentsOnly ? 'All contents · folder stays'
    : row.link ? 'Link only · target stays' : entry.isDir ? 'Entire folder' : 'File')
  return <div className="review-item" data-checked={checked}>
    <div className="review-line">
      <Box label={'Select ' + path} checked={checked} disabled={!!problem || covered} onChange={toggle} />
      <button className="review-toggle" type="button" aria-expanded={open} title={path} onClick={() => setOpen(!open)}>
        <Icon size={15} />
        <span className="review-name"><strong>{row.displayName ? row.displayName + ' · ' + entry.name.slice(0, 6) : entry.name || path}</strong>
          <small className={contentsOnly || problem ? 'review-warning' : ''}>{label}</small>
        </span>
        {!problem && !covered && <span className="review-amount">{row.fallback ? '≈ ' : ''}{size(amount)}</span>}
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>
    </div>
    {open && <div className="review-detail">
      <div><code>{displayPath(path)}</code>
        <button type="button" className="icon-action" title="Show in folder" aria-label={'Reveal ' + path}
          onClick={() => window.electronAPI.revealInFileManager(path).catch(() => setUnavailable(true))}>
          <FolderOpen size={15} />
        </button>
      </div>
      {unavailable && <p role="status">Couldn’t reveal this location.</p>}
      {contentsOnly && <p className="review-warning">This includes everything in the folder when you confirm.</p>}
      {row.detail && <p>{row.detail}</p>}
      {row.shared && <p>Other names point to this same file. It only frees space when you remove them all.</p>}
      {row.fallback && <p>Nerion couldn’t check the whole folder again. This size comes from the last scan.</p>}
      {!!children?.length && <p>Scanned contents · {children.slice(0, 4).map(e => e.name).join(', ')}
        {children.length > 4 && ' and ' + (children.length - 4).toLocaleString() + ' more'}</p>}
    </div>}
  </div>
}

function GroupRows({ group, tree, selected, covered, amounts, change, initial }: {
  amounts: ReadonlyMap<string, number>
  group: Group; tree: Tree; selected: Set<string>; covered: Set<string>; initial: boolean
  change: (rows: ReviewRow[], value: boolean) => void
}) {
  const [open, setOpen] = useState(initial)
  const [limit, setLimit] = useState(10)
  const rows = group.rows
  const allowed = rows.filter(r => !r.problem && !covered.has(r.path))
  const chosen = allowed.filter(r => selected.has(r.path))
  const count = chosen.length
  const all = allowed.length > 0 && count === allowed.length
  const off = group.disposition === 'unavailable'
  const sample = off ? rows : chosen
  return <section className="review-group" data-disposition={group.disposition}>
    <div className="review-line">
      {off ? <LockKeyhole size={15} /> : <Box label={'Select group ' + group.title} disabled={!allowed.length}
        checked={all} partial={!all && count > 0} onChange={() => change(all ? rows : allowed, !all)} />}
      <button className="review-toggle" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="review-name"><strong>{group.title}</strong>
          <small>{off ? plural(rows.length, 'item') : count + ' of ' + rows.length + ' selected'}
            {!off && <span> · {actions[group.disposition]}</span>}
          </small>
        </span>
        {!off && count > 0 && <span className="review-amount">{chosen.some(r => r.fallback) && '≈ '}
          {size(chosen.reduce((sum, row) => sum + (amounts.get(row.path) ?? 0), 0))}</span>}
        {!off && !count && allowed.length > 0 && !allowed.some(row => row.shared?.length) &&
          <span className="review-amount">{allowed.some(r => r.fallback) && '≈ '}
            {size(allowed.reduce((sum, row) => sum + row.bytes, 0))} in group</span>}
        {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
      </button>
    </div>
    <p className="review-why">{group.why}</p>
    {!open && sample.length > 0 && <div className="review-sample">
      <span>{sample.slice(0, 3).map(r => r.entry.name).join(', ')}</span>
      {sample.length > 3 && <span>+{(sample.length - 3).toLocaleString()} more</span>}
    </div>}
    {open && <div className="review-list">
      {rows.slice(0, limit).map(row => <FileRow key={row.path} row={row} tree={tree} amount={amounts.get(row.path) ?? row.bytes}
        checked={!row.problem && (covered.has(row.path) || selected.has(row.path))} covered={covered.has(row.path)}
        toggle={() => change([row], !selected.has(row.path))} />)}
      {limit < rows.length && <button type="button" className="review-link" onClick={() => setLimit(n => n + 25)}>
        Show {Math.min(25, rows.length - limit)} more · {rows.length - limit} left
      </button>}
    </div>}
  </section>
}

function Receipt({ result, done, retry }: { result: DeleteBatchResult; done: () => void; retry: (paths: string[]) => void }) {
  const issues = result.items.filter(item => item.status === 'failed' || item.status === 'protected' || item.status === 'skipped')
  const failed = issues.filter(i => i.status === 'failed').map(i => i.requestedPath)
  const missing = result.items.filter(i => i.status === 'already-missing').length
  const moved = result.items.some(i => i.operations.some(o => o.status === 'moved-to-trash'))
  const removed = result.items.some(i => i.operations.some(o => o.status === 'permanently-removed'))
  const partial = !!issues.length || !!result.error
  const Icon = partial ? AlertTriangle : Check
  return <div className="review-receipt scrollbar-dark" role="status">
    <Icon size={30} className={partial ? 'review-warning' : 'review-good'} />
    <h2 id="review-deletion-title">{partial ? 'Some items were skipped' : moved || removed ? 'Cleanup complete' : 'No items removed'}</h2>
    {removed && <p>Estimated space recovered · <strong>{size(result.reclaimedBytes)}</strong></p>}
    {moved && <p><strong>{size(result.movedToTrashBytes)}</strong> moved to Trash. Empty Trash to free up that space.</p>}
    {missing > 0 && <p>Already missing · {plural(missing, 'item')}</p>}
    {partial && <details><summary>See what happened</summary>
      {issues.length ? issues.map(i => <p key={i.requestedPath}>{displayPath(i.requestedPath)} · {i.error || i.status}</p>) : result.error}
    </details>}
    {result.error?.toLowerCase().includes('permission') && <button className="review-link" onClick={async () => {
      const url = (await window.electronAPI.getPlatformInfo()).fullDiskAccessSettingsUrl
      if (url) await window.electronAPI.openExternal(url)
    }}>Open file access settings</button>}
    {!!failed.length && <button className="review-link" onClick={() => retry(failed)}>Review failed items</button>}
    <button className="review-commit" onClick={done}>Done</button>
  </div>
}

export function ReviewPanel({ request, tree, homeDir, partial, isPremium, remainingQuota, deleteImmediately,
  onConfirm, onCancel, onDone, onUpgradeClick }: ReviewPanelProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [batch, setBatch] = useState(request)
  const [preview, setPreview] = useState<Preview>()
  const [error, setError] = useState('')
  const [selected, setSelected] = useState(new Set<string>())
  const [acknowledged, setAcknowledged] = useState(false)
  const [result, setResult] = useState<DeleteBatchResult>()
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState('')
  const [attempt, setAttempt] = useState(0)
  const sending = useRef(false)

  useEffect(() => {
    const element = dialog.current!
    element.showModal()
    return () => element.close()
  }, [])

  useEffect(() => {
    let active = true
    setError('')
    setPreview(undefined)
    setAcknowledged(false)
    const prepare = async () => {
      const check: CleanupPreview = await window.electronAPI.previewCleanup(batch.entries.map(e => e.path), batch.checks ?? [])
      if (!active) return
      const groups = reviewGroups(batch, check, homeDir)
      setSelected(new Set<string>(batch.startUnchecked ? [] : groups.flatMap(g => g.disposition === 'unavailable' ? [] : g.rows.map(i => i.path))))
      setPreview({ groups, mode: check.deleteImmediately })
    }
    prepare().catch(() => { if (active) setError('Nerion couldn’t check your choices. No files were changed.') })
    return () => { active = false }
  }, [batch, homeDir, attempt])

  const rows = useMemo(() => preview?.groups.flatMap(g => g.rows) ?? [], [preview])
  const available = useMemo(() => rows.filter(r => r.disposition !== 'unavailable'), [rows])
  const totals = useMemo(() => reviewTotals(rows, selected), [rows, selected])
  const { now, later, permanent, trash, targets, covered } = totals
  const all = available.every(r => selected.has(r.path) || covered.has(r.path))
  const overQuota = !isPremium && targets.length > remainingQuota
  const change = (items: ReviewRow[], on: boolean) => {
    setAcknowledged(false)
    setSelected(old => {
      const next = new Set(old)
      for (const item of items) {
        if (on) next.add(item.path)
        else next.delete(item.path)
      }
      return next
    })
  }
  const confirm = async () => {
    if (overQuota) return onUpgradeClick()
    if (!preview || !targets.length || sending.current || (permanent && !acknowledged)) return
    sending.current = true
    setRunning(true)
    setError('')
    setProgress('')
    const stop = window.electronAPI.onTrashProgress(p => setProgress(displayPath(p.path)))
    try {
      const receipt = await onConfirm(targets.map(t => t.path), preview.mode, batch.checks ?? [])
      setResult(receipt)
    } catch {
      setError('Couldn’t finish cleanup. Close this review and check your selection again.')
      setAcknowledged(false)
    } finally {
      stop()
      sending.current = false
      setRunning(false)
    }
  }
  const dismiss = () => {
    if (!running) (result || batch !== request ? onDone : onCancel)()
  }
  const retry = (paths: string[]) => {
    const failed = new Set(paths)
    setBatch({ ...batch, entries: batch.entries.filter(e => failed.has(e.path)) })
    setPreview(undefined)
    setResult(undefined)
  }
  const label = permanent ? trash ? <>Move {trash} to Trash<br />Delete {permanent} permanently</> : 'Delete permanently' : 'Move to Trash'
  return createPortal(<dialog ref={dialog} className="review-window" aria-labelledby="review-deletion-title"
    onCancel={e => { e.preventDefault(); dismiss() }}>
    {result ? <Receipt result={result} done={onDone} retry={retry} /> : <>
      <header className="review-heading">
        <h2 id="review-deletion-title">Review cleanup</h2>
        <span>{source[batch.source]}</span>
        <button type="button" className="icon-action" aria-label="Close review" disabled={running} onClick={dismiss}><X size={18} /></button>
      </header>
      {running ? <div className="review-receipt" role="status">
        <LoaderCircle size={24} className="animate-spin" />
        <h3>Cleaning {plural(targets.length, 'item')}…</h3><p>{progress}</p>
      </div> : !preview ? <div className="review-receipt" role="status">
        {error ? <><p>{error}</p><button type="button" className="review-link" onClick={() => setAttempt(n => n + 1)}>Try again</button></>
          : <><LoaderCircle size={22} className="animate-spin" />Checking sizes and access…</>}
      </div> : <div className="review-columns">
        <div className="review-files">
          <div className="review-toolbar">
            <strong>{targets.length.toLocaleString()} selected{targets.length > 0 && ' · ' + size(now + later) + ' total'}</strong>
            {available.length > 0 && <button type="button" className="review-link" onClick={() => change(available, !all)}>
              {all ? 'Deselect all' : 'Select all'}
            </button>}
          </div>
          <div className="review-groups scrollbar-dark">
            {!rows.length && <p>There are no items to review.</p>}
            {preview.groups.map((group, index) => <GroupRows key={group.id} group={group} tree={tree}
              initial={preview.groups.length === 1 || rows.length <= 3 || (index === 0 && group.rows.length <= 3)}
              amounts={totals.amounts} selected={selected} covered={covered} change={change} />)}
          </div>
        </div>
        <aside className="review-summary" aria-label="Space and confirmation">
          <div className="review-breakdown scrollbar-dark">
            <h3><HardDrive size={16} /> Estimated recovery</h3>
            <div aria-live="polite" aria-atomic="true">
              {trash > 0 && !permanent ? <>
                <div className="review-now"><strong>{size(later)}</strong><br />after emptying Trash</div>
                <div className="review-later">{size(0)} freed immediately</div>
              </> : <>
                <div className="review-now"><strong>{size(now)}</strong> freed immediately</div>
                {trash > 0 && <div className="review-later"><strong>+ {size(later)}</strong> after emptying Trash</div>}
              </>}
            </div>
            <div className="review-actions">
              {trash > 0 && <div><Trash2 size={15} />To Trash <strong>{plural(trash, 'item')}</strong></div>}
              {permanent > 0 && <div className="review-danger"><AlertTriangle size={15} />Permanent <strong>{plural(permanent, 'item')}</strong></div>}
              {!targets.length && <p>Choose items to see what you can recover.</p>}
            </div>
            {permanent > 0 && <p className="review-warning">{preview.mode
              ? 'Your settings skip Trash.' : 'Items already in Trash will be deleted permanently.'}</p>}
            {preview.mode !== deleteImmediately && <p>Using the latest saved cleanup setting.</p>}
            {partial && <p className="review-warning">Some files couldn’t be checked. Sizes may be incomplete.</p>}
            {targets.some(r => r.contentsOnly) && <p className="review-warning">Nerion will empty the marked folders and keep the folders themselves.</p>}
            {targets.some(r => r.fallback) && <p>≈ marks a size from the last scan.</p>}
            {!!targets.length && <details className="review-math">
              <summary><Info size={14} />How this is estimated</summary>
              <p>Nerion counts each folder once and uses the last scan for large folders. Shared files, saved copies and recent changes can affect how much space you get back.</p>
              {!!covered.size && <p>{plural(covered.size, 'item')} already counted in a selected folder.</p>}
              {targets.some(r => r.shared) && <p>A file with several names counts once. You only get the space back after removing every name, including any in the Trash.</p>}
            </details>}
          </div>
          <footer className="review-footer">
            {error && <p className="review-danger" role="alert">{error}</p>}
            {overQuota ? <p className="review-warning">You have {Math.max(0, remainingQuota)} free removals left this month. Deselect {targets.length - Math.max(0, remainingQuota)} or upgrade.</p>
              : permanent > 0 && <label className="review-ack">
                <input type="checkbox" checked={acknowledged} onChange={e => setAcknowledged(e.target.checked)} />
                <span>I understand that permanent deletion can’t be undone.</span>
              </label>}
            <button type="button" className="review-commit" data-danger={permanent > 0 && !overQuota}
              disabled={!targets.length || (!overQuota && (!!error || (permanent > 0 && !acknowledged)))}
              onClick={confirm}>{overQuota ? 'View Premium' : label}</button>
            <button type="button" className="review-cancel" onClick={dismiss}>Cancel</button>
          </footer>
        </aside>
      </div>}
    </>}
  </dialog>, document.body)
}
