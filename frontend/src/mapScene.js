import { symbolLabel } from './connections.js'
import { findLocation, findRoutes } from './functionFacts.js'
import {
  fileName, folderName, INNER_LIMIT, isTestPath, OUTER_LIMIT, pathsFrom, rankedTests, ringLayout, ringSlots, selectionLabel, shortLabel,
} from './testMap.js'

// A scene is plain data: boxes with a center and a size, and lines between them. The canvas and the
// saved image draw the same scene, and tests can check its positions without a browser.

const TEST = { width: 210, height: 50 }
const CHANGE = { width: 240, height: 72 }
const CODE = { width: 250, height: 50 }
const WIDE = 250
const MORE = { width: 190, height: 26 }
const GAP = 18
const ZONE_PAD = 20
const ZONE_HEAD = 38
export const NEAR_LABEL = 'Run these first'
export const FAR_LABEL = 'Load the changed file'
export const CODE_LABEL = 'Code that uses it'
export const TESTS_LABEL = 'Tests'
// The code view uses slimmer boxes, so that a test three steps away still fits without shrinking.
const STEP = 204
const COLUMN = 264
const FRAME = { pad: 8, head: 28, gap: 14, row: 8 }
const CODE_PAD = 12
const TEST_ROW = 10
const LANE = 10
const MAX_HEIGHT = 640
const MIN_ZOOM = 0.2
const MAX_ZOOM = 3
const CHANGE_NAMES = { added: 'Added', deleted: 'Deleted', renamed: 'Moved' }
export const STEP_LIMIT = 40
export const OVERVIEW_LIMIT = 24

function changeNode(selection, width = CHANGE.width) {
  const isFile = selection.kind === 'file'
  return {
    key: 'change', kind: 'change', x: 0, y: 0, ...CHANGE, width,
    label: isFile ? 'Changed file' : [CHANGE_NAMES[selection.changeType] || 'Changed', selection.size].filter(Boolean).join(' · '),
    name: isFile ? selection.name : selectionLabel(selection),
    detail: isFile ? folderName(selection.path) : selection.path,
    title: isFile ? selection.path : selection.id,
  }
}

function testNode(item, x = 0, y = 0, width = TEST.width) {
  return {
    key: `test:${item.path}`, kind: 'test', x, y, width, height: TEST.height, item, rank: item.rank, title: item.path,
    name: fileName(item.path), detail: shortLabel(item), connection: item.connection, edited: item.edited,
    former: item.former,
  }
}

/** Every test file beside the change: edited and traced on the right, import-only on the left. A long
 * side uses two columns, with the second one in the gaps of the first so that no line crosses a box. */
function sideBySide(items, side) {
  const double = items.length > 12
  const row = TEST.height + GAP
  const height = double ? (items.length - 1) / 2 : items.length - 1
  return items.map((item, index) => {
    const second = double && index % 2 === 1
    const node = testNode(item, side * (second ? 680 : 400), ((double ? index / 2 : index) - height / 2) * row, WIDE)
    return second ? { ...node, entry: side * 260 } : node
  })
}

/** A shaded area behind a group of boxes, with its meaning written at the top. Tone 0 is the strongest. */
function zoneAround(key, nodes, label, tone) {
  if (!nodes.length) return []
  const box = sceneBounds({ nodes })
  const top = box.top - ZONE_HEAD
  const bottom = box.bottom + ZONE_PAD
  const left = box.left - ZONE_PAD
  const right = box.right + ZONE_PAD
  return [{ key, shape: 'rect', left, top, right, bottom, label, tone, labelX: (left + right) / 2, labelY: top + ZONE_HEAD / 2 }]
}

/** In a labelled far zone the label already says how the test is linked, so its box shows only the name. */
function nameOnly(nodes) {
  return nodes.map((node) => (node.kind === 'test' && node.item.group === 2 && !node.former && !node.item.helper ? { ...node, lines: nameLines(node) } : node))
}

/** The far zone is larger than the frame, so it reads as the ground around the near one. */
function ringZones(inner, outer) {
  return [
    ...(outer.length ? [{ key: 'far', shape: 'ellipse', rx: 1800, ry: 900, label: FAR_LABEL, tone: 2, labelX: 0, labelY: -232 }] : []),
    ...(inner.length ? [{ key: 'near', shape: 'ellipse', rx: 420, ry: 156, label: NEAR_LABEL, tone: 0, labelX: 0, labelY: -156 }] : []),
  ]
}

