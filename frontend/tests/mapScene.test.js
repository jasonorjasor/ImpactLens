import assert from 'node:assert/strict'
import test from 'node:test'
import { changeTargets, rankedTests, runFirstReason, shortLabel, WHOLE_CHANGE } from '../src/testMap.js'
import { besideCard, bringIntoView, codeScene, connectedTo, edgePath, fitView, focusedStart, nameLines, overviewScene, ringScene, sceneToSvg, shortName, zoomAt } from '../src/mapScene.js'
import { renderComponent } from './renderComponent.js'

const call = (changed, chain, source = 'target') => ({ kind: 'call', changed, distance: chain.length - 1, source, chain })
const imported = (changed, chain) => ({ kind: 'import', changed, distance: chain.length - 1, source: 'target', chain })

function makeReport(overrides = {}) {
  return {
    schema_version: 3, repository_url: 'https://github.com/owner/repo',
    resolved_commits: { base: 'a'.repeat(40), target: 'b'.repeat(40) },
    base_commit: 'a'.repeat(40), target_commit: 'b'.repeat(40),
    changed_python_files: ['app/auth.py', 'app/mail.py', 'tests/test_auth.py'],
    changed_symbols: [
      { id: 'app/auth.py::verify', path: 'app/auth.py', qualname: 'verify', changed_lines: [2] },
      { id: 'app/mail.py::send', path: 'app/mail.py', qualname: 'send', changed_lines: [4] },
      { id: 'tests/test_auth.py::test_verify', path: 'tests/test_auth.py', qualname: 'test_verify', changed_lines: [4] },
    ],
    test_suggestions: [
      { path: 'tests/test_auth.py', reason: 'edited', distance: 0, source: 'target', links: [
        { kind: 'edited', changed: 'tests/test_auth.py', distance: 0, source: 'target', chain: ['tests/test_auth.py'] },
        imported('app/auth.py', ['app/auth.py', 'tests/test_auth.py'])] },
      { path: 'tests/test_login.py', reason: 'call', distance: 2, source: 'target', links: [
        call('app/auth.py::verify', ['app/auth.py::verify', 'app/views.py::login', 'tests/test_login.py::test_login'])] },
      { path: 'tests/test_mail.py', reason: 'import', distance: 2, source: 'target', links: [
        imported('app/mail.py', ['app/mail.py', 'app/views.py', 'tests/test_mail.py']),
        imported('app/auth.py', ['app/auth.py', 'app/views.py', 'tests/test_mail.py'])] },
    ],
    call_sites: [
      { source: 'target', caller_id: 'app/views.py::login', callee_id: 'app/auth.py::verify', path: 'app/views.py', line: 7, line_end: 7, column: 4, expression: 'verify(user)', resolution: 'import', code: 'return verify(user)', code_truncated: false, relationship: 'call' },
    ],
    evidence_paths: [
      { source: 'target', symbols: ['app/auth.py::verify', 'app/views.py::login', 'tests/test_login.py::test_login'] },
      { source: 'target', symbols: ['app/auth.py::verify', 'app/admin.py::audit', 'app/auth.py::verify (cycle)'] },
      { source: 'base', symbols: ['app/auth.py::verify', 'app/old.py::gone'] },
    ],
    affected_routes: [{ symbol_id: 'app/views.py::login', method: 'POST', path: '/login', registration: 'registered' }],
    symbol_locations: [], affected_symbols: [], related_tests: ['tests/test_login.py::test_login'],
    historical_impact: { affected_symbols: [], affected_routes: [], related_tests: [] },
    analysis_errors: [], analysis_warnings: [],
    ...overrides,
  }
}

const testItems = (inner, outer) => [
  ...Array.from({ length: inner }, (_, i) => ({ path: `tests/test_in_${i}.py`, rank: i + 1, group: 1, connection: 'call', distance: 1 })),
  ...Array.from({ length: outer }, (_, i) => ({ path: `tests/test_out_${i}.py`, rank: inner + i + 1, group: 2, connection: 'import', distance: 1 })),
]

