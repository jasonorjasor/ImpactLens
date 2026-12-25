import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { renderComponent } from './renderComponent.js'

const read = (path) => JSON.parse(readFileSync(new URL(`../demo/${path}`, import.meta.url), 'utf8'))
const examples = read('examples.json')

test('every demo example opens on its own pull request and map', async () => {
  for (const example of examples) {
    const report = read(`public/reports/${example.id}.json`)
    const html = await renderComponent('/demo/Demo.jsx', 'default', { example, report })
    assert.match(html, /aria-label="Subway map"/)
    assert.ok(html.includes(report.subway.title), example.id)
    assert.ok(html.includes(`<code>${report.test_suggestions[0].path}</code>`), example.id)
    const tests = await renderComponent('/src/App.jsx', 'Report', { report })
    assert.match(tests, /aria-label="Test map"/)
    assert.match(tests, /Run first</)
    assert.ok(html.includes(`href="${example.url}/files"`), example.id)
    assert.ok(html.includes(`href="#${example.id}" aria-current="true"`), example.id)
  }
})

test('the numbers in the demo titles match the saved reports', () => {
  for (const { id, title } of examples) {
    const report = read(`public/reports/${id}.json`)
    const [, files] = title.match(/(\d+) test files/) || []
    if (files) assert.equal(report.test_suggestions.length, Number(files), id)
  }
})

test('the demo says when an example cannot be loaded', async () => {
  const html = await renderComponent('/demo/Demo.jsx', 'default', { example: examples[0], error: 'This example could not be loaded.' })
  assert.match(html, /role="alert">This example could not be loaded/)
  assert.doesNotMatch(html, /Loading the example/)
})

test('a shared link to the demo shows a picture that exists', () => {
  const page = readFileSync(new URL('../demo/index.html', import.meta.url), 'utf8')
  const image = page.match(/property="og:image" content="https:\/\/jasonorjasor\.github\.io\/ImpactLens\/([^"]+)"/)
  assert.ok(image)
  assert.ok(existsSync(new URL(`../demo/public/${image[1]}`, import.meta.url)))
})
