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
const COLUMN = 330
const MIN_ZOOM = 0.2
const MAX_ZOOM = 3
const CHANGE_NAMES = { added: 'Added', deleted: 'Deleted', renamed: 'Moved' }
export const STEP_LIMIT = 40
export const OVERVIEW_LIMIT = 24

function changeNode(selection) {
  const isFile = selection.kind === 'file'
  return {
    key: 'change', kind: 'change', x: 0, y: 0, ...CHANGE,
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
  if (layout.innerHidden) nodes.push({ key: 'more:inner', kind: 'more', x: 0, y: 166, ...MORE, name: `+${layout.innerHidden} more edited or calling it` })
  if (layout.outerHidden) nodes.push({ key: 'more:outer', kind: 'more', x: 0, y: 212, ...MORE, name: `+${layout.outerHidden} more that only load it` })
  return {
    shape: rings ? 'radial' : 'flow', nodes, rings: rings ? [{ rx: 300, ry: 140 }, { rx: 430, ry: 240, dashed: true }] : [], hidden: layout.innerHidden + layout.outerHidden,
    edges: tests.filter((node) => node.connection !== 'self').map((node) => ({
      key: `change>${node.key}`, from: 'change', to: node.key, kind: node.connection, former: node.item.former })),
  }
}

/** Every function or file between the selected change and its tests, left to right, then other code
 * that uses the change. Tests are added first, so the limit hides other code before it hides tests. */
export function stepsScene(report, selection, items, { limit = STEP_LIMIT } = {}) {
  const nodes = new Map([['change', changeNode(selection)]])
  const edges = new Map()
  const skipped = new Set()
  const itemFor = new Map(items.map((item) => [item.path, item]))
  const isFile = selection.kind === 'file'

  function codeNode(source, id) {
    const [route, ...otherRoutes] = findRoutes(report, source, id)
    const { file, name } = symbolLabel(id)
    return {
      key: `code:${source}:${id}`, kind: 'code', ...CODE, symbol: id, source, title: id, name: `${name}()`, detail: fileName(file),
      route: route && `${route.method} ${route.path}${otherRoutes.length ? ` +${otherRoutes.length}` : ''}`,
      changed: report.changed_symbols.some((symbol) => symbol.id === id && (symbol.change_type === 'deleted') === (source === 'base')),
    }
  }
  function fileNode(source, path) {
    return { key: `file:${source}:${path}`, kind: 'code', ...CODE, symbol: path, source, title: path, name: fileName(path), detail: folderName(path) }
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
    if (item.connection === 'self') { add([testNode(item, 0, 0, WIDE)], 'self'); continue }
    const isCall = item.connection === 'call'
    const link = isCall ? item.call : item.imported
    const between = link.chain.slice(isCall && isFile ? 0 : 1, -1)
    const steps = between.map((id) => (isCall ? codeNode(link.source, id) : fileNode(link.source, id)))
    add([...steps, { ...testNode(item, 0, 0, WIDE), symbol: link.chain.at(-1) }], item.connection, link.source, item.former)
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
      return item ? { ...testNode(item, 0, 0, WIDE), symbol: id } : codeNode(path.source, id)
    })
    add(chain, 'call', path.source, path.source === 'base')
  }
  return { shape: 'flow', rings: [], nodes: columns(nodes, edges), edges: [...edges.values()], hidden: skipped.size }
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