function overlaps(scene) {
  const found = []
  for (const [index, a] of scene.nodes.entries()) {
    for (const b of scene.nodes.slice(index + 1)) {
      if (Math.abs(a.x - b.x) < (a.width + b.width) / 2 && Math.abs(a.y - b.y) < (a.height + b.height) / 2) found.push(`${a.key} / ${b.key}`)
    }
  }
  return found
}

/** Boxes that a line passes behind, although it does not connect to them. */
function crossings(scene) {
  const nodes = new Map(scene.nodes.map((node) => [node.key, node]))
  const found = []
  for (const edge of scene.edges) {
    const numbers = edgePath(scene, nodes.get(edge.from), nodes.get(edge.to), edge.route).match(/-?[\d.]+(?:e-?\d+)?/g).map(Number)
    const points = []
    for (let index = 0; index < numbers.length; index += 2) points.push([numbers[index], numbers[index + 1]])
    const samples = []
    const line = ([a, b]) => { for (let t = 0; t <= 1; t += 0.01) samples.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]) }
    if (points.length === 2) line(points)
    else if (edge.route) points.slice(1).forEach((point, index) => line([points[index], point]))
    else {
      const [p, q, r, s] = points
      for (let t = 0; t <= 1; t += 0.01) samples.push([0, 1].map((axis) => (1 - t) ** 3 * p[axis] + 3 * (1 - t) ** 2 * t * q[axis] + 3 * (1 - t) * t ** 2 * r[axis] + t ** 3 * s[axis]))
      if (points.length === 5) line(points.slice(3))
    }
    for (const node of scene.nodes) {
      if (node.key === edge.from || node.key === edge.to) continue
      if (samples.some(([x, y]) => Math.abs(x - node.x) < node.width / 2 && Math.abs(y - node.y) < node.height / 2)) found.push(`${edge.key} behind ${node.key}`)
    }
  }
  return found
}

const verify = (report) => changeTargets(report)[0].functions[0]
const close = (left, right) => assert.ok(Math.abs(left - right) < 1e-6, `${left} is not ${right}`)

test('the ring map places any number of test files without overlaps', () => {
  const selection = verify(makeReport())
  for (const [inner, outer] of [[0, 0], [1, 0], [2, 5], [6, 8], [7, 0], [9, 4], [15, 40], [0, 120], [80, 200]]) {
    const items = testItems(inner, outer)
    const short = ringScene(selection, items)
    assert.deepEqual(overlaps(short), [], `${inner}/${outer} short`)
    assert.equal(short.nodes.filter((node) => node.kind === 'test').length, Math.min(inner, 6) + Math.min(outer, 8))
    const all = ringScene(selection, items, { expanded: true })
    assert.deepEqual(overlaps(all), [], `${inner}/${outer} expanded`)
    assert.deepEqual(crossings(all), [], `${inner}/${outer} expanded`)
    assert.equal(all.nodes.filter((node) => node.kind === 'test').length, inner + outer)
    assert.equal(all.nodes.some((node) => node.kind === 'more'), false)
  }
})

test('each test file sits in the zone that says how it is linked', () => {
  const change = changeTargets(makeReport())[0].functions[0]
  const inside = (zone, x, y) => (zone.shape === 'ellipse' ? (x / zone.rx) ** 2 + (y / zone.ry) ** 2 <= 1
    : x >= zone.left && x <= zone.right && y >= zone.top && y <= zone.bottom)
  for (const [inner, outer] of [[1, 0], [0, 3], [2, 7], [6, 8], [9, 30], [20, 0]]) {
    for (const expanded of [false, true]) {
      const scene = ringScene(change, testItems(inner, outer), { expanded })
      const zone = (key) => scene.zones.find((item) => item.key === key)
      for (const node of scene.nodes.filter((item) => item.kind === 'test')) {
        const corners = [-1, 1].flatMap((dx) => [-1, 1].map((dy) => [node.x + (dx * node.width) / 2, node.y + (dy * node.height) / 2]))
        const near = node.connection === 'call'
        assert.ok(corners.every(([x, y]) => inside(zone(near ? 'near' : 'far'), x, y)), `${node.key} is outside its zone (${inner}/${outer})`)
        if (!near && zone('near')) assert.ok(corners.every(([x, y]) => !inside(zone('near'), x, y)), `${node.key} touches the near zone (${inner}/${outer})`)
      }
    }
  }
})

