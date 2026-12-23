import { symbolLabel } from './connections.js'
import { findRoutes } from './functionFacts.js'
import {
  fileName, folderName, INNER_LIMIT, OUTER_LIMIT, rankedTests, ringLayout, ringSlots, selectionLabel, shortLabel,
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
export const FAR_LABEL = 'Only load the changed file'
// The steps view uses slimmer boxes, so that a test three steps away still fits without shrinking.
const STEP = 204
const COLUMN = 264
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
function zoneAround(key, nodes, label, tone, span) {
  if (!nodes.length) return []
  const box = sceneBounds({ nodes })
  const top = (span?.top ?? box.top) - ZONE_HEAD
  const bottom = (span?.bottom ?? box.bottom) + ZONE_PAD
  const left = box.left - ZONE_PAD
  const right = box.right + ZONE_PAD
  return [{ key, shape: 'rect', left, top, right, bottom, label, tone, labelX: (left + right) / 2, labelY: top + ZONE_HEAD / 2 }]
}

/** In a labelled far zone the label already says how the test is linked, so its box shows only the name. */
function nameOnly(nodes) {
  return nodes.map((node) => (node.kind === 'test' && node.item.group === 2 && !node.former ? { ...node, lines: nameLines(node) } : node))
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

/** Every function or file between the selected change and its tests, left to right, then other code
 * that uses the change. Tests are added first, so the limit hides other code before it hides tests. */
export function stepsScene(report, selection, items, { limit = STEP_LIMIT } = {}) {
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
      key: `code:${source}:${id}`, kind: 'code', ...CODE, width: STEP, symbol: id, source, title: id, name: `${name.split('.').at(-1)}()`,
      detail: owner ? `${owner} in ${fileName(file)}` : fileName(file),
      route: route && `${route.method} ${route.path}${otherRoutes.length ? ` +${otherRoutes.length}` : ''}`,
      changed: report.changed_symbols.some((symbol) => symbol.id === id && (symbol.change_type === 'deleted') === (source === 'base')),
    }
  }
  function fileNode(source, path) {
    return { key: `file:${source}:${path}`, kind: 'code', ...CODE, width: STEP, symbol: path, source, title: path, name: fileName(path), detail: folderName(path) }
  }

  function add(chain, kind, source, former) {
    const fresh = chain.filter((node) => !nodes.has(node.key))
    if (nodes.size + fresh.length > limit) {
      fresh.forEach((node) => skipped.add(node.key))
      return
    }
    let from = 'change'
    for (const [index, node] of chain.entries()) {
      if (!nodes.has(node.key)) nodes.set(node.key, node)
      const key = `${from}>${node.key}`
      // A file box only contains its changed functions, so the first line there is not a call.
      const callee = index ? chain[index - 1].symbol : isFile ? null : selection.id
      if (kind !== 'self' && node.key !== from && !edges.has(key)) {
        edges.set(key, { key, from, to: node.key, kind, former, source, caller: node.symbol, callee })
      }
      from = node.key
    }
  }

  for (const item of items) {
    if (item.connection === 'self') { add([testNode(item, 0, 0, STEP)], 'self'); continue }
    const isCall = item.connection === 'call'
    const link = isCall ? item.call : item.imported
    const between = link.chain.slice(isCall && isFile ? 0 : 1, -1)
    const steps = between.map((id) => (isCall ? codeNode(link.source, id) : fileNode(link.source, id)))
    add([...steps, { ...testNode(item, 0, 0, STEP), symbol: link.chain.at(-1) }], item.connection, link.source, item.former)
  }
  for (const path of report.evidence_paths || []) {
    const starts = isFile ? path.symbols[0].startsWith(`${selection.path}::`)
      : path.symbols[0] === selection.id && path.source === selection.source
    if (!starts) continue
    const tests = (path.source === 'base' ? report.historical_impact : report)?.related_tests || []
    const symbols = path.symbols.filter((id) => !id.endsWith(' (cycle)')).slice(isFile ? 0 : 1)
    const end = symbols.findIndex((id) => tests.includes(id))
    const chain = (end === -1 ? symbols : symbols.slice(0, end + 1)).map((id) => {
      const item = tests.includes(id) && itemFor.get(symbolLabel(id).file)
      return item ? { ...testNode(item, 0, 0, STEP), symbol: id } : codeNode(path.source, id)
    })
    add(chain, 'call', path.source, path.source === 'base')
  }
  const placed = columns(nodes, edges)
  return { shape: 'flow', grows: true, zones: stepZones(placed), nodes: nameOnly(placed), edges: trunks(placed, [...edges.values()]), hidden: skipped.size }
}

