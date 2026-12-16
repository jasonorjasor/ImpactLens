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
  assert.match(html, /Analysis limitations/)
  assert.match(html, /main.py:3/)
  assert.match(html, /dynamic prefix &lt;unknown&gt;/)
  assert.match(html, /Declared on a router; app registration was not found/)
  assert.doesNotMatch(html, /Files not analyzed/)
})

test('distinguishes direct changes from reached routes and tests', async () => {
  const html = await render(makeReport({
    changed_symbols: [
      { id: 'api.py::direct_route', changed_lines: [2] },
      { id: 'tests/test_api.py::test_direct', changed_lines: [4] },
    ],
    affected_symbols: ['api.py::direct_route', 'service.py::caller'],
    affected_routes: [
      { symbol_id: 'api.py::direct_route', method: 'GET', path: '/direct' },
      { symbol_id: 'api.py::reached_route', method: 'GET', path: '/reached' },
    ],
    related_tests: ['tests/test_api.py::test_direct', 'tests/test_api.py::test_reached'],
    evidence_paths: [
      { source: 'target', symbols: ['api.py::direct_route', 'api.py::reached_route'] },
      { source: 'target', symbols: ['api.py::direct_route', 'tests/test_api.py::test_reached'] },
    ],
  }))

  assert.match(html, /<h3>Routes to review<\/h3><span class="count">2<\/span>/)
  assert.match(html, /Why listed:<\/strong> Its Python code changed in this comparison/)
  assert.match(html, /Why listed:<\/strong> May use .*direct_route/)
  assert.match(html, /why-listed--compact/)
  assert.match(html, /<h3>Additional tests to review<\/h3><span class="count">1<\/span>/)
  assert.match(html, /<h3>Other code callers<\/h3><span class="count">1<\/span>/)
  assert.equal(html.split('test_direct</code>').length - 1, 1)
  assert.match(html, /<h3>Possible caller paths<\/h3><span class="count">2<\/span>/)
  assert.match(html, /<h4>Changed code:/)
  assert.match(html, /Used by<\/span>/)
  assert.match(html, /direct_route<\/code>.*in <code>api.py<\/code>/)
})

test('keeps a deleted route visible when it has no caller path', async () => {
  const html = await render(makeReport({
    changed_symbols: [{ id: 'api.py::old_route', change_type: 'deleted', changed_lines: [] }],
    historical_impact: {
      affected_symbols: [],
      affected_routes: [{ symbol_id: 'api.py::old_route', method: 'GET', path: '/old' }],
      related_tests: [],
    },
  }))

  assert.match(html, /<h3>Routes in the older version<\/h3><span class="count">1<\/span>/)
  assert.match(html, /Why listed:<\/strong> Its Python code was deleted in this comparison/)
  assert.match(html, /<h3>Possible caller paths<\/h3><span class="count">0<\/span>/)
  assert.match(html, /No caller paths found\./)
})

test('lists directly changed tests only once', async () => {
  const html = await render(makeReport({
    changed_symbols: [{ id: 'tests/test_api.py::test_direct', changed_lines: [4] }],
    related_tests: ['tests/test_api.py::test_direct'],
  }))

  assert.match(html, /<h3>Additional tests to review<\/h3><span class="count">0<\/span>/)
  assert.match(html, /The linked tests were edited in this commit and appear under Changes above\./)
  assert.equal(html.split('test_direct<\/code>').length - 1, 1)
})

test('shows older-version caller steps and keeps exact line numbers expandable', async () => {
  const html = await render(makeReport({
    changed_symbols: [{
      id: 'service.py::old_function', change_type: 'deleted', changed_lines: [], removed_lines: [8, 9],
    }],
    evidence_paths: [
      { source: 'target', symbols: ['service.py::new_function', 'api.py::new_route'] },
      { source: 'base', symbols: ['service.py::old_function', 'api.py::route'] },
    ],
  }))

  assert.match(html, /<summary>Show line numbers<\/summary>/)
  assert.match(html, /Older version, removed lines: 8, 9/)
  assert.match(html, /Older version, before deletion/)
  assert.match(html, /<h4>Deleted code:/)
  assert.match(html, /Used by<\/span>/)
  assert.ok(html.indexOf('path-source">Older version, before deletion') < html.indexOf('path-source">Newer version'))
})

test('shows every changed root and keeps extra paths from each root available', async () => {
  const evidence_paths = Array.from({ length: 6 }, (_, index) => ({
    source: 'target', symbols: ['service.py::changed', `tests/test_service.py::test_${index}`],
  }))
  evidence_paths.push({
    source: 'target', symbols: ['service.py::other_change', 'api.py::route'],
  })
  const html = await render(makeReport({
    changed_symbols: [
      { id: 'service.py::changed', change_type: 'modified' },
      { id: 'service.py::other_change', change_type: 'modified' },
    ],
    evidence_paths,
  }))

  assert.match(html, /<h3>Possible caller paths<\/h3><span class="count">7<\/span>/)
  assert.match(html, /<summary>Show 5 more paths from this code<\/summary>/)
  assert.match(html, /other_change/)
  assert.equal(html.split('class="path-group"').length - 1, 2)
  assert.ok(html.indexOf('test_0') < html.indexOf('<details class="more-results">'))
  assert.ok(html.indexOf('test_1') > html.indexOf('<details class="more-results">'))
})