test('a line never passes behind a test file it does not connect to', () => {
  const selection = verify(makeReport())
  for (let inner = 0; inner <= 7; inner += 1) {
    for (let outer = 0; outer <= 9; outer += 1) assert.deepEqual(crossings(ringScene(selection, testItems(inner, outer))), [], `${inner}/${outer}`)
  }
})

test('long names keep their end, which is what tells similar test files apart', () => {
  assert.equal(shortName('test_login.py'), 'test_login.py')
  const short = shortName('test_authentication_strategy_database.py', 30)
  assert.ok(short.length <= 30)
  assert.match(short, /^test_auth.*….*_database\.py$/)
})

test('a file name wraps after an underscore instead of losing its middle', () => {
  const lines = (name) => nameLines({ name, width: 210 })
  assert.deepEqual(lines('test_manager.py'), ['test_manager.py'])
  assert.deepEqual(lines('test_authentication_strategy_jwt.py'), ['test_authentication_', 'strategy_jwt.py'])
  assert.ok(lines(`test_${'x'.repeat(80)}.py`).every((line) => line.length <= 22))
})

const paths = (...lists) => lists.map((names) => ({ source: 'target', symbols: ['app/auth.py::verify', ...names] }))
const codeMap = (report, options) => codeScene(report, verify(report), rankedTests(report, verify(report)), options)
const boxNamed = (scene, name) => scene.nodes.find((node) => node.name === name)

test('the code map reads from the change, through the code that uses it, to the tests', () => {
  const scene = codeMap(makeReport())
  const edges = scene.edges.map((edge) => `${edge.from} > ${edge.to} ${edge.kind}`)
  assert.ok(edges.includes('change > code:target:app/views.py::login call'))
  assert.ok(edges.includes('code:target:app/views.py::login > test:tests/test_login.py call'))
  // Code without a traced test is shown too; the cycle back to the change and the older version are not.
  assert.ok(edges.includes('change > code:target:app/admin.py::audit call'))
  assert.ok(!scene.nodes.some((node) => /cycle|old\.py/.test(node.key)))
  assert.equal(boxNamed(scene, 'login()').route, 'POST /login')
  assert.deepEqual(overlaps(scene), [])
  const code = scene.nodes.filter((node) => node.kind === 'code')
  const tests = scene.nodes.filter((node) => node.kind === 'test')
  assert.ok(code.every((node) => node.x > boxNamed(scene, 'verify()').x && tests.every((item) => item.x > node.x)))
  assert.deepEqual(scene.zones.filter((zone) => !zone.file).map((zone) => zone.label), ['Code that uses it', 'Tests'])
})

test('a test file that only loads the change is counted, unless the change edits it', () => {
  const scene = codeMap(makeReport())
  assert.equal(boxNamed(scene, 'test_mail.py'), undefined)
  assert.equal(scene.nodes.find((node) => node.kind === 'more').name, '1 test file only loads this file')
  assert.equal(boxNamed(scene, 'test_auth.py').edited, true)
  assert.equal(scene.edges.find((edge) => edge.to === 'test:tests/test_auth.py').kind, 'import')
  assert.equal(scene.hidden, 0)
})

