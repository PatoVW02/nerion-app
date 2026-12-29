import React, { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { BottomBar } from './BottomBar'
import { ScanningLoader } from './ScanningLoader'
import { Toolbar } from './Toolbar'

const noop = () => {}
function controls(scanName: string, view: 'overview' | 'map', scanning: boolean, scannedCount = 0) {
  return renderToStaticMarkup(createElement(BottomBar, {
    scanName, view, scanning, scannedCount, estimatedItems: null, canRescan: true, premium: true, cleaning: false,
    onView: noop, onScan: noop, onCancelScan: noop, onOptions: noop, onSmartClean: noop,
  }))
}

describe('scan activity', () => {
  // Vitest runs outside the renderer’s JSX plugin.
  beforeAll(() => {
    vi.stubGlobal('React', React)
    vi.stubGlobal('navigator', { platform: 'MacIntel' })
  })
  afterAll(() => { vi.unstubAllGlobals() })

  it.each(['Quick Scan', 'Deep Scan'])('keeps %s visible and cancellable in either view', scanName => {
    const title = renderToStaticMarkup(createElement(Toolbar, { onSettingsOpen: noop }))
    expect(title).toContain('Open Settings')
    expect(title).not.toMatch(/progressbar|in progress|items checked/)
    for (const view of ['overview', 'map'] as const) {
      const running = controls(scanName, view, true)
      expect(running).toContain('role="progressbar"')
      expect(running).toContain('aria-label="' + scanName + ' progress"')
      expect(running).toContain('Estimating…')
      expect(running).toContain('Cancel scan')
      expect(running).not.toMatch(/Scan again|aria-valuenow/)
      const idle = controls(scanName, view, false)
      expect(idle).not.toMatch(/progressbar|Estimating|Cancel scan|scan-live/)
      expect(idle).toContain('Scan again')
    }
  })

  it('keeps the count out of the announcement and handles single items', () => {
    expect(controls('Quick Scan', 'map', true)).toContain('Reading folders…')
    expect(controls('Quick Scan', 'map', true, 1)).toContain('1 item checked')
    const live = controls('Deep Scan', 'overview', true, 203)
    expect(live).toContain('203 items checked')
    expect(live).toMatch(/role="status">Deep Scan.*?in progress/)
    expect(live).not.toMatch(/aria-live|role="status">[^<]*203/)
  })

  it('offers exploration from the running overview without repeating the count', () => {
    const loader = renderToStaticMarkup(createElement(ScanningLoader, { folderName: '7 folders', onExplore: noop }))
    expect(loader).toContain('Explore storage map')
    expect(loader).toContain('7 folders')
    expect(loader).not.toMatch(/items checked|Reading folders/)
    expect(renderToStaticMarkup(createElement(ScanningLoader, { folderName: 'Library' }))).not.toContain('Explore storage map')
  })
})
