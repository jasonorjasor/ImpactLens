import assert from 'node:assert/strict'
import test from 'node:test'
import {
  changeTargets, defaultSelection, rankedTests, ringLayout, ringSlots, runFirstReason, shortLabel,
} from '../src/testMap.js'
import { displayTitle, fileCountCheck, pullRequestLinkError, pullRequestLinks } from '../src/pullRequest.js'
import { renderComponent } from './renderComponent.js'

const call = (changed, chain, source = 'target') => ({ kind: 'call', changed, distance: chain.length - 1, source, chain })
const imported = (changed, chain) => ({ kind: 'import', changed, distance: chain.length - 1, source: 'target', chain })

function makeReport(overrides = {}) {
  return {
    schema_version: 3,
    repository_url: 'https://github.com/owner/repo',
    resolved_commits: { base: 'a'.repeat(40), target: 'b'.repeat(40) },
    base_commit: 'a'.repeat(40), target_commit: 'b'.repeat(40),
    changed_python_files: ['app/auth.py', 'tests/test_auth.py'],
    changed_symbols: [
      { id: 'app/auth.py::verify', path: 'app/auth.py', qualname: 'verify', changed_lines: [2] },
      { id: 'app/auth.py::old', path: 'app/auth.py', qualname: 'old', change_type: 'deleted', removed_lines: [9] },
      { id: 'tests/test_auth.py::test_verify', path: 'tests/test_auth.py', qualname: 'test_verify', changed_lines: [4] },
    ],
    test_suggestions: [
      { path: 'tests/test_auth.py', reason: 'edited', distance: 0, source: 'target', links: [
        { kind: 'edited', changed: 'tests/test_auth.py', distance: 0, source: 'target', chain: ['tests/test_auth.py'] },
        imported('app/auth.py', ['app/auth.py', 'tests/test_auth.py'])] },
      { path: 'tests/test_login.py', reason: 'call', distance: 2, source: 'target', links: [
        call('app/auth.py::verify', ['app/auth.py::verify', 'app/views.py::login', 'tests/test_login.py::test_login']),
        imported('app/auth.py', ['app/auth.py', 'app/views.py', 'tests/test_login.py'])] },
      { path: 'tests/test_old.py', reason: 'call', distance: 1, source: 'base', links: [
        call('app/auth.py::old', ['app/auth.py::old', 'tests/test_old.py::test_old'], 'base')] },
      ...['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'].map((name) => ({
        path: `tests/test_${name}.py`, reason: 'import', distance: 2, source: 'target',
        links: [imported('app/auth.py', ['app/auth.py', 'app/__init__.py', `tests/test_${name}.py`])],
      })),
    ],
    call_sites: [
      { source: 'target', caller_id: 'app/views.py::login', callee_id: 'app/auth.py::verify', path: 'app/views.py', line: 7, line_end: 7, column: 4, expression: 'verify(user)', resolution: 'import', code: 'return verify(user)', code_truncated: false, relationship: 'call' },
      { source: 'target', caller_id: 'tests/test_login.py::test_login', callee_id: 'app/views.py::login', path: 'tests/test_login.py', line: 5, line_end: 5, column: 4, expression: 'login(user)', resolution: 'import', code: 'assert login(user)', code_truncated: false, relationship: 'call' },
    ],
    symbol_locations: [], evidence_paths: [], affected_symbols: [], affected_routes: [], related_tests: [],
    historical_impact: { affected_symbols: [], affected_routes: [], related_tests: [] },
    analysis_errors: [], analysis_warnings: [],
    ...overrides,
  }
}

test('lists changed files with their functions, including deleted ones from the older version', () => {
  const [auth, testFile] = changeTargets(makeReport())
  assert.equal(auth.key, 'file:app/auth.py')
  assert.deepEqual(auth.functions.map((item) => [item.key, item.changeType]), [
    ['function:target:app/auth.py::verify', 'changed'], ['function:base:app/auth.py::old', 'deleted']])
  assert.equal(testFile.isTest, true)
})