/** The selected change in the middle, with its test files around it. */
export function ringScene(selection, items, { expanded = false } = {}) {
  const layout = expanded ? ringLayout(items, { innerLimit: Infinity, outerLimit: Infinity }) : ringLayout(items)
  const { inner, outer } = layout
  const rings = inner.length <= INNER_LIMIT && outer.length <= OUTER_LIMIT
  const slots = rings && ringSlots(inner.length, outer.length)
  const tests = rings
    ? [...inner.map((item, index) => testNode(item, ...slots.inner[index])), ...outer.map((item, index) => testNode(item, ...slots.outer[index]))]
    : [...sideBySide(inner, 1), ...sideBySide(outer, -1)]
  const nodes = [changeNode(selection), ...tests]
  if (layout.innerHidden) nodes.push({ key: 'more:inner', kind: 'more', x: 0, y: rings ? 178 : 166, ...MORE, name: `+${layout.innerHidden} more edited or calling it` })
  if (layout.outerHidden) nodes.push({ key: 'more:outer', kind: 'more', x: 0, y: 212, ...MORE, name: `+${layout.outerHidden} more that only load it` })
  return {
    shape: rings ? 'radial' : 'flow', nodes: nameOnly(nodes),
    ripples: rings && outer.length ? [{ rx: 535, ry: 212 }, { rx: 660, ry: 272 }] : [],
    zones: rings ? ringZones(inner, outer) : [
      ...zoneAround('far', tests.filter((node) => node.x < 0), FAR_LABEL, 2), ...zoneAround('near', tests.filter((node) => node.x > 0), NEAR_LABEL, 0)],
    hidden: layout.innerHidden + layout.outerHidden,
    edges: tests.filter((node) => node.connection !== 'self').map((node) => ({
      key: `change>${node.key}`, from: 'change', to: node.key, kind: node.connection, former: node.item.former })),
  }
}

/** The change on the left, the code that uses it in the middle, and the tests that reach that code on
 * the right. Paths to tests are added first, so the limit hides other code before it hides tests. */
export function codeScene(report, selection, items, { limit = STEP_LIMIT } = {}) {
  const nodes = new Map([['change', changeNode(selection, STEP)]])
  const edges = new Map()
  const skipped = new Set()
  const itemFor = new Map(items.map((item) => [item.path, item]))
  const isFile = selection.kind === 'file'

  function codeNode(source, id) {
    const [route, ...otherRoutes] = findRoutes(report, source, id)
    const { file, name } = symbolLabel(id)
    const owner = name.split('.').slice(0, -1).join('.')
    return {
      key: `code:${source}:${id}`, kind: 'code', ...CODE, width: STEP, symbol: id, source, title: id, file, name: `${name.split('.').at(-1)}()`,
      detail: findLocation(report, source, id)?.description || (owner && `in ${owner}`),
      route: route && `${route.method} ${route.path}${otherRoutes.length ? ` +${otherRoutes.length}` : ''}`,
      changed: report.changed_symbols.some((symbol) => symbol.id === id && (symbol.change_type === 'deleted') === (source === 'base')),
    }
  }
  function add(chain, kind, source) {
    let from = 'change'
    for (const [index, node] of chain.entries()) {
      if (!nodes.has(node.key) && nodes.size >= limit) {
        chain.slice(index).filter((item) => !nodes.has(item.key)).forEach((item) => skipped.add(item.key))
        return
      }
      if (!nodes.has(node.key)) nodes.set(node.key, node)
      const key = `${from}>${node.key}`
      // A file box only contains its changed functions, so the first line there is not a call.
      const callee = index ? chain[index - 1].symbol : isFile ? null : selection.id
      if (kind && !edges.has(key)) {
        edges.set(key, { key, from, to: node.key, kind, former: source === 'base', source, caller: node.symbol, callee })
      }
      from = node.key
    }
  }
  /** A path stops at the first suggested test file, which stands for all the code inside it. */
  function addCalls(symbols, source) {
    const ids = symbols.filter((id) => !id.endsWith(' (cycle)')).slice(isFile ? 0 : 1)
    const end = ids.findIndex((id) => itemFor.has(symbolLabel(id).file))
    add((end === -1 ? ids : ids.slice(0, end + 1)).map((id, index) => {
      if (index !== end) return codeNode(source, id)
      const item = itemFor.get(symbolLabel(id).file)
      return { ...testNode(item, 0, 0, STEP), ...(item.helper && { connection: 'call' }), symbol: id }
    }), 'call', source)
  }

  for (const item of items) {
    if (item.connection === 'call') addCalls(item.call.chain, item.call.source)
    else if (item.helper) addCalls(item.helper.chain, item.helper.source)
    else if (item.group === 0) add([testNode(item, 0, 0, STEP)], item.connection === 'import' && 'import', item.imported?.source)
  }
  for (const { symbols, source } of pathsFrom(report, selection)) addCalls(symbols, source)
  const unlinked = items.filter((item) => item.group === 2 && !nodes.has(`test:${item.path}`) && !skipped.has(`test:${item.path}`)).length
  return { shape: 'flow', grows: true, arrows: true, hidden: skipped.size, ...codeLayout(nodes, [...edges.values()], unlinked) }
}

