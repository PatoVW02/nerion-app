import React, { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { BottomBar } from './BottomBar'
import { ScanningLoader } from './ScanningLoader'
import { Toolbar } from './Toolbar'

const noop = () => {}
function titleBar(scanName: string | null, scannedCount = 0) {
  return renderToStaticMarkup(createElement(Toolbar, { scanName, scannedCount, onSettingsOpen: noop }))
}
function controls(scanName: string, view: 'overview' | 'map', scanning: boolean) {
  return renderToStaticMarkup(createElement(BottomBar, {
    scanName, view, scanning, canRescan: true, premium: true, cleaning: false,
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
    const title = titleBar(scanName)
    expect(title).toContain('role="status">' + scanName + ' in progress')
    expect(title).toContain('scan-sweep')
    expect(title).toContain('Open Settings')
    expect(titleBar(null, 203)).not.toMatch(/in progress|scan-sweep|items checked/)
    for (const view of ['overview', 'map'] as const) {
      const running = controls(scanName, view, true)
      expect(running).toContain('role="timer"')
      expect(running).toContain('Cancel scan')
      expect(running).not.toMatch(/Scan again|in progress/)
      const idle = controls(scanName, view, false)
      expect(idle).not.toMatch(/in progress|role="timer"|Cancel scan/)
      expect(idle).toContain('Scan again')
    }
  })

  it('keeps the changing count outside the screen reader announcement', () => {
    expect(titleBar('Quick Scan')).toContain('Reading folders…')
    expect(titleBar('Quick Scan', 1)).toContain('1 item checked')
    const title = titleBar('Deep Scan', 203)
    expect(title).toContain('203 items checked')
    expect(title).not.toMatch(/aria-valuenow|aria-live|role="status">[^<]*203/)
  })

  it('offers exploration from the running overview without repeating the count', () => {
    const loader = renderToStaticMarkup(createElement(ScanningLoader, { folderName: '7 folders', onExplore: noop }))
    expect(loader).toContain('Explore storage map')
    expect(loader).toContain('7 folders')
    expect(loader).not.toMatch(/items checked|Reading folders/)
    expect(renderToStaticMarkup(createElement(ScanningLoader, { folderName: 'Library' }))).not.toContain('Explore storage map')
  })
})