test('keeps additional tests available without making the report too long', async () => {
  const related_tests = Array.from({ length: 6 }, (_, index) => `tests/test_service.py::test_${index}`)
  const html = await render(makeReport({
    changed_symbols: [{ id: 'service.py::changed', change_type: 'modified' }],
    related_tests,
  }))

  assert.match(html, /<h3>Additional tests to review<\/h3><span class="count">6<\/span>/)
  assert.match(html, /<summary>Show 2 more tests<\/summary>/)
  assert.ok(html.indexOf('test_3') < html.indexOf('<summary>Show 2 more tests'))
  assert.ok(html.indexOf('test_4') > html.indexOf('<summary>Show 2 more tests'))
})

test('gives a concise result when only non-Python files changed', async () => {
  const html = await render(makeReport())

  assert.match(html, /No changed Python functions or methods detected/)
  assert.match(html, /Class attributes, module-level code, documentation, and non-Python files can change without appearing here/)
  assert.doesNotMatch(html, /Possible effects in the newer version/)
  assert.doesNotMatch(html, /Possible caller paths/)
})

test('keeps incomplete-analysis evidence visible before the map and provides the Report view', async () => {
  const html = await render(makeReport({
    changed_symbols: [{ id: 'service.py::changed', changed_lines: [2] }],
    evidence_paths: [{ source: 'target', symbols: ['service.py::changed', 'api.py::caller'] }],
    analysis_errors: [{ source: 'target', path: 'broken.py', error: 'Invalid syntax' }],
  }), 'map')
  assert.match(html, /Results may be incomplete/)
  assert.match(html, /broken.py/)
  assert.ok(html.indexOf('Results may be incomplete') < html.indexOf('aria-label="Impact map"'))
  assert.ok(html.indexOf('Results may be incomplete') < html.indexOf('aria-label="Result view"'))
  assert.match(html, /aria-pressed="false">Report<\/button>/)
  assert.match(html, /Showing 2 of 2 resolved code items/)
})

test('does not offer an empty map for a documentation-only comparison', async () => {
  const html = await render(makeReport(), 'map')
  assert.match(html, /No changed Python functions or methods detected/)
  assert.doesNotMatch(html, /aria-label="Impact map"/)
  assert.doesNotMatch(html, /aria-label="Result view"/)
  assert.doesNotMatch(html, /Start your review/)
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
  assert.match(html, /reaches the change in 1 call step/)
  assert.match(html, /imports the changed code through/)
  assert.ok(html.indexOf('tests/test_direct.py') < html.indexOf('tests/test_module.py'))
})

test('the report lists test files when only module-level code changed', async () => {
  const html = await render(makeReport({
    changed_python_files: ['settings.py'],
    test_suggestions: [{ path: 'tests/test_settings.py', reason: 'import', distance: 1, via: ['settings.py', 'tests/test_settings.py'], source: 'target' }],
  }))
  assert.match(html, /No changed Python functions or methods detected/)
  assert.match(html, /Test files to run/)
  assert.match(html, /tests\/test_settings\.py/)
  assert.doesNotMatch(html, /Start your review/)

  const documentation = await render(makeReport())
  assert.doesNotMatch(documentation, /Test files to run/)
})

test('the Report button says how many routes it lists, and only when there are some', async () => {
  const changed = { changed_symbols: [{ id: 'service.py::work', path: 'service.py', changed_lines: [2] }] }
  const tests = { test_suggestions: [{ path: 'tests/test_work.py', reason: 'call', distance: 1, tests: ['test_work'], source: 'target' }] }
  const route = { affected_routes: [{ symbol_id: 'service.py::work', method: 'GET', path: '/work' }] }

  assert.match(await render(makeReport({ ...changed, ...tests })), />Report<\/button>/)
  assert.match(await render(makeReport({ ...changed, ...tests, ...route })), />Report \(1 route\)<\/button>/)

  const unconnected = await render(makeReport({ ...changed, changed_python_files: ['service.py'] }), 'tests')
  assert.match(unconnected, /No test file is connected to work\(\)\. That does not mean it is untested\./)
})

test('the map comes before the closed details, which keep the limits of the analysis', async () => {
  const html = await render(makeReport({
    changed_python_files: ['service.py'], changed_symbols: [{ id: 'service.py::work', path: 'service.py', changed_lines: [2] }],
    analysis_warnings: [{ source: 'target', path: 'main.py', line: 3, message: 'dynamic prefix' }],
  }), 'tests')
  assert.match(html, /A link means a test may be affected, not that it fails\./)
  assert.match(html, /<details class="report-details"><summary>Details and limits · 1 FastAPI declaration not fully traced/)
  assert.ok(html.indexOf('report-details') < html.indexOf('aria-label="Test map"'))

})
