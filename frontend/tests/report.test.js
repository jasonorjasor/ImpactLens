import assert from 'node:assert/strict'
import test from 'node:test'
import { renderComponent } from './renderComponent.js'

function makeReport(overrides = {}) {
  return {
    base_commit: 'base',
    target_commit: 'target',
    changed_symbols: [],
    affected_symbols: [],
    affected_routes: [],
    related_tests: [],
    historical_impact: {
      affected_symbols: [],
      affected_routes: [],
      related_tests: [],
    },
    evidence_paths: [],
    analysis_errors: [],
    ...overrides,
  }
}

async function render(report, initialView = 'report') {
  return renderComponent('/src/App.jsx', 'Report', { report, initialView })
}

test('shows unresolved framework limitations and distinguishes unregistered route declarations', async () => {
  const html = await render(makeReport({
    changed_symbols: [{ id: 'routes.py::me', changed_lines: [4] }],
    affected_routes: [{ symbol_id: 'routes.py::me', method: 'GET', path: '/users/me', registration: 'declared' }],
    analysis_warnings: [{ source: 'target', path: 'main.py', line: 3, message: 'A dynamic prefix <unknown> was omitted.' }],
  }))
  assert.match(html, /Routes or dependencies may be missing/)
  assert.match(html, /Not fully traced/)
  assert.match(html, /main.py:3/)
  assert.match(html, /dynamic prefix &lt;unknown&gt;/)
  assert.match(html, /No app registration was found, so this may be part of the address/)
  assert.doesNotMatch(html, /Files not analyzed/)
})

test('lists each route, test file, and caller once, with the reason it is there', async () => {
  const html = await render(makeReport({
    changed_symbols: [{ id: 'api.py::direct_route' }, { id: 'tests/test_api.py::test_direct', change_type: 'added' }],
    affected_symbols: ['api.py::direct_route', 'service.py::caller', 'tests/test_api.py::test_reached'],
    affected_routes: [
      { symbol_id: 'api.py::direct_route', method: 'GET', path: '/direct' },
      { symbol_id: 'api.py::reached_route', method: 'GET', path: '/reached' },
    ],
    related_tests: ['tests/test_api.py::test_direct', 'tests/test_api.py::test_reached'],
    test_suggestions: [{ path: 'tests/test_api.py', reason: 'edited', distance: 0, source: 'target' }],
    evidence_paths: [
      { source: 'target', symbols: ['api.py::direct_route', 'api.py::reached_route'] },
      { source: 'target', symbols: ['api.py::direct_route', 'tests/test_api.py::test_reached'] },
    ],
  }))

  assert.match(html, /<h3>Test files to run<\/h3><span class="count">1<\/span>/)
  assert.equal(html.split('<code>tests/test_api.py</code> <button').length - 1, 1)
  assert.match(html, /2 test functions<\/summary>/)
  assert.match(html, /<h3>Routes that may be affected<\/h3><span class="count">2<\/span>/)
  assert.match(html, /Its code was changed\./)
  assert.match(html, /May use <code title="api.py::direct_route">direct_route<\/code>/)
  assert.match(html, /<h3>Other code that may use the change<\/h3><span class="count">1<\/span>/)
  assert.match(html, /test_direct<\/code>.*<span class="tag">added<\/span>/)
  assert.match(html, /aria-label="Show GET \/reached on the map"/)
  assert.match(html, /<summary>All call paths \(2\)<\/summary>/)
})

test('keeps a deleted route visible when it has no caller path', async () => {
  const html = await render(makeReport({
    changed_symbols: [{ id: 'api.py::old_route', change_type: 'deleted', changed_lines: [] }],
    historical_impact: {
      affected_symbols: [], related_tests: [],
      affected_routes: [{ symbol_id: 'api.py::old_route', method: 'GET', path: '/old' }],
    },
  }))
  assert.match(html, /<details class="report-more" open="">/)
  assert.match(html, /<h3>Former routes<\/h3><span class="count">1<\/span>/)
  assert.match(html, /Its code was deleted\./)
  assert.doesNotMatch(html, /All call paths/)
})