/** Lines from one box to the next column share one vertical trunk, so they do not fan out side by side.
 * Each box, and each kind of link, gets its own trunk in the space between two columns. */
function trunks(nodes, edges) {
  const at = new Map(nodes.map((node) => [node.key, node]))
  const gaps = new Map()
  const name = (edge) => `${edge.from} ${edge.kind}`
  const forward = (edge) => at.get(edge.to).x > at.get(edge.from).x
  for (const edge of edges.filter(forward)) {
    const { x } = at.get(edge.from)
    if (!gaps.has(x)) gaps.set(x, new Set())
    if (at.get(edge.to).y !== at.get(edge.from).y) gaps.get(x).add(name(edge))
  }
  return edges.map((edge) => {
    const { x } = at.get(edge.from)
    const names = [...(gaps.get(x) || [])]
    if (!forward(edge) || !names.includes(name(edge))) return edge
    const space = Math.min(9, (COLUMN - STEP - 24) / names.length)
    return { ...edge, trunk: x + COLUMN / 2 + (names.indexOf(name(edge)) - (names.length - 1) / 2) * space }
  })
}

/** One lane for each step away from the change, paler as the distance grows. */
function stepZones(nodes) {
  const span = sceneBounds({ nodes })
  const steps = [...new Set(nodes.map((node) => node.x / COLUMN))].filter((step) => step > 0).sort((left, right) => left - right)
  return steps.flatMap((step) => zoneAround(`step:${step}`, nodes.filter((node) => node.x === step * COLUMN),
    `${step} ${step === 1 ? 'step' : 'steps'} away`, Math.min(step - 1, 2), span))
}

/** Opens the function that a link in the report points to, with the box that stands for it. */
export function focusedStart(report, selection, items, identifier) {
  const path = symbolLabel(identifier).file
  const scene = stepsScene(report, selection, items)
  const find = ({ nodes }) => nodes.find((node) => node.kind === 'code' && node.symbol === identifier)
    || nodes.find((node) => node.kind === 'test' && node.title === path)
  const limit = identifier === selection.id || find(scene) ? STEP_LIMIT : Infinity
  const node = identifier === selection.id ? null : find(limit === STEP_LIMIT ? scene : stepsScene(report, selection, items, { limit }))
  return { limit, cardKey: node?.key || null, testPath: node?.kind === 'test' ? path : null }
}

/** One column for each step away from the change, read from the top: the route to the first test in a
 * straight line, then calls, then imports. Inside each group, a box sits near the boxes that lead to it. */