/** How many calls each piece of code is from the change. */
function callDepths(edges) {
  const depth = new Map([['change', 0]])
  for (const [key, steps] of depth) {
    for (const edge of edges) if (edge.from === key && !depth.has(edge.to)) depth.set(edge.to, steps + 1)
  }
  return depth
}

/** One column for each step through the code, with the functions of one file in a shared frame, then a
 * column of tests in the order to run them. */
function codeLayout(nodes, edges, unlinked) {
  const depth = callDepths(edges)
  const all = [...nodes.values()]
  const columns = []
  for (const node of all.filter((item) => item.kind === 'code')) (columns[depth.get(node.key) - 1] ||= []).push(node)
  const y = new Map([['change', 0]])
  const placed = []
  const frames = []

  for (const [index, column] of columns.entries()) {
    const x = (index + 1) * COLUMN
    const pull = (node) => {
      const from = edges.filter((edge) => edge.to === node.key && y.has(edge.from)).map((edge) => y.get(edge.from))
      return from.reduce((sum, value) => sum + value, 0) / from.length
    }
    const ordered = column.map((node) => ({ node, pull: pull(node) })).sort((left, right) => left.pull - right.pull)
    const files = new Map()
    for (const { node } of ordered) files.set(node.file, [...(files.get(node.file) || []), node])
    let top = 0
    for (const [file, members] of files) {
      const first = top + FRAME.head + CODE.height / 2
      members.forEach((node, row) => {
        y.set(node.key, first + row * (CODE.height + FRAME.row))
        placed.push({ ...node, x, y: y.get(node.key) })
      })
      const bottom = y.get(members.at(-1).key) + CODE.height / 2 + FRAME.pad
      const left = x - STEP / 2 - FRAME.pad
      frames.push({
        key: `file:${index}:${file}`, shape: 'rect', file: true, tone: 'file', left, right: x + STEP / 2 + FRAME.pad, top, bottom,
        label: `${file.split('/').slice(-2).join('/')}${isTestPath(file) ? ' (test helper)' : ''}`, labelX: left + FRAME.pad, labelY: top + FRAME.head / 2,
      })
      top = bottom + FRAME.gap
    }
  }

  const codeRight = columns.length * COLUMN + STEP / 2 + FRAME.pad + CODE_PAD
  const testX = columns.length ? codeRight + 40 + CODE_PAD + STEP / 2 : COLUMN
  const tests = all.filter((node) => node.kind === 'test').sort((left, right) => left.rank - right.rank)
    .map((node, row) => ({ ...node, x: testX, y: TEST.height / 2 + row * (TEST.height + TEST_ROW) }))
  const code = columns.length ? [{
    key: 'code', shape: 'rect', left: COLUMN - STEP / 2 - FRAME.pad - CODE_PAD, right: codeRight, top: -ZONE_HEAD,
    bottom: Math.max(...frames.map((frame) => frame.bottom)) + CODE_PAD, label: CODE_LABEL, tone: 0,
  }] : []
  const zones = [...code, ...tests.length ? [{
    key: 'tests', shape: 'rect', left: testX - STEP / 2 - CODE_PAD, right: testX + STEP / 2 + CODE_PAD, top: -ZONE_HEAD,
    bottom: tests.at(-1).y + TEST.height / 2 + CODE_PAD, label: TESTS_LABEL, tone: 2,
  }] : []].map((zone) => ({ ...zone, labelX: zone.key === 'code' ? COLUMN : testX, labelY: zone.top + ZONE_HEAD / 2 }))

  // The change sits level with the middle of what it reaches, but a long map must open with it in view.
  const rows = (columns.length ? placed.filter((node) => node.x === COLUMN) : tests).map((node) => node.y)
  const middle = rows.length ? (Math.min(...rows) + Math.max(...rows)) / 2 : TEST.height / 2
  const change = { ...nodes.get('change'), y: middle > 170 ? rows.findLast((row) => row <= 170) ?? 170 : middle }
  const more = unlinked ? [{
    key: 'more:unlinked', kind: 'more', x: testX, y: tests.length ? zones.at(-1).bottom + 26 : TEST.height / 2, ...MORE, width: STEP + 24,
    name: `${unlinked} test ${unlinked === 1 ? 'file only loads' : 'files only load'} this file`,
  }] : []
  const drawn = [change, ...placed, ...tests, ...more]
  return { zones: [...zones, ...frames], nodes: drawn, edges: routes(drawn, edges, depth, columns.length, codeRight) }
}

