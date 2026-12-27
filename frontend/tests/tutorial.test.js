import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { renderComponent } from './renderComponent.js'

const report = JSON.parse(readFileSync(new URL('../demo/public/reports/shopping-list.json', import.meta.url), 'utf8'))

function page(visited, changes = {}) {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: { getItem: () => visited, setItem() {} } })
  const shown = { ...report, ...changes }
  return renderComponent('/src/SubwayView.jsx', 'SubwayMap', { subway: shown.subway, report: shown, onShowTests() {} })
}

test('a first visit opens the tutorial at the change', async () => {
  const html = await page(null)
  assert.match(html, /1 of 6/)
  assert.match(html, /Start at the black circle/)
  assert.match(html, /Skip/)
  assert.match(html, /class="[^"]*is-start[^"]*is-pointed/)
})

test('someone who has seen the tutorial can open it again, but is not interrupted', async () => {
  const html = await page('seen')
  assert.doesNotMatch(html, /1 of 6|is-pointed/)
  assert.match(html, /How to read this/)
})

test('the tutorial leaves out the test step when there is no test to run', async () => {
  assert.match(await page(null, { test_suggestions: [] }), /1 of 5/)
})

test('a map without lines has nothing to teach', async () => {
  assert.doesNotMatch(await page(null, { subway: { ...report.subway, stops: [] } }), /1 of|How to read this/)
})

test('blocked browser storage does not break the map or repeat the tutorial', async () => {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('blocked') } })
  const html = await renderComponent('/src/SubwayView.jsx', 'SubwayMap', { subway: report.subway, report, onShowTests() {} })
  assert.doesNotMatch(html, /1 of 6/)
  assert.match(html, /How to read this/)
})