test('code inside a test file is drawn as that test file, and other test code is labeled', () => {
  const scene = codeMap(makeReport({ evidence_paths: paths(
    ['tests/test_mail.py::token._token'], ['tests/utils.py::sign_in', 'tests/conftest.py::headers']) }))
  assert.ok(!scene.nodes.some((node) => node.name === '_token()'))
  const mail = boxNamed(scene, 'test_mail.py')
  assert.equal(mail.detail, 'A helper calls it')
  assert.equal(scene.edges.find((edge) => edge.to === mail.key).kind, 'call')
  assert.equal(boxNamed(scene, 'sign_in()').kind, 'code')
  assert.deepEqual(scene.zones.filter((zone) => zone.file).map((zone) => zone.label).sort(),
    ['app/views.py', 'tests/conftest.py (test helper)', 'tests/utils.py (test helper)'])
})

test('the list agrees with the map about a helper that calls the change, and keeps its rank', async () => {
  const before = rankedTests(makeReport(), verify(makeReport())).map((item) => item.path)
  const report = makeReport({ evidence_paths: paths(['tests/test_mail.py::token._token'], ['tests/utils.py::sign_in']) })
  const items = rankedTests(report, verify(report))
  assert.deepEqual(items.map((item) => item.path), before)
  assert.deepEqual(items.map(shortLabel), ['Edited · loads the file', 'Calls it indirectly', 'A helper calls it'])
  assert.match(runFirstReason(items.slice(2), verify(report), 'comparison').text, /^A helper in it reaches verify\(\), but no test function was linked to it\.$/)
  const html = await renderComponent('/src/TestMap.jsx', 'TestEvidence', { report, item: items[2], selection: verify(report) })
  assert.match(html, /<code>_token\(\)<\/code>, a helper or fixture in this file, reaches <code>verify\(\)<\/code>/)
  assert.doesNotMatch(html, /No call to/)
})

test('functions of one file share a frame, with their own descriptions', () => {
  const scene = codeMap(makeReport({
    evidence_paths: paths(['app/a.py::Manager.one'], ['app/b.py::other'], ['app/a.py::Manager.two']),
    symbol_locations: [{ source: 'target', id: 'app/a.py::Manager.one', path: 'app/a.py', qualname: 'Manager.one', line_start: 1, line_end: 2, description: 'Start a password reset.' }],
  }))
  assert.equal(boxNamed(scene, 'one()').detail, 'Start a password reset.')
  assert.equal(boxNamed(scene, 'two()').detail, 'in Manager')
  const frames = scene.zones.filter((zone) => zone.file)
  assert.equal(frames.length, 3)
  for (const frame of frames) {
    const inside = scene.nodes.filter((node) => node.x > frame.left && node.x < frame.right && node.y > frame.top && node.y < frame.bottom)
    assert.ok(inside.length && inside.every((node) => node.title.startsWith(`${frame.label}::`)), frame.label)
    assert.ok(inside.every((node) => node.y - node.height / 2 > frame.labelY && node.y + node.height / 2 < frame.bottom), frame.label)
    for (const other of frames) assert.ok(other === frame || other.top >= frame.bottom || other.bottom <= frame.top || other.left >= frame.right || other.right <= frame.left)
  }
})

test('a test three steps away is still easy to read beside the list of changes', () => {
  const chain = ['app/auth.py::verify', 'app/a.py::one', 'app/b.py::two', 'tests/test_far.py::test_far']
  const scene = codeMap(makeReport({ evidence_paths: [], related_tests: [chain.at(-1)], test_suggestions: [{
    path: 'tests/test_far.py', reason: 'call', distance: 3, source: 'target',
    links: [{ kind: 'call', changed: chain[0], distance: 3, source: 'target', chain }] }] }))
  assert.ok(fitView(scene, 910, 470).k > 0.85)
})