/** Lines from one box share a vertical trunk, so they do not fan out side by side. Each box, and each
 * kind of link, has its own trunk. A line that skips code runs above it instead of behind it. */
function routes(nodes, edges, depth, codeColumns, codeRight) {
  const at = new Map(nodes.map((node) => [node.key, node]))
  const isTest = (edge) => at.get(edge.to).kind === 'test'
  const forward = (edge) => isTest(edge) || depth.get(edge.to) > depth.get(edge.from)
  const name = (edge) => `${edge.from} ${edge.kind}`
  const gaps = Array.from({ length: codeColumns + 1 }, () => [])
  const lanes = []
  const once = (list, value) => { if (!list.includes(value)) list.push(value) }
  for (const edge of edges.filter(forward)) {
    once(gaps[depth.get(edge.from)], name(edge))
    if (isTest(edge)) once(gaps[codeColumns], name(edge))
    if (isTest(edge) && depth.get(edge.from) < codeColumns) once(lanes, name(edge))
  }
  function trunk(gap, edge) {
    const names = gaps[gap]
    const middle = !codeColumns ? COLUMN / 2 : gap === codeColumns ? codeRight + 20 : gap === 0 ? COLUMN / 2 - CODE_PAD / 2 : (gap + 0.5) * COLUMN
    return middle + (names.indexOf(name(edge)) - (names.length - 1) / 2) * Math.min(8, 34 / names.length)
  }
  return edges.map((edge) => {
    if (!forward(edge)) return edge
    const [from, to] = [at.get(edge.from), at.get(edge.to)]
    const start = [from.x + from.width / 2, from.y]
    const end = [to.x - to.width / 2, to.y]
    const first = trunk(depth.get(edge.from), edge)
    if (!lanes.includes(name(edge)) || !isTest(edge)) return { ...edge, route: [start, [first, from.y], [first, to.y], end] }
    const lane = -ZONE_HEAD - LANE * (lanes.indexOf(name(edge)) + 1)
    const last = trunk(codeColumns, edge)
    return { ...edge, route: [start, [first, from.y], [first, lane], [last, lane], [last, to.y], end] }
  })
}

/** Opens the function that a link in the report points to, with the box that stands for it. */
export function focusedStart(report, selection, items, identifier) {
  const path = symbolLabel(identifier).file
  const scene = codeScene(report, selection, items)
  const find = ({ nodes }) => nodes.find((node) => node.kind === 'code' && node.symbol === identifier)
    || nodes.find((node) => node.kind === 'test' && node.title === path)
  const limit = identifier === selection.id || find(scene) ? STEP_LIMIT : Infinity
  const node = identifier === selection.id ? null : find(limit === STEP_LIMIT ? scene : codeScene(report, selection, items, { limit }))
  return { limit, cardKey: node?.key || null, testPath: node?.kind === 'test' ? path : null }
}