test('keeps connections from the older version apart from current ones', async () => {
  const html = await render(makeReport({
    changed_symbols: [{ id: 'service.py::old_function', change_type: 'deleted' }, { id: 'service.py::changed' }],
    test_suggestions: [{ path: 'tests/test_now.py', reason: 'call', distance: 1, source: 'target' }],
    historical_impact: { affected_symbols: ['api.py::former_caller'], affected_routes: [], related_tests: ['tests/test_old.py::test_old'] },
    evidence_paths: [
      { source: 'target', symbols: ['service.py::changed', 'api.py::new_route'] },
      { source: 'base', symbols: ['service.py::old_function', 'tests/test_old.py::test_old'] },
    ],
  }))
  const history = html.indexOf('What used the deleted code')
  assert.match(html, /may no longer exist/)
  assert.match(html, /<details class="report-more"><summary>What used the deleted code/)
  for (const name of ['tests/test_old.py', 'former_caller']) assert.ok(html.indexOf(name) > history, name)
  assert.ok(html.indexOf('tests/test_now.py') < history)
  assert.match(html, /Used <code title="service.py::old_function">/)
  assert.ok(html.indexOf('Deleted code: ') < html.indexOf('Changed code: '))
})

test('every call path stays available, grouped by the changed function', async () => {
  const evidence_paths = Array.from({ length: 6 }, (_, index) => ({ source: 'target', symbols: ['service.py::changed', `tests/test_service.py::test_${index}`] }))
  evidence_paths.push({ source: 'target', symbols: ['service.py::other_change', 'api.py::middle', 'api.py::route'] })
  const html = await render(makeReport({ changed_symbols: [{ id: 'service.py::changed' }, { id: 'service.py::other_change' }], evidence_paths }))
  assert.match(html, /<summary>All call paths \(7\)<\/summary>/)
  assert.equal(html.split('class="path-group"').length - 1, 2)
  for (let index = 0; index < 6; index += 1) assert.match(html, new RegExp(`test_${index}<`))
  assert.match(html, /middle<\/code><\/span><span> → <code title="api.py::route">route/)
})

test('a linked test file is listed even when the ranking does not include it', async () => {
  const html = await render(makeReport({
    changed_symbols: [{ id: 'service.py::changed' }],
    related_tests: Array.from({ length: 7 }, (_, index) => `tests/test_${index}.py::test_work`),
  }))
  assert.match(html, /<h3>Test files to run<\/h3><span class="count">7<\/span>/)
  assert.match(html, /<summary>Show 2 more test files<\/summary>/)
  assert.ok(html.indexOf('tests/test_6.py') > html.indexOf('Show 2 more test files'))
})

test('says that an unconnected change may still be tested', async () => {
  const html = await render(makeReport({ changed_symbols: [{ id: 'service.py::changed' }] }))
  assert.match(html, /No test file was linked to this change\. That does not mean it is untested\./)
  assert.doesNotMatch(html, /Command to run|Routes that may be affected|All call paths|What used the deleted code/)
})

test('long route lists fold and source text is escaped', async () => {
  const html = await render(makeReport({
    changed_symbols: [{ id: 'routes.py::me' }],
    affected_routes: Array.from({ length: 7 }, (_, index) => ({ symbol_id: 'routes.py::me', method: 'GET', path: `/route-${index}<script>`, registration: 'declared' })),
  }))
  assert.match(html, /Show 2 more routes/)
  assert.match(html, /&lt;script&gt;/)
  assert.doesNotMatch(html, /<script>/)
})

test('gives a concise result when only non-Python files changed', async () => {
  const html = await render(makeReport())

  assert.match(html, /No changed Python functions or methods detected/)
  assert.match(html, /Class attributes, module-level code, documentation, and non-Python files can change without appearing here/)
  assert.doesNotMatch(html, /Test files to run|All call paths/)
})

test('keeps incomplete-analysis evidence visible before the map and provides the List view', async () => {
  const html = await render(makeReport({
    changed_symbols: [{ id: 'service.py::changed', path: 'service.py', changed_lines: [2] }],
    evidence_paths: [{ source: 'target', symbols: ['service.py::changed', 'api.py::caller'] }],
    analysis_errors: [{ source: 'target', path: 'broken.py', error: 'Invalid syntax' }],
  }), 'tests')
  assert.match(html, /Results may be incomplete/)
  assert.match(html, /broken.py/)
  assert.ok(html.indexOf('Results may be incomplete') < html.indexOf('aria-label="Test map"'))
  assert.match(html, /aria-pressed="false">List<\/button>/)
})