test('lines share one trunk for each box, and a direct test is reached above the code, behind no box', () => {
  const direct = ['app/auth.py::verify', 'tests/test_direct.py::test_direct']
  const early = ['app/auth.py::verify', 'app/many.py::one', 'tests/test_early.py::test_early']
  const report = makeReport({ evidence_paths: paths(['app/many.py::one', 'app/many.py::two'], ['app/many.py::one', 'app/b.py::three'], ['app/b.py::four', 'app/b.py::five'], ['app/c.py::seven']) })
  report.test_suggestions.push(...[direct, early].map((chain) => ({
    path: chain.at(-1).split('::')[0], reason: 'call', distance: chain.length - 1, source: 'target', links: [call(chain[0], chain)] })))
  const scene = codeMap(report)
  assert.deepEqual(overlaps(scene), [])
  assert.deepEqual(crossings(scene), [])
  const owners = new Map()
  for (const edge of scene.edges) {
    for (const [x] of edge.route.slice(1, -1)) owners.set(x, (owners.get(x) || new Set()).add(`${edge.from} ${edge.kind}`))
  }
  assert.ok([...owners.values()].every((names) => names.size === 1))
  const { top, label, labelX, labelY } = scene.zones.find((zone) => zone.key === 'code')
  const behindLabel = scene.edges.flatMap(({ route }) => route.slice(1).map((point, index) => [route[index], point]))
    .filter(([a, b]) => a[0] === b[0] && Math.abs(a[0] - labelX) < label.length * 4 && Math.min(a[1], b[1]) < labelY && Math.max(a[1], b[1]) > labelY)
  assert.deepEqual(behindLabel, [])
  const highest = (name) => Math.min(...scene.edges.find((edge) => edge.to === `test:tests/${name}`).route.map(([, y]) => y))
  assert.ok(highest('test_direct.py') < top && highest('test_early.py') < top)
  assert.notEqual(highest('test_direct.py'), highest('test_early.py'))
  const view = fitView(scene, 910, 640)
  assert.ok(highest('test_direct.py') * view.k + view.y > 0)
})

test('a long code map opens at the top with its labels, and Fit still shows all of it', () => {
  const scene = codeMap(makeReport({ evidence_paths: paths(...Array.from({ length: 30 }, (_, i) => [`app/many.py::Helper.caller_${i}`])) }))
  const view = fitView(scene, 910, 640, 0.65)
  assert.ok(view.k >= 0.85)
  assert.ok(scene.zones.every((zone) => zone.file || zone.labelY * view.k + view.y > 0))
  const change = boxNamed(scene, 'verify()')
  assert.ok((change.y + change.height / 2) * view.k + view.y < 640)
  const all = fitView(scene, 910, 640)
  assert.ok(scene.nodes.every((node) => (node.y + node.height / 2) * all.k + all.y <= 640))
})

test('a whole-file code map starts from the changed function that each call reaches', () => {
  const report = makeReport()
  const file = changeTargets(report)[0]
  const scene = codeScene(report, file, rankedTests(report, file))
  const edges = scene.edges.map((edge) => `${edge.from} > ${edge.to}`)
  assert.ok(edges.includes('change > code:target:app/auth.py::verify'))
  assert.ok(edges.includes('code:target:app/auth.py::verify > code:target:app/views.py::login'))
})

test('the code map stops at its limit and says how many boxes are left', () => {
  const report = makeReport({ evidence_paths: paths(...Array.from({ length: 90 }, (_, i) => [`app/many.py::caller_${i}`])) })
  const scene = codeMap(report, { limit: 40 })
  assert.equal(scene.nodes.filter((node) => node.kind !== 'more').length, 40)
  assert.ok(scene.hidden > 0)
  assert.ok(boxNamed(scene, 'test_login.py'), 'tests come before other callers')
  assert.equal(codeMap(report, { limit: 200 }).hidden, 0)
})

test('a path longer than the limit shows its first part, not an empty map', async () => {
  const report = makeReport({ test_suggestions: [], evidence_paths: paths(Array.from({ length: 70 }, (_, i) => `app/deep.py::step_${i}`)) })
  const scene = codeMap(report, { limit: 40 })
  assert.equal(scene.nodes.length, 40)
  assert.equal(scene.hidden, 31)
  assert.ok(boxNamed(scene, 'step_38()') && !boxNamed(scene, 'step_39()'))
  assert.doesNotMatch(await renderComponent('/src/TestMap.jsx', 'default', { report }), /No other code/)
})