/** Changed files in the middle, edited and traced tests on the right, import-only tests on the left. */
export function overviewScene(report, targets, items, { expanded = false } = {}) {
  const limit = expanded ? Infinity : OVERVIEW_LIMIT
  const strong = items.filter((item) => item.group < 2)
  const weak = items.filter((item) => item.group === 2)
  const tests = new Set(items.map((item) => item.path))
  const links = new Map(targets.map((target) => [target.key, rankedTests(report, target).filter((item) => item.connection !== 'self')]))
  const files = targets.filter((target) => !tests.has(target.path) || links.get(target.key).some((item) => item.path !== target.path))

  function stack(list, x, build) {
    const visible = list.slice(0, limit)
    return visible.map((entry, index) => build(entry, x, (index - (visible.length - 1) / 2) * (TEST.height + GAP)))
  }
  const fileNode = (target, x, y) => ({
    key: target.key, kind: 'target', x, y, ...CODE, target, title: target.path, name: target.name,
    detail: target.functions.length
      ? `${target.functions.length} changed ${target.functions.length === 1 ? 'function' : 'functions'}`
      : 'Changed outside functions',
  })
  const wideTest = (item, x, y) => testNode(item, x, y, WIDE)
  const nodes = [...stack(files, 0, fileNode), ...stack(strong, 400, wideTest), ...stack(weak, -400, wideTest)]
  const zones = [...zoneAround('far', nodes.filter((node) => node.x < 0), FAR_LABEL, 2), ...zoneAround('near', nodes.filter((node) => node.x > 0), NEAR_LABEL, 0)]
  const shown = new Set(nodes.map((node) => node.key))
  const hidden = [files, strong, weak].reduce((sum, list) => sum + Math.max(0, list.length - limit), 0)
  if (hidden) {
    const bottom = Math.max(...nodes.map((node) => node.y))
    nodes.push({ key: 'more:all', kind: 'more', x: 0, y: bottom + 70, ...MORE, name: `+${hidden} more files` })
  }
  const edges = files.flatMap((target) => links.get(target.key).map((item) => ({
    key: `${target.key}>test:${item.path}`, from: target.key, to: `test:${item.path}`, kind: item.connection, former: item.former,
  }))).filter((edge) => shown.has(edge.from) && shown.has(edge.to))
  return { shape: 'flow', zones, nodes: nameOnly(nodes), edges, hidden }
}

/** The boxes and lines on every route from the change through this box to its tests. */
export function connectedTo(scene, key) {
  const nodes = new Set([key])
  const edges = new Set()
  for (const [near, far] of [['from', 'to'], ['to', 'from']]) {
    const seen = new Set([key])
    for (const current of seen) {
      for (const edge of scene.edges) {
        if (edge[near] !== current) continue
        edges.add(edge.key)
        nodes.add(edge[far])
        seen.add(edge[far])
      }
    }
  }
  return { nodes, edges }
}

export function sceneBounds(scene) {
  return {
    left: Math.min(...scene.nodes.map((node) => node.x - node.width / 2)),
    right: Math.max(...scene.nodes.map((node) => node.x + node.width / 2)),
    top: Math.min(...scene.nodes.map((node) => node.y - node.height / 2)),
    bottom: Math.max(...scene.nodes.map((node) => node.y + node.height / 2)),
  }
}

/** The boxes together with the zones and lines that must stay visible around them. */
function drawnBounds(scene) {
  const box = sceneBounds(scene)
  const lanes = (scene.zones || []).filter((zone) => zone.shape === 'rect')
  const heights = scene.edges.flatMap((edge) => (edge.route || []).map(([, y]) => y))
  return {
    left: Math.min(box.left, ...lanes.map((zone) => zone.left)), right: Math.max(box.right, ...lanes.map((zone) => zone.right)),
    top: Math.min(box.top, ...lanes.map((zone) => zone.top), ...heights), bottom: Math.max(box.bottom, ...lanes.map((zone) => zone.bottom)),
  }
}