test('ranks a selection like milestone 2: edited, then traced by steps, then import-only', () => {
  const report = makeReport()
  const file = changeTargets(report)[0]
  const items = rankedTests(report, file)
  assert.deepEqual(items.slice(0, 4).map((item) => [item.rank, item.path, item.connection, item.globalRank]), [
    [1, 'tests/test_auth.py', 'import', 1],
    [2, 'tests/test_old.py', 'call', 3],
    [3, 'tests/test_login.py', 'call', 2],
    [4, 'tests/test_a.py', 'import', 4],
  ])
  assert.equal(items[1].former, true)
  assert.equal(shortLabel(items[1]), 'Called it before')
  assert.equal(shortLabel(items[2]), 'Calls it indirectly')
  assert.equal(shortLabel(items[3]), 'Only loads it indirectly')
})

test('a function selection keeps only its own call links plus its file imports', () => {
  const report = makeReport()
  const verify = changeTargets(report)[0].functions[0]
  const items = rankedTests(report, verify)
  assert.equal(items.find((item) => item.path === 'tests/test_old.py'), undefined)
  assert.equal(items.find((item) => item.path === 'tests/test_login.py').connection, 'call')
})

test('starts on the non-test change with the most edited or traced tests, preferring a function on a tie', () => {
  const report = makeReport()
  assert.equal(defaultSelection(report).key, 'file:app/auth.py')
  const single = makeReport({ test_suggestions: makeReport().test_suggestions.slice(1, 2) })
  assert.equal(defaultSelection(single).key, 'function:target:app/auth.py::verify')
})

test('the map starts at a change that other code uses, even when another change reaches more tests', () => {
  const report = makeReport({ evidence_paths: [{ source: 'target', symbols: ['app/pay.py::charge', 'app/views.py::checkout'] }] })
  report.changed_python_files = ['app/auth.py', 'app/pay.py', 'tests/test_auth.py']
  report.changed_symbols = [...report.changed_symbols, { id: 'app/pay.py::charge', path: 'app/pay.py', qualname: 'charge', changed_lines: [3] }]
  assert.equal(defaultSelection(report).id, 'app/pay.py::charge')
  // A test helper that calls the change is not app code.
  report.evidence_paths[0].symbols[1] = 'tests/utils.py::pay'
  assert.equal(defaultSelection(report).path, 'app/auth.py')
})

test('crowded rings show the top items and count the rest', () => {
  const layout = ringLayout(rankedTests(makeReport(), changeTargets(makeReport())[0]), { innerLimit: 2, outerLimit: 8 })
  assert.deepEqual([layout.inner.length, layout.innerHidden, layout.outer.length, layout.outerHidden], [2, 1, 8, 1])
})

test('validates pull request links before sending them', () => {
  assert.equal(pullRequestLinkError('https://github.com/owner/repo/pull/12/files'), '')
  assert.match(pullRequestLinkError(''), /Enter a pull request link/)
  assert.match(pullRequestLinkError('https://github.com/owner/repo'), /not a pull request link/)
  assert.match(pullRequestLinkError('https://gitlab.com/owner/repo/pull/1'), /public GitHub pull request/)
  assert.match(pullRequestLinkError('github.com/owner/repo/pull/1'), /starts with https/)
})

test('compares the file count with GitHub and builds verification links', () => {
  const pull = { repository: 'owner/repo', number: 7, merge_base: 'c'.repeat(40), head_sha: 'd'.repeat(40), github_changed_files: 3, compared_files: 3 }
  assert.equal(fileCountCheck(pull).matches, true)
  assert.match(fileCountCheck({ ...pull, compared_files: 4 }).text, /but this comparison has 4/)
  assert.equal(pullRequestLinks(pull).files, 'https://github.com/owner/repo/pull/7/files')
  assert.equal(pullRequestLinks(pull).compare, `https://github.com/owner/repo/compare/${'c'.repeat(40)}...${'d'.repeat(40)}`)
  assert.equal(pullRequestLinks({ ...pull, repository: 'bad/repo/x' }), null)
})