test('one caller sits level with the change, so the line between them is straight', () => {
  const scene = codeMap(makeReport({ test_suggestions: [], evidence_paths: paths(['app/a.py::one']) }))
  assert.equal(boxNamed(scene, 'one()').y, boxNamed(scene, 'verify()').y)
})

test('the map opens on the code when other code uses the change, and on the tests when none does', async () => {
  const pressed = async (report) => (await renderComponent('/src/TestMap.jsx', 'default', { report })).match(/aria-pressed="true">(Code|Tests)</)[1]
  assert.equal(await pressed(makeReport()), 'Code')
  const direct = ['app/auth.py::verify', 'tests/test_login.py::test_login']
  const report = makeReport({ evidence_paths: paths([direct[1]], ['tests/utils.py::sign_in']) })
  report.test_suggestions[1].links = [call(direct[0], direct)]
  assert.equal(await pressed(report), 'Tests')
})

test('the whole change map connects every changed file to its tests', () => {
  const report = makeReport()
  const items = rankedTests(report, WHOLE_CHANGE)
  assert.deepEqual(items.map((item) => item.path), report.test_suggestions.map((item) => item.path))
  const scene = overviewScene(report, changeTargets(report), items)
  const edges = scene.edges.map((edge) => `${edge.from} > ${edge.to} ${edge.kind}`).sort()
  assert.deepEqual(edges, [
    'file:app/auth.py > test:tests/test_auth.py import',
    'file:app/auth.py > test:tests/test_login.py call',
    'file:app/auth.py > test:tests/test_mail.py import',
    'file:app/mail.py > test:tests/test_mail.py import',
  ])
  assert.deepEqual(overlaps(scene), [])
  // An edited test file is drawn once, as a test.
  assert.equal(scene.nodes.filter((node) => node.title === 'tests/test_auth.py').length, 1)
})

test('highlighting follows a box to the change and to its tests, not to its neighbors', () => {
  const scene = codeMap(makeReport())
  const found = connectedTo(scene, 'code:target:app/views.py::login')
  assert.deepEqual([...found.nodes].sort(), ['change', 'code:target:app/views.py::login', 'test:tests/test_login.py'])
  assert.equal(found.edges.size, 2)
})

test('zooming keeps the point under the pointer still and stays within limits', () => {
  const view = { x: 100, y: 50, k: 1 }
  const zoomed = zoomAt(view, 1.5, { x: 300, y: 200 })
  close((300 - zoomed.x) / zoomed.k, (300 - view.x) / view.k)
  close((200 - zoomed.y) / zoomed.k, (200 - view.y) / view.k)
  assert.ok(zoomAt(view, 1000, { x: 0, y: 0 }).k <= 3)
  assert.ok(zoomAt(view, 0.0001, { x: 0, y: 0 }).k > 0)
})

test('fitting shows every box when the map is not too large to read', () => {
  const scene = ringScene(verify(makeReport()), testItems(6, 8))
  const view = fitView(scene, 900, 470)
  for (const node of scene.nodes) {
    assert.ok((node.x - node.width / 2) * view.k + view.x >= 0 && (node.x + node.width / 2) * view.k + view.x <= 900, node.key)
    assert.ok((node.y - node.height / 2) * view.k + view.y >= 0 && (node.y + node.height / 2) * view.k + view.y <= 470, node.key)
  }
})

test('the saved image contains every box and escapes names', () => {
  const selection = { ...verify(makeReport()), name: 'a<b>&"c"' }
  const svg = sceneToSvg(ringScene(selection, testItems(2, 1)), 'Fix <login> & more')
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/)
  assert.match(svg, /a&lt;b&gt;&amp;/)
  assert.match(svg, /Fix &lt;login&gt; &amp; more/)
  assert.match(svg, /test_in_0\.py/)
  assert.match(svg, /test_out_0\.py/)
  assert.doesNotMatch(svg, /<login>/)
})