/** A taller frame for a view with many boxes in one column, instead of smaller boxes. */
export function frameHeight(scene) {
  if (!scene.grows) return undefined
  const box = drawnBounds(scene)
  return Math.min(MAX_HEIGHT, Math.max(470, box.bottom - box.top + 24))
}

/** Shows the whole map. With `smallest`, a very large map starts at that readable size instead. */
export function fitView(scene, width, height, smallest = MIN_ZOOM) {
  const box = drawnBounds(scene)
  const wide = box.right - box.left + 32
  const tall = box.bottom - box.top + 24
  // A tall code view opens at a readable size from the top, and the rest is below.
  const opens = scene.grows && smallest > MIN_ZOOM
  const k = Math.max(smallest, Math.min(1, width / wide, Math.max(height / tall, opens ? 0.85 : 0)))
  const startsLeft = wide * k > width + 1 && scene.nodes.some((node) => node.key === 'change') && scene.shape === 'flow'
  const middle = tall * k > height + 1 ? 0 : (box.top + box.bottom) / 2
  return {
    x: startsLeft ? 16 - box.left * k : width / 2 - ((box.left + box.right) / 2) * k,
    y: scene.grows && tall * k > height + 1 ? 12 - box.top * k : height / 2 - middle * k,
    k,
  }
}

const EDGE = 12

/** Moves the view just enough to show the whole box between `left` and `right`. */
export function bringIntoView(view, node, { left = 0, right, height }) {
  const x = node.x * view.k + view.x
  const y = node.y * view.k + view.y
  const halfWidth = (node.width * view.k) / 2 + EDGE
  const halfHeight = (node.height * view.k) / 2 + EDGE
  const shift = (center, half, start, end) => Math.max(start + half - center, Math.min(0, end - half - center))
  const dx = shift(x, halfWidth, left, right)
  const dy = shift(y, halfHeight, 0, height)
  return dx || dy ? { ...view, x: view.x + dx, y: view.y + dy } : view
}

/** Puts the card on the side away from its box, then moves the map if the card still covers the box. */
export function besideCard(view, node, cardWidth, width, height) {
  const onLeft = node.x * view.k + view.x > width / 2
  const taken = cardWidth + EDGE
  const fits = width - taken >= node.width * view.k + 2 * EDGE
  const area = { left: fits && onLeft ? taken : 0, right: fits && !onLeft ? width - taken : width, height }
  return { onLeft, view: bringIntoView(view, node, area) }
}

export function zoomAt(view, factor, point) {
  const k = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, view.k * factor))
  const ratio = k / view.k
  return { x: point.x - (point.x - view.x) * ratio, y: point.y - (point.y - view.y) * ratio, k }
}

function borderPoint(from, to) {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const scale = Math.min((from.width / 2) / (Math.abs(dx) || 1e-9), (from.height / 2) / (Math.abs(dy) || 1e-9), 1)
  return { x: from.x + dx * scale, y: from.y + dy * scale }
}

const CORNER = 8

/** A line through these points, with its corners rounded. */
function routePath(points) {
  const [first, ...rest] = points.filter(([x, y], index) => !index || x !== points[index - 1][0] || y !== points[index - 1][1])
  const parts = [`M ${first[0]} ${first[1]}`]
  let before = first
  rest.forEach((point, index) => {
    const after = rest[index + 1]
    if (!after) { parts.push(`L ${point[0]} ${point[1]}`); return }
    const toward = (other) => {
      const length = Math.hypot(other[0] - point[0], other[1] - point[1])
      const part = Math.min(CORNER, length / 2) / length
      return `${point[0] + (other[0] - point[0]) * part} ${point[1] + (other[1] - point[1]) * part}`
    }
    parts.push(`L ${toward(before)} Q ${point[0]} ${point[1]}, ${toward(after)}`)
    before = point
  })
  return parts.join(' ')
}