function columns(nodes, edges) {
  const next = new Map()
  const before = new Map()
  for (const edge of edges.values()) {
    if (!next.has(edge.from)) next.set(edge.from, [])
    if (!before.has(edge.to)) before.set(edge.to, [])
    next.get(edge.from).push(edge.to)
    before.get(edge.to).push(edge.from)
  }
  const depth = new Map([['change', 0]])
  const queue = ['change']
  for (const key of queue) {
    for (const to of next.get(key) || []) {
      if (!depth.has(to)) { depth.set(to, depth.get(key) + 1); queue.push(to) }
    }
  }
  const route = new Set()
  let step = [...nodes.values()].find((node) => node.rank === 1)?.key
  while (step && !route.has(step)) {
    route.add(step)
    const near = depth.get(step) - 1
    step = (before.get(step) || []).find((key) => depth.get(key) === near)
  }
  const called = new Set([...edges.values()].filter((edge) => edge.kind === 'call').map((edge) => edge.to))
  const tier = ({ key }) => (route.has(key) ? 0 : called.has(key) ? 1 : 2)
  const layers = []
  for (const node of nodes.values()) {
    const column = depth.get(node.key) ?? 1
    layers[column] ||= []
    layers[column].push(node)
  }
  const y = new Map()
  const positioned = []
  for (const [column, layer] of layers.entries()) {
    const pull = (node) => {
      const from = (before.get(node.key) || []).filter((key) => depth.get(key) < column)
      return from.length ? from.reduce((sum, key) => sum + y.get(key), 0) / from.length : Number.MAX_VALUE
    }
    const ordered = layer.map((node, index) => ({ node, index, pull: pull(node) }))
      .sort((left, right) => tier(left.node) - tier(right.node) || left.pull - right.pull || left.index - right.index)
    for (const [index, { node }] of ordered.entries()) {
      y.set(node.key, index * (TEST.height + GAP))
      positioned.push({ ...node, x: column * COLUMN, y: y.get(node.key) })
    }
  }
  return positioned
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

/** The boxes together with the zones that must stay visible around them. */
function drawnBounds(scene) {
  const box = sceneBounds(scene)
  const lanes = (scene.zones || []).filter((zone) => zone.shape === 'rect')
  return {
    left: Math.min(box.left, ...lanes.map((zone) => zone.left)), right: Math.max(box.right, ...lanes.map((zone) => zone.right)),
    top: Math.min(box.top, ...lanes.map((zone) => zone.top)), bottom: Math.max(box.bottom, ...lanes.map((zone) => zone.bottom)),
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
  // A tall steps view opens at a readable size from the top, and the rest is below.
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

function trunkPath(from, to, x) {
  const start = `M ${from.x + from.width / 2} ${from.y}`
  const end = to.x - to.width / 2
  if (from.y === to.y) return `${start} L ${end} ${to.y}`
  const turn = Math.sign(to.y - from.y) * CORNER
  return `${start} L ${x - CORNER} ${from.y} Q ${x} ${from.y}, ${x} ${from.y + turn} L ${x} ${to.y - turn} Q ${x} ${to.y}, ${x + CORNER} ${to.y} L ${end} ${to.y}`
}

export function edgePath(scene, from, to, trunk) {
  if (trunk !== undefined) return trunkPath(from, to, trunk)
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
  zones: ['#cfdcfd', '#e1e9fe', '#f0f4ff'],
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
  return frame + rank + svgText(start, y + 21, shortName(node.name, nameLength(node)), node.name.length > 20 ? 11 : 13, target ? '#fff' : COLORS.ink, MONO)
    + svgText(start, y + 38, shortName(node.route || node.detail || '', nameLength(node) + 4), 11, target ? '#fff' : first ? COLORS.ink : COLORS.muted)
}

function svgZone(zone) {
  const fill = COLORS.zones[zone.tone]
  return zone.shape === 'ellipse'
    ? `<ellipse cx="0" cy="0" rx="${zone.rx}" ry="${zone.ry}" fill="${fill}"/>`
    : `<rect x="${zone.left}" y="${zone.top}" width="${zone.right - zone.left}" height="${zone.bottom - zone.top}" rx="16" fill="${fill}"/>`
}

function svgEdge(scene, edge, nodes) {
  const color = edge.former ? COLORS.former : edge.kind === 'call' ? COLORS.call : COLORS.import
  const dash = edge.former ? 'stroke-dasharray="2 3"' : edge.kind === 'import' ? 'stroke-dasharray="6 5"' : ''
  return `<path d="${edgePath(scene, nodes.get(edge.from), nodes.get(edge.to), edge.trunk)}" fill="none" stroke="${color}" stroke-width="${edge.kind === 'call' ? 2.5 : 1.5}" ${dash}/>`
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
    ...scene.zones.map((zone) => svgText(zone.labelX, zone.labelY + 4, zone.label, 13, COLORS.ink, `${CENTERED} font-weight="600"`)),
    ...scene.nodes.map(svgNode),
    svgText(left + 24, top + height - 14, 'ImpactLens. Solid: calls the change. Dashed: only loads the file. Read from source code, not run.', 11, COLORS.muted),
    '</svg>',
  ].join('')
}