/** One column for each step away from the change; a box sits near the boxes that lead to it. */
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
      .sort((left, right) => left.pull - right.pull || left.index - right.index)
    for (const [index, { node }] of ordered.entries()) {
      y.set(node.key, (index - (ordered.length - 1) / 2) * (TEST.height + GAP))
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
  const shown = new Set(nodes.map((node) => node.key))
  const hidden = [files, strong, weak].reduce((sum, list) => sum + Math.max(0, list.length - limit), 0)
  if (hidden) {
    const bottom = Math.max(...nodes.map((node) => node.y))
    nodes.push({ key: 'more:all', kind: 'more', x: 0, y: bottom + 70, ...MORE, name: `+${hidden} more files` })
  }
  const edges = files.flatMap((target) => links.get(target.key).map((item) => ({
    key: `${target.key}>test:${item.path}`, from: target.key, to: `test:${item.path}`, kind: item.connection, former: item.former,
  }))).filter((edge) => shown.has(edge.from) && shown.has(edge.to))
  return { shape: 'flow', rings: [], nodes, edges, hidden }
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

/** Shows the whole map. With `smallest`, a very large map starts at that readable size instead. */
export function fitView(scene, width, height, smallest = MIN_ZOOM) {
  const box = sceneBounds(scene)
  const wide = box.right - box.left + 32
  const tall = box.bottom - box.top + 24
  const k = Math.max(smallest, Math.min(1, width / wide, height / tall))
  const startsLeft = wide * k > width + 1 && scene.nodes.some((node) => node.key === 'change') && scene.shape === 'flow'
  const middle = tall * k > height + 1 ? 0 : (box.top + box.bottom) / 2
  return {
    x: startsLeft ? 16 - box.left * k : width / 2 - ((box.left + box.right) / 2) * k,
    y: height / 2 - middle * k,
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

export function edgePath(scene, from, to) {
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

/** How many characters of the small label font fit in a box. */
export function nameLength(node) {
  return Math.floor((node.width - (node.kind === 'test' ? 42 : 24)) / 6.1)
}

const XML = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const escapeXml = (text) => String(text).replace(/[&<>"']/g, (character) => XML[character])
const MONO = 'font-family="Consolas, Menlo, monospace" font-weight="600"'
const CENTERED = 'text-anchor="middle"'

function svgText(x, y, value, size, color, extra = '') {
  return `<text x="${x}" y="${y}" font-size="${size}" fill="${color}" ${extra}>${escapeXml(value)}</text>`
}

function svgNode(node) {
  const x = node.x - node.width / 2
  const y = node.y - node.height / 2
  const box = (fill, stroke, extra = '') => `<rect x="${x}" y="${y}" width="${node.width}" height="${node.height}" rx="6" fill="${fill}" stroke="${stroke}" stroke-width="1.5" ${extra}/>`
  if (node.kind === 'change') {
    return box('#242424', '#242424') + svgText(node.x, node.y - 17, node.label, 12, '#ddd', CENTERED)
      + svgText(node.x, node.y + 3, shortName(node.name, 30), 13, '#fff', `${CENTERED} ${MONO}`)
      + svgText(node.x, node.y + 21, shortName(node.detail, 40), 11, '#ddd', CENTERED)
  }
  if (node.kind === 'more') return box('#fff', '#8a8a8a') + svgText(node.x, node.y + 4, node.name, 12, '#444', CENTERED)

  const isTest = node.kind === 'test'
  const start = x + (isTest ? 30 : 12)
  let frame = box('#fff', isTest ? '#1d7a5f' : '#aaa')
  if (node.edited) frame = box('#fffaf0', '#b26a00')
  else if (node.kind === 'target' || node.changed) frame = box('#f2f2f2', '#242424')
  else if (isTest && node.connection === 'import') frame = box('#fff', '#8a8a8a', 'stroke-dasharray="4 3"')
  const first = node.rank === 1
  const rank = isTest ? `<circle cx="${x + 15}" cy="${y + 16}" r="9" fill="${first ? '#242424' : '#e6e6e6'}"/>${svgText(x + 15, y + 20, node.rank, 11, first ? '#fff' : '#242424', CENTERED)}` : ''
  return frame + rank + svgText(start, y + 21, shortName(node.name, nameLength(node)), node.name.length > 20 ? 11 : 13, '#242424', MONO)
    + svgText(start, y + 38, shortName(node.route || node.detail || '', nameLength(node) + 4), 11, '#555')
}

function svgEdge(scene, edge, nodes) {
  const color = edge.former ? '#7b8a84' : edge.kind === 'call' ? '#1d7a5f' : '#9a9a9a'
  const dash = edge.former ? 'stroke-dasharray="2 3"' : edge.kind === 'import' ? 'stroke-dasharray="6 5"' : ''
  return `<path d="${edgePath(scene, nodes.get(edge.from), nodes.get(edge.to))}" fill="none" stroke="${color}" stroke-width="${edge.kind === 'call' ? 2 : 1.5}" ${dash}/>`
}

/** The whole scene as a standalone image, whatever part of it is on screen. */
export function sceneToSvg(scene, title) {
  const box = sceneBounds(scene)
  const left = Math.min(box.left, ...scene.rings.map((ring) => -ring.rx)) - 24
  const top = Math.min(box.top, ...scene.rings.map((ring) => -ring.ry)) - 56
  const width = Math.max(box.right, ...scene.rings.map((ring) => ring.rx)) + 24 - left
  const height = Math.max(box.bottom, ...scene.rings.map((ring) => ring.ry)) + 44 - top
  const nodes = new Map(scene.nodes.map((node) => [node.key, node]))
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${left} ${top} ${width} ${height}" font-family="Segoe UI, Helvetica, Arial, sans-serif">`,
    `<rect x="${left}" y="${top}" width="${width}" height="${height}" fill="#fff"/>`,
    svgText(left + 24, top + 30, title, 16, '#242424', 'font-weight="600"'),
    ...scene.rings.map((ring) => `<ellipse cx="0" cy="0" rx="${ring.rx}" ry="${ring.ry}" fill="none" stroke="#d6d6d6" ${ring.dashed ? 'stroke-dasharray="5 5"' : ''}/>`),
    ...scene.edges.map((edge) => svgEdge(scene, edge, nodes)),
    ...scene.nodes.map(svgNode),
    svgText(left + 24, top + height - 14, 'ImpactLens. Solid: calls the change. Dashed: only loads the file. Read from source code, not run.', 11, '#606060'),
    '</svg>',
  ].join('')
}