export function edgePath(scene, from, to, route) {
  if (route) return routePath(route)
  if (scene.shape === 'radial') {
    const start = borderPoint(from, to)
    const end = borderPoint(to, from)
    return `M ${start.x} ${start.y} L ${end.x} ${end.y}`
  }
  if (from.x === to.x) {
    const x = from.x + from.width / 2
    return `M ${x} ${from.y} C ${x + 50} ${from.y}, ${x + 50} ${to.y}, ${to.x + to.width / 2} ${to.y}`
  }
  const side = to.x > from.x ? 1 : -1
  const start = from.x + (side * from.width) / 2
  const end = to.x - (side * to.width) / 2
  const turn = to.entry ?? end
  const middle = (start + turn) / 2
  return `M ${start} ${from.y} C ${middle} ${from.y}, ${middle} ${to.y}, ${turn} ${to.y}${to.entry === undefined ? '' : ` L ${end} ${to.y}`}`
}

/** Drops the middle of a long name, because the end is what tells similar files apart. */
export function shortName(name, length = 28) {
  if (name.length <= length) return name
  const end = Math.ceil((length - 1) * 0.6)
  return `${name.slice(0, length - 1 - end)}…${name.slice(-end)}`
}

/** The whole file name on one or two lines, broken after an underscore; only a very long one is shortened. */
export function nameLines(node) {
  const length = Math.floor((node.width - 46) / 7.3)
  if (node.name.length <= length) return [node.name]
  const cut = node.name.lastIndexOf('_', length - 1) + 1
  const first = cut > 5 ? node.name.slice(0, cut) : node.name.slice(0, length)
  return [first, shortName(node.name.slice(first.length), length)]
}

/** How many characters of the small label font fit in a box. */
export function nameLength(node) {
  return Math.floor(node.kind === 'change' ? node.width / 8 : (node.width - (node.kind === 'test' ? 46 : 24)) / 6.1)
}