test('the map answers which test to run first and shows the call site behind it', async () => {
  const suggestions = makeReport().test_suggestions
  const report = makeReport({ test_suggestions: [suggestions[1], ...suggestions.slice(3)] })
  const html = await renderComponent('/src/TestMap.jsx', 'default', { report })
  assert.match(html, /Run first</)
  assert.match(html, /It reaches verify\(\) through 1 other function\./)
  assert.match(html, /map-box is-test is-call/)
  assert.match(html, /map-box is-test is-import/)
  assert.match(html, /\+1 more that only load it/)
  assert.match(html, /Calls the change</)
  assert.match(html, /Only loads the file, a weaker link</)
  assert.doesNotMatch(html, /assert login\(user\)/)

  const opened = await renderComponent('/src/TestMap.jsx', 'default', {
    report, focus: { source: 'target', root: 'app/auth.py::verify', identifier: 'tests/test_login.py::test_login' } })
  assert.match(opened, /aria-expanded="true" title="tests\/test_login\.py"/)
  for (const shown of [/tests\/test_login.py:5/, /assert login\(user\)/, /app\/views.py:7/]) assert.match(opened, shown)
})

test('a long list of tests starts with five and says how many there are', async () => {
  const test_suggestions = Array.from({ length: 9 }, (_, index) => ({ path: `tests/test_${index}.py`, reason: 'call', distance: 1, source: 'target',
    links: [call('app/auth.py::verify', ['app/auth.py::verify', `tests/test_${index}.py::test_it`])] }))
  const report = makeReport({ test_suggestions })
  const rows = (html) => html.slice(html.indexOf('class="ranked-tests"')).split('aria-expanded').length - 1
  const html = await renderComponent('/src/TestMap.jsx', 'default', { report })
  assert.equal(rows(html), 5)
  assert.match(html, />Show all 9</)
  // A test opened from the list view is never left in the folded part.
  const opened = await renderComponent('/src/TestMap.jsx', 'default', {
    report, focus: { source: 'target', root: 'app/auth.py::verify', identifier: 'tests/test_8.py::test_it' } })
  assert.equal(rows(opened), 9)
})

test('a change with one function needs no list to choose from', async () => {
  const { changed_symbols: [verify] } = makeReport()
  const html = await renderComponent('/src/TestMap.jsx', 'default', { report: makeReport({ changed_python_files: ['app/auth.py'], changed_symbols: [verify] }) })
  assert.doesNotMatch(html, /aria-label="Changed code"/)
  assert.match(html, /verify\(\)/)
})