test('the map offers its views, zoom controls, and a whole change choice', async () => {
  const html = await renderComponent('/src/TestMap.jsx', 'default', { report: makeReport() })
  assert.match(html, /aria-pressed="true">Code<\/button>/)
  assert.match(html, /aria-pressed="false">Tests<\/button>/)
  for (const label of ['Zoom in', 'Zoom out']) assert.match(html, new RegExp(`aria-label="${label}"`))
  assert.match(html, /Save image/)
  assert.match(html, /Whole comparison/)
  const single = await renderComponent('/src/TestMap.jsx', 'default', { report: makeReport({
    changed_python_files: ['app/auth.py'], changed_symbols: [makeReport().changed_symbols[0]] }) })
  assert.doesNotMatch(single, /Whole comparison/)
})

test('a changed function shows every route it handles, and a partial address is labeled', async () => {
  const report = makeReport({ affected_routes: [
    { symbol_id: 'app/auth.py::verify', method: 'GET', path: '/verify', registration: 'registered' },
    { symbol_id: 'app/auth.py::verify', method: 'POST', path: '/check', registration: 'declared' },
  ] })
  const html = await renderComponent('/src/TestMap.jsx', 'default', { report })
  assert.match(html, /Handles <code>GET \/verify<\/code>/)
  assert.match(html, /Declares <code>POST \/check<\/code>\. No app registration was found/)
})

test('a link from the report opens its test, its changed function, or code beyond the first boxes', () => {
  const callers = Array.from({ length: 60 }, (_, index) => ({ source: 'target', symbols: ['app/auth.py::verify', `app/many.py::caller_${index}`] }))
  const report = makeReport({ evidence_paths: callers })
  const verify = changeTargets(report)[0].functions[0]
  const items = rankedTests(report, verify)
  const start = (identifier) => focusedStart(report, verify, items, identifier)
  assert.deepEqual(start('tests/test_login.py::test_login'), { limit: 40, cardKey: 'test:tests/test_login.py', testPath: 'tests/test_login.py' })
  assert.deepEqual(start('app/auth.py::verify'), { limit: 40, cardKey: null, testPath: null })
  assert.deepEqual(start('app/many.py::caller_59'), { limit: Infinity, cardKey: 'code:target:app/many.py::caller_59', testPath: null })
})

test('opening a box moves the view only when the box is outside it', () => {
  const view = { x: 0, y: 0, k: 1 }
  const box = { x: 100, y: 100, width: 50, height: 20 }
  assert.equal(bringIntoView(view, box, { right: 400, height: 300 }), view)
  const far = { ...box, x: 900 }
  const moved = bringIntoView(view, far, { right: 400, height: 300 })
  assert.equal(far.x + far.width / 2 + moved.x, 388)
  assert.equal(moved.y, view.y)
})

test('the card for a box never covers that box', () => {
  const selection = { kind: 'function', key: 'change', id: 'app/auth.py::verify', name: 'verify', path: 'app/auth.py' }
  const items = Array.from({ length: 14 }, (_, index) => ({
    path: `tests/test_${index}.py`, rank: index + 1, connection: index < 6 ? 'call' : 'import', distance: 1, group: index < 6 ? 1 : 2 }))
  const scene = ringScene(selection, items)
  const [width, height, card] = [900, 470, 380]
  const view = fitView(scene, width, height)
  for (const node of scene.nodes.filter((item) => item.kind === 'test')) {
    const placed = besideCard(view, node, card, width, height)
    const left = node.x * placed.view.k + placed.view.x - (node.width * placed.view.k) / 2
    const right = left + node.width * placed.view.k
    assert.ok(placed.onLeft ? left >= 10 + card && right <= width : left >= 0 && right <= width - card - 10, node.title)
  }
})