test('does not offer an empty map for a documentation-only comparison', async () => {
  const html = await render(makeReport(), 'tests')
  assert.match(html, /No changed Python functions or methods detected/)
  assert.doesNotMatch(html, /aria-label="Test map"/)
  assert.doesNotMatch(html, /aria-label="Result view"/)
})

test('says when impact paths stopped at the tracing limit', async () => {
  const limited = await render(makeReport({
    changed_symbols: [{ id: 'service.py::work', changed_lines: [2] }],
    evidence_limit: { resource: 'connection paths', limit: 2000 },
  }))
  assert.match(limited, /stopped listing impact paths after reaching its limit of 2000 connection paths/)
  assert.match(limited, /callers, routes, and tests are complete/)

  const complete = await render(makeReport({ changed_symbols: [{ id: 'service.py::work', changed_lines: [2] }] }))
  assert.doesNotMatch(complete, /stopped listing impact paths/)
})

test('lists ranked test files with the reason for each', async () => {
  const html = await render(makeReport({
    changed_symbols: [{ id: 'service.py::work', changed_lines: [2] }],
    test_suggestions: [
      { path: 'tests/test_direct.py', reason: 'call', distance: 1, tests: ['test_work'], source: 'target' },
      { path: 'tests/test_module.py', reason: 'import', distance: 2, via: ['service.py', 'helpers.py', 'tests/test_module.py'], source: 'target' },
    ],
  }))
  assert.match(html, /Test files to run/)
  assert.match(html, /Calls the changed code/)
  assert.match(html, /Only imports the changed code, through helpers\.py/)
  assert.ok(html.indexOf('tests/test_direct.py') < html.indexOf('tests/test_module.py'))
})

test('the list shows test files when only module-level code changed', async () => {
  const html = await render(makeReport({
    changed_python_files: ['settings.py'],
    test_suggestions: [{ path: 'tests/test_settings.py', reason: 'import', distance: 1, via: ['settings.py', 'tests/test_settings.py'], source: 'target' }],
  }))
  assert.match(html, /No changed Python functions or methods detected/)
  assert.match(html, /Test files to run/)
  assert.match(html, /tests\/test_settings\.py/)

  const documentation = await render(makeReport())
  assert.doesNotMatch(documentation, /Test files to run/)
})

test('the List button says how many routes it lists, and only when there are some', async () => {
  const changed = { changed_symbols: [{ id: 'service.py::work', path: 'service.py', changed_lines: [2] }] }
  const tests = { test_suggestions: [{ path: 'tests/test_work.py', reason: 'call', distance: 1, tests: ['test_work'], source: 'target' }] }
  const route = { affected_routes: [{ symbol_id: 'service.py::work', method: 'GET', path: '/work' }] }

  assert.match(await render(makeReport({ ...changed, ...tests })), />List<\/button>/)
  assert.match(await render(makeReport({ ...changed, ...tests, ...route })), />List \(1 route\)<\/button>/)

  const unconnected = await render(makeReport({ ...changed, changed_python_files: ['service.py'] }), 'tests')
  assert.match(unconnected, /No test file is connected to work\(\)\. That does not mean it is untested\./)
})

test('the map comes first, followed by what its links mean and the limits of the analysis', async () => {
  const html = await render(makeReport({
    changed_python_files: ['service.py'], changed_symbols: [{ id: 'service.py::work', path: 'service.py', changed_lines: [2] }],
    analysis_warnings: [{ source: 'target', path: 'main.py', line: 3, message: 'dynamic prefix' }],
  }), 'tests')
  assert.match(html, /A link means a test may be affected, not that it fails\./)
  assert.match(html, /<details class="report-details"><summary>Details and limits · 1 FastAPI declaration not fully traced/)
  assert.ok(html.indexOf('aria-label="Test map"') < html.indexOf('A link means'))
  assert.ok(html.indexOf('A link means') < html.indexOf('report-details'))
})