test('the report shows the compared pull request commits and an import root hint', async () => {
  const html = await renderComponent('/src/App.jsx', 'Report', {
    report: makeReport({
      import_root_hint: { folder: 'backend', imports: 40, example: 'app.crud' },
      pull_request: {
        number: 7, title: 'Fix login', html_url: 'https://github.com/owner/repo/pull/7', state: 'closed', merged: true,
        draft: false, repository: 'owner/repo', repository_url: 'https://github.com/owner/repo', base_ref: 'main',
        base_sha: 'e'.repeat(40), head_ref: 'fix', head_sha: 'b'.repeat(40), head_repository: null, is_fork: true,
        github_changed_files: 2, merge_base: 'a'.repeat(40), compared_files: 2,
      },
    }),
    initialView: 'tests', onUseImportRoot: () => {},
  })
  assert.match(html, /pull request #7 · Merged/)
  assert.match(html, /merge base <a[^>]*commit\/a{40}[^>]*><code[^>]*>aaaaaaa<\/code><\/a> → head/)
  assert.match(html, /from a fork that was deleted/)
  assert.match(html, /The base branch moved after the head branched off/)
  assert.match(html, /GitHub lists 2 changed files; this comparison has the same 2/)
  assert.match(html, /Analyze again with import root backend/)
  assert.match(html, /such as <code>app.crud<\/code>/)
  assert.match(html, /aria-label="Test map"/)
})

test('an import found only before a deletion is labeled as a former import with its older commit', async () => {
  const report = makeReport({
    changed_python_files: ['app/legacy.py'],
    changed_symbols: [{ id: 'app/legacy.py::helper', path: 'app/legacy.py', qualname: 'helper', change_type: 'deleted', removed_lines: [1] }],
    test_suggestions: [{ path: 'tests/test_legacy.py', reason: 'import', distance: 1, source: 'base', links: [
      { kind: 'import', changed: 'app/legacy.py', distance: 1, source: 'base', chain: ['app/legacy.py', 'tests/test_legacy.py'] }] }],
  })
  const [item] = rankedTests(report, changeTargets(report)[0])
  assert.equal(item.former, true)
  assert.equal(shortLabel(item), 'Loaded it before')
  const html = await renderComponent('/src/TestMap.jsx', 'TestEvidence', { report, item, selection: changeTargets(report)[0] })
  assert.match(html, /<strong>Former import\.<\/strong>/)
  assert.doesNotMatch(html, /so its tests may use the changed code/)
  assert.match(html, /Source: older version · commit <a href="https:\/\/github.com\/owner\/repo\/commit\/a{40}"/)
  assert.match(html, /blob\/a{40}\/app\/legacy.py#L1/)
  assert.match(await renderComponent('/src/TestMap.jsx', 'default', { report }), /ring-edge is-import is-former/)
})

test('the suggested command quotes test paths that contain spaces', async () => {
  const path = 'tests/api tests/test login.py'
  const report = makeReport({
    changed_python_files: ['app/auth.py'],
    test_suggestions: [{ path, reason: 'call', distance: 1, source: 'target', links: [
      call('app/auth.py::verify', ['app/auth.py::verify', `${path}::test_login`])] }],
  })
  const html = await renderComponent('/src/TestMap.jsx', 'default', { report })
  assert.match(html, /python -m pytest -- &#x27;\.\/tests\/api tests\/test login\.py&#x27;/)
  assert.doesNotMatch(html, /python -m pytest tests\/api tests/)
})

test('a whole-file selection shows a current call before a shorter call to deleted code', () => {
  const current = call('app/auth.py::verify', ['app/auth.py::verify', 'app/views.py::login', 'tests/test_login.py::test_login'])
  const former = call('app/auth.py::old', ['app/auth.py::old', 'tests/test_login.py::test_login'], 'base')
  const report = makeReport({ test_suggestions: [
    { path: 'tests/test_login.py', reason: 'call', distance: 2, source: 'target', links: [former, current] }] })
  const [file] = changeTargets(report)

  const [item] = rankedTests(report, file)
  assert.equal(item.former, false)
  assert.equal(shortLabel(item), 'Calls it indirectly')

  const old = file.functions.find((item) => item.changeType === 'deleted')
  assert.equal(shortLabel(rankedTests(report, old)[0]), 'Called it before')
})

test('the run-first box says why the first test file ranks first', () => {
  const report = makeReport()
  const [file, testFile] = changeTargets(report)
  const [verify, old] = file.functions
  const reason = (selection, subject = report) => runFirstReason(rankedTests(subject, selection), selection, 'pull request')

  // Edited, but connected only by an import: say so, and name the closest test that does call it.
  assert.deepEqual(reason(verify), {
    text: 'First because this pull request also edits it. No call to verify() was found; it only loads the changed file.',
    closestCall: { path: 'tests/test_login.py', rank: 2, distance: 2 },
  })
  assert.deepEqual(reason(testFile), { text: 'This pull request changes this test file.', closestCall: null })
  assert.deepEqual(reason(old, makeReport({ test_suggestions: [report.test_suggestions[2]] })), {
    text: 'Before this pull request, it reached old(), which is now deleted.', closestCall: null,
  })

  const traced = makeReport({ test_suggestions: [report.test_suggestions[1]] })
  assert.deepEqual(reason(verify, traced), { text: 'It reaches verify() through 1 other function.', closestCall: null })
  const editedCall = makeReport({ test_suggestions: [{ ...report.test_suggestions[1], reason: 'edited' }] })
  assert.equal(reason(verify, editedCall).text, 'First because this pull request also edits it. It reaches verify() through 1 other function.')
  const importOnly = makeReport({ test_suggestions: [report.test_suggestions[3]] })
  assert.equal(reason(verify, importOnly).text, 'No call to verify() was found; it only loads the changed file through other files.')
  assert.equal(reason(file, importOnly).text, 'No call to code in auth.py was found; it only loads the changed file through other files.')
})

test('a former call is not offered as the closest call', () => {
  const report = makeReport()
  const [file] = changeTargets(report)
  const suggestions = [report.test_suggestions[0], report.test_suggestions[2]]
  const items = rankedTests(makeReport({ test_suggestions: suggestions }), file)
  assert.equal(items[1].former, true)
  assert.equal(runFirstReason(items, file, 'comparison').closestCall, null)
})

test('the run-first box shows the reason and the closest call', async () => {
  const { changed_symbols: [verify], test_suggestions: suggestions } = makeReport()
  const html = await renderComponent('/src/TestMap.jsx', 'default', { report: makeReport({
    changed_python_files: ['app/auth.py'], changed_symbols: [verify],
    test_suggestions: suggestions.filter((item) => item.path !== 'tests/test_old.py') }) })
  assert.match(html, /No call to verify\(\) was found; it only loads the changed file\./)
  assert.match(html, /Closest test that calls it: <code>test_login\.py<\/code>, number 2\./)
  assert.doesNotMatch(html, /edited and imports only/)
})

test('every changed file and function is a visible button, and one without tests says so', async () => {
  const html = await renderComponent('/src/TestMap.jsx', 'default', { report: makeReport() })
  assert.doesNotMatch(html, /<select id="changed-target"/)
  const list = html.slice(html.indexOf('aria-label="Changed code"'), html.indexOf('class="test-map-main"'))
  assert.match(list, /<button[^>]*aria-pressed="(?:true|false)"[^>]*title="app\/auth\.py"/)
  assert.match(list, /verify\(\)/)
  assert.match(list, /old\(\)[\s\S]*?deleted/)
  assert.doesNotMatch(list, /no tests found/)
  assert.equal(list.split('aria-pressed="true"').length - 1, 1)

  const bare = await renderComponent('/src/TestMap.jsx', 'default', { report: makeReport({
    changed_python_files: [...makeReport().changed_python_files, 'app/mail.py'] }) })
  assert.equal(bare.split('no tests found').length - 1, 1)
  assert.match(bare, /title="app\/mail\.py"[\s\S]{0,120}no tests found/)
})

test('map boxes never overlap, whatever the number of test files', () => {
  const width = 210
  const height = 50
  const apart = (a, b, w = width, h = height) => Math.abs(a[0] - b[0]) >= w || Math.abs(a[1] - b[1]) >= h
  for (let inner = 0; inner <= 6; inner += 1) {
    for (let outer = 0; outer <= 8; outer += 1) {
      const slots = ringSlots(inner, outer)
      assert.equal(slots.inner.length, inner)
      assert.equal(slots.outer.length, outer)
      const all = [...slots.inner, ...slots.outer]
      for (const [index, slot] of all.entries()) {
        assert.ok(apart(slot, [0, 0], (width + 240) / 2, (height + 58) / 2), `${inner}/${outer} covers the center`)
        for (const other of all.slice(index + 1)) assert.ok(apart(slot, other), `${inner}/${outer}: ${slot} and ${other}`)
      }
    }
  }
})

test('pull request titles are shown without emoji', () => {
  assert.equal(displayTitle({ number: 1, title: '🔒️ Ensure constant time' }), 'Ensure constant time')
  assert.equal(displayTitle({ number: 1, title: '⬆ Bump httpx' }), 'Bump httpx')
  assert.equal(displayTitle({ number: 1, title: 'Fix 👩🏽‍💻 login 🇫🇷 page' }), 'Fix login page')
  assert.equal(displayTitle({ number: 1, title: 'Support Python 3.14 & café™ → #12 [skip]' }), 'Support Python 3.14 & café™ → #12 [skip]')
  assert.equal(displayTitle({ number: 7, title: '🎉' }), 'Pull request #7')
  assert.equal(displayTitle({ number: 7, title: null }), 'Pull request #7')
})

test('an import root chosen automatically is stated once, without asking for another analysis', async () => {
  const html = await renderComponent('/src/App.jsx', 'Report', {
    report: makeReport({ import_root: 'backend', import_root_detected: { folder: 'backend', imports: 40, example: 'app.crud' } }),
    initialView: 'tests', onUseImportRoot: () => {},
  })
  assert.match(html, /Imports are read from backend\/, because 40 of them, such as <code>app\.crud<\/code>/)
  assert.doesNotMatch(html, /Analyze again with import root|Python import root: /)
})
