import React, { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { BottomBar } from './BottomBar'
import { MapScanActivity, ScanningLoader } from './ScanningLoader'

const noop = () => {}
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
    for (const view of ['overview', 'map'] as const) {
      const running = controls(scanName, view, true)
      expect(running).toContain('role="status">' + scanName + ' in progress')
      expect(running).toContain('role="timer"')
      expect(running).toContain('Cancel scan')
      expect(running).not.toContain('Scan again')
      const idle = controls(scanName, view, false)
      expect(idle).not.toMatch(/in progress|role="timer"|Cancel scan|scan-trail/)
      expect(idle).toContain('Scan again')
    }
  })

  it('shows real counts before and after the map fills in without announcing every batch', () => {
    for (const component of [ScanningLoader, MapScanActivity]) {
      const content = (scannedCount: number) => renderToStaticMarkup(createElement(component, { scannedCount }))
      expect(content(0)).toContain('Reading folders…')
      expect(content(1)).toContain('1 item checked')
      expect(content(203)).toContain('203 items checked')
      expect(content(203)).not.toMatch(/aria-valuenow|aria-live|role="status"/)
    }
  })
})