const XML = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const escapeXml = (text) => String(text).replace(/[&<>"']/g, (character) => XML[character])
const MONO = 'font-family="Consolas, Menlo, monospace" font-weight="600"'
const CENTERED = 'text-anchor="middle"'

function svgText(x, y, value, size, color, extra = '') {
  return `<text x="${x}" y="${y}" font-size="${size}" fill="${color}" ${extra}>${escapeXml(value)}</text>`
}

const COLORS = {
  ink: '#14213d', muted: '#4c5872', change: '#1a44c2', first: '#ffd043', firstBorder: '#a97800', call: '#1a44c2', import: '#9aa6c0', former: '#6b7280',
  zones: ['#cfdcfd', '#e1e9fe', '#f0f4ff'], frame: '#b9c6e6',
}

function svgNode(node) {
  const x = node.x - node.width / 2
  const y = node.y - node.height / 2
  const box = (fill, stroke, extra = '') => `<rect x="${x}" y="${y}" width="${node.width}" height="${node.height}" rx="9" fill="${fill}" stroke="${stroke}" stroke-width="1.5" ${extra}/>`
  if (node.kind === 'change') {
    return box(COLORS.change, COLORS.change) + svgText(node.x, node.y - 17, node.label, 12, '#fff', CENTERED)
      + svgText(node.x, node.y + 3, shortName(node.name, nameLength(node)), 13, '#fff', `${CENTERED} ${MONO}`)
      + svgText(node.x, node.y + 21, shortName(node.detail, 40), 11, '#fff', CENTERED)
  }
  if (node.kind === 'more') return box('#fff', COLORS.import) + svgText(node.x, node.y + 4, node.name, 12, COLORS.ink, CENTERED)

  const isTest = node.kind === 'test'
  const first = isTest && node.rank === 1
  const start = x + (isTest ? 34 : 12)
  const target = node.kind === 'target'
  const plain = node.kind === 'code' && !node.changed
  const strong = node.changed || (isTest && node.connection !== 'import')
  const frame = first ? box(COLORS.first, COLORS.firstBorder) : target ? box(COLORS.change, COLORS.change) : plain ? box('#f7f9ff', '#b9c6e6') : box('#fff', strong ? COLORS.call : COLORS.import)
  const rank = isTest ? `<circle cx="${x + 18}" cy="${y + 18}" r="10" fill="${first ? COLORS.ink : '#e3e8f3'}"/>${svgText(x + 18, y + 22, node.rank, 11, first ? '#fff' : COLORS.ink, `${CENTERED} font-weight="600"`)}` : ''
  if (node.lines) {
    const top = y + node.height / 2 + (node.lines.length > 1 ? -4 : 5)
    return frame + rank.replaceAll(`cy="${y + 18}"`, `cy="${node.y}"`).replaceAll(`y="${y + 22}"`, `y="${node.y + 4}"`)
      + node.lines.map((line, index) => svgText(start, top + index * 17, line, 13, COLORS.ink, MONO)).join('')
  }
  const detail = node.route || node.detail
  return frame + rank + svgText(start, detail ? y + 21 : node.y + 4, shortName(node.name, nameLength(node)), node.name.length > 20 ? 11 : 13, target ? '#fff' : COLORS.ink, MONO)
    + svgText(start, y + 38, shortName(detail || '', nameLength(node) + 4), 11, target ? '#fff' : first ? COLORS.ink : COLORS.muted)
}

function svgZone(zone) {
  const fill = zone.file ? '#fff' : COLORS.zones[zone.tone]
  return zone.shape === 'ellipse'
    ? `<ellipse cx="0" cy="0" rx="${zone.rx}" ry="${zone.ry}" fill="${fill}"/>`
    : `<rect x="${zone.left}" y="${zone.top}" width="${zone.right - zone.left}" height="${zone.bottom - zone.top}" rx="${zone.file ? 10 : 16}" fill="${fill}"${zone.file ? ` stroke="${COLORS.frame}"` : ''}/>`
}

/** The three corners of the arrowhead where a line reaches its box. */
export function arrowPoints(edge) {
  const [x, y] = edge.route.at(-1)
  return `${x - 9},${y - 5} ${x},${y} ${x - 9},${y + 5}`
}

function svgArrow(edge, color) {
  return `<polygon points="${arrowPoints(edge)}" fill="${color}"/>`
}

function svgEdge(scene, edge, nodes) {
  const color = edge.former ? COLORS.former : edge.kind === 'call' ? COLORS.call : COLORS.import
  const dash = edge.former ? 'stroke-dasharray="2 3"' : edge.kind === 'import' ? 'stroke-dasharray="6 5"' : ''
  return `<path d="${edgePath(scene, nodes.get(edge.from), nodes.get(edge.to), edge.route)}" fill="none" stroke="${color}" stroke-width="${edge.kind === 'call' ? 2.5 : 1.5}" ${dash}/>${scene.arrows && edge.route ? svgArrow(edge, color) : ''}`
}

/** The whole scene as a standalone image, whatever part of it is on screen. */
export function sceneToSvg(scene, title) {
  const box = drawnBounds(scene)
  const left = box.left - 24
  const top = box.top - 56
  const width = box.right + 24 - left
  const height = box.bottom + 44 - top
  const nodes = new Map(scene.nodes.map((node) => [node.key, node]))
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${left} ${top} ${width} ${height}" font-family="Segoe UI, Helvetica, Arial, sans-serif">`,
    `<rect x="${left}" y="${top}" width="${width}" height="${height}" fill="#fff"/>`,
    ...scene.zones.filter((zone) => zone.key === 'far').map(svgZone),
    ...(scene.ripples || []).map((ring) => `<ellipse rx="${ring.rx}" ry="${ring.ry}" fill="none" stroke="#fff" stroke-width="2"/>`),
    ...scene.zones.filter((zone) => zone.key !== 'far').map(svgZone),
    svgText(left + 24, top + 30, title, 16, COLORS.ink, 'font-weight="600"'),
    ...scene.edges.map((edge) => svgEdge(scene, edge, nodes)),
    ...scene.zones.map((zone) => (zone.file ? svgText(zone.labelX, zone.labelY + 4, shortName(zone.label, 32), 12, COLORS.muted, MONO)
      : svgText(zone.labelX, zone.labelY + 4, zone.label, 13, COLORS.ink, `${CENTERED} font-weight="600"`))),
    ...scene.nodes.map(svgNode),
    svgText(left + 24, top + height - 14, `ImpactLens. ${scene.arrows ? 'Each arrow leads to a caller. Code with no arrow to a test may still be tested.' : 'Solid: calls the change.'} Dashed: only loads the file. Read from source code, not run.`, 11, COLORS.muted),
    '</svg>',
  ].join('')
}
