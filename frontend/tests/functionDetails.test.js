import assert from 'node:assert/strict'
import test from 'node:test'
import { changeSize, changeTargets } from '../src/testMap.js'
import { ringScene } from '../src/mapScene.js'
import { findLocation } from '../src/functionFacts.js'
import { renderComponent } from './renderComponent.js'

const diff = {
  added: 1, removed: 1, lines: [
    { kind: 'same', old: 3, new: 3, text: 'def check(user):' },
    { kind: 'removed', old: 4, text: '    return None' },
    { kind: 'added', new: 4, text: '    return "<no>"' },
    { kind: 'skipped', text: '' },
  ],
}
const makeReport = (change = { diff }) => ({
  schema_version: 3, repository_url: 'https://github.com/owner/repo', resolved_commits: { base: 'a'.repeat(40), target: 'b'.repeat(40) },
  changed_python_files: ['app/auth.py'], test_suggestions: [], call_sites: [], evidence_paths: [],
  changed_symbols: [{ id: 'app/auth.py::check', path: 'app/auth.py', qualname: 'check', line_start: 3, line_end: 9, changed_lines: [4], ...change }],
  symbol_locations: [{ source: 'target', id: 'app/auth.py::check', path: 'app/auth.py', qualname: 'check', line_start: 3, line_end: 9,
    signature: 'def check(user: User) -> bool', description: 'Check that a user may sign in.' }],
  historical_impact: { affected_symbols: [], affected_routes: [], related_tests: [] },
})
const lines = (change) => renderComponent('/src/FunctionDetails.jsx', 'ChangedLines', { report: makeReport(change), change: makeReport(change).changed_symbols[0] })

test('the page says what the selected function is before it lists tests', async () => {
  const html = await renderComponent('/src/TestMap.jsx', 'default', { report: makeReport() })
  assert.match(html, /Check that a user may sign in\./)
  assert.ok(html.indexOf('Check that a user') < html.indexOf('No test file is connected'))
})

test('a small change is shown without a click, and a large one is not', async () => {
  const open = (change) => renderComponent('/src/TestMap.jsx', 'default', { report: makeReport(change) })
  const small = await open({ diff })
  assert.match(small, /return None/)
  assert.match(small, /return &quot;&lt;no&gt;&quot;/)
  assert.doesNotMatch(small, /def check\(user\):/)
  assert.match(small, /Show surrounding code</)

  const large = await open({ diff: { ...diff, added: 30 } })
  assert.doesNotMatch(large, /return None/)
  assert.match(large, /See what changed \(\+30 -1\)/)
  assert.match(await open({ diff: { added: 0, removed: 0, lines: [] } }), /See what changed \(code unchanged\)/)
})

test('the changed lines come with the signature only when they do not already show it', async () => {
  const open = (change) => renderComponent('/src/TestMap.jsx', 'default', {
    report: makeReport(change), focus: { source: 'target', root: 'app/auth.py::check', identifier: 'app/auth.py::check' } })
  assert.doesNotMatch(await open({ diff }), /def check\(user: User\) -&gt; bool/)
  assert.match(await open({ diff: { ...diff, lines: diff.lines.slice(1) } }), /def check\(user: User\) -&gt; bool/)
})

test('changed lines keep their numbers and signs, and source text stays text', async () => {
  const html = await lines({ diff })
  assert.match(html, /is-removed"><td class="line-number"><\/td><td class="line-sign">-<\/td>/)
  assert.match(html, /is-added"><td class="line-number">4<\/td><td class="line-sign">\+<\/td>/)
  assert.match(html, /return &quot;&lt;no&gt;&quot;/)
  assert.match(html, /Unchanged lines not shown/)
})

test('a function that only moved is not presented as an edit', async () => {
  const moved = { change_type: 'renamed', diff: { added: 0, removed: 0, lines: [] } }
  assert.equal(changeSize(moved.diff), 'code unchanged')
  assert.match(await lines(moved), /The code inside this function is the same/)
  const selection = changeTargets(makeReport(moved))[0].functions[0]
  assert.equal(ringScene(selection, []).nodes[0].label, 'Moved · code unchanged')
})

test('missing and shortened changes link to the full function', async () => {
  for (const html of [await lines({}), await lines({ diff: { ...diff, truncated: true } })]) {
    assert.match(html, /blob\/b{40}\/app\/auth\.py#L3-L9"[^>]*>Open the function/)
  }
})

test('functions that share a name show the signature of the one that changed, or none', () => {
  const report = makeReport()
  const [last] = report.symbol_locations
  report.symbol_locations = [{ ...last, line_start: 1, signature: 'def check()' }, last]
  assert.equal(findLocation(report, 'target', last.id), last)
  report.changed_symbols = []
  assert.equal(findLocation(report, 'target', last.id), null)
})
