import { symbolLabel } from './connections.js'

export const INNER_LIMIT = 6
export const OUTER_LIMIT = 8
/** Selects everything the comparison changed instead of one file or function. */
export const WHOLE_CHANGE = { key: 'all', kind: 'all' }

function isTestPath(path) {
  const parts = path.split('/')
  const file = parts.at(-1)
  return parts.includes('tests') || parts.includes('test') || file.startsWith('test_') || file.endsWith('_test.py') || file === 'conftest.py'
}

export function fileName(path) {
  return path.split('/').at(-1)
}

export function folderName(path) {
  const parts = path.split('/')
  return parts.length > 1 ? parts.slice(0, -1).join('/') : ''
}

/** The size of a change in a few characters, or a note that the code itself is the same. */
export function changeSize(diff) {
  if (!diff) return ''
  if (!diff.lines.length) return 'code unchanged'
  return [diff.added && `+${diff.added}`, diff.removed && `-${diff.removed}`].filter(Boolean).join(' ')
}

export function changeTargets(report) {
  const files = new Map()
  function file(path) {
    if (!files.has(path)) {
      files.set(path, { key: `file:${path}`, kind: 'file', path, name: fileName(path), isTest: isTestPath(path), functions: [] })
    }
    return files.get(path)
  }
  for (const path of report.changed_python_files || []) file(path)
  for (const symbol of report.changed_symbols) {
    const source = symbol.change_type === 'deleted' ? 'base' : 'target'
    file(symbol.path).functions.push({
      key: `function:${source}:${symbol.id}`, kind: 'function', id: symbol.id, path: symbol.path, source,
      name: symbolLabel(symbol.id).name, changeType: symbol.change_type || 'changed', isTest: isTestPath(symbol.path),
      size: changeSize(symbol.diff),
    })
  }
  return [...files.values()]
}

function linksFor(selection, suggestion) {
  if (selection.kind === 'all') return suggestion.links || []
  return (suggestion.links || []).filter((link) => {
    if (link.kind === 'edited') return link.changed === selection.path
    if (link.kind === 'import') return link.changed === selection.path
    return selection.kind === 'function'
      ? link.changed === selection.id && link.source === selection.source
      : link.changed.startsWith(`${selection.path}::`)
  })
}

/** The nearest current link, or the nearest former one when no current link exists. */
function best(links) {
  const current = links.filter((link) => link.source !== 'base')
  return (current.length ? current : links)
    .reduce((found, link) => (!found || link.distance < found.distance ? link : found), null)
}

/** Test files connected to the selected change, ranked like milestone 2: edited test files, then
 * traced calls (fewest steps first), then import-only files (fewest imports first). Inside each group,
 * a traced call comes before an import-only connection. Ties keep the whole pull request's order. */
export function rankedTests(report, selection) {
  const items = []
  for (const [index, suggestion] of (report.test_suggestions || []).entries()) {
    const links = linksFor(selection, suggestion)
    if (!links.length) continue
    const call = best(links.filter((link) => link.kind === 'call'))
    const imported = best(links.filter((link) => link.kind === 'import'))
    const edited = suggestion.reason === 'edited'
    const connection = call ? 'call' : imported ? 'import' : 'self'
    items.push({
      path: suggestion.path, globalRank: index + 1, edited, connection, call, imported,
      former: (connection === 'call' && call.source === 'base') || (connection === 'import' && imported.source === 'base'),
      distance: connection === 'call' ? call.distance : connection === 'import' ? imported.distance : 0,
      group: edited ? 0 : connection === 'call' ? 1 : 2,
    })
  }
  if (selection.kind === 'all') return items.map((item, index) => ({ ...item, rank: index + 1 }))
  const order = { self: 0, call: 1, import: 2 }
  items.sort((left, right) => left.group - right.group || order[left.connection] - order[right.connection]
    || left.distance - right.distance || left.globalRank - right.globalRank)
  return items.map((item, index) => ({ ...item, rank: index + 1 }))
}

function compareScores(left, right) {
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index]
  }
  return 0
}

/** Start with the non-test change that reaches the most edited or traced test files, then the most
 * test files overall, then the best-ranked top test file. A single function wins a tie with its file.
 * (The whole pull request's #1 is not used alone: edited test files tie and are ordered by path.) */
export function defaultSelection(report, targets = changeTargets(report)) {
  let chosen = null
  let chosenScore = null
  for (const candidate of targets.flatMap((target) => [...target.functions, target])) {
    const ranked = rankedTests(report, candidate)
    const top = ranked[0]
    const score = [candidate.isTest ? 1 : 0, -ranked.filter((item) => item.group < 2).length, -ranked.length,
      top ? top.globalRank : Infinity, top?.connection === 'call' ? 0 : 1, candidate.kind === 'file' ? 1 : 0]
    if (!chosenScore || compareScores(score, chosenScore) < 0) {
      chosen = candidate
      chosenScore = score
    }
  }
  return chosen
}

export function ringLayout(items, { innerLimit = INNER_LIMIT, outerLimit = OUTER_LIMIT } = {}) {
  const inner = items.filter((item) => item.group < 2)
  const outer = items.filter((item) => item.group === 2)
  return {
    inner: inner.slice(0, innerLimit), innerHidden: Math.max(0, inner.length - innerLimit),
    outer: outer.slice(0, outerLimit), outerHidden: Math.max(0, outer.length - outerLimit),
  }
}

const OUTER_SLOTS = [[-265, -215], [265, -215], [-385, -160], [385, -160], [-385, 160], [385, 160], [-265, 215], [265, 215]]
const INNER_SLOTS = [
  [],
  [[0, -112]],
  [[-285, 0], [285, 0]],
  [[0, -112], [-285, 0], [285, 0]],
  [[-262, -38], [262, -38], [-262, 38], [262, 38]],
  [[0, -112], [-262, -38], [262, -38], [-262, 38], [262, 38]],
  [[0, -112], [-262, -38], [262, -38], [-262, 38], [262, 38], [0, 112]],
]
const BALANCED_OUTER_SLOTS = [
  [],
  [[0, 215]],
  [[-265, -215], [265, -215]],
  [[-265, -215], [265, -215], [0, 215]],
  [[-265, -215], [265, -215], [-265, 215], [265, 215]],
  [[-265, -215], [265, -215], [-385, 160], [385, 160], [0, 215]],
  [[-265, -215], [265, -215], [-385, 160], [385, 160], [-150, 215], [150, 215]],
  [[-265, -215], [265, -215], [-385, -160], [385, -160], [-385, 160], [385, 160], [0, 215]],
  OUTER_SLOTS,
]

/** Box centers relative to the changed code, spread evenly for the number of files on each ring.
 * A full inner ring uses the bottom of the map, so the outer ring then keeps clear of it. */
export function ringSlots(inner, outer) {
  return { inner: INNER_SLOTS[inner], outer: inner === INNER_LIMIT ? OUTER_SLOTS.slice(0, outer) : BALANCED_OUTER_SLOTS[outer] }
}

/** A few words for the map and list, where the line style already says call or import. */
export function shortLabel(item) {
  if (item.connection === 'self') return 'Contains the change'
  const kind = item.connection === 'call' ? 'call' : 'import'
  const text = item.former ? `Former ${kind}`
    : item.distance === 1 ? `Direct ${kind}`
      : kind === 'call' ? `${item.distance} call steps` : `${item.distance} imports away`
  return item.edited ? `Edited · ${text.toLowerCase()}` : text
}

export function connectionLabel(item) {
  if (item.connection === 'call') {
    const steps = item.distance === 1 ? '1 call step' : `${item.distance} call steps`
    return item.former ? `Former call · ${steps}` : `Traced call · ${steps}`
  }
  if (item.connection === 'import') {
    const imports = item.distance === 1 ? '1 import' : `${item.distance} imports`
    return item.former ? `Former import · ${imports}` : `Imports only · ${imports}`
  }
  return 'Edited · contains the change'
}

export function selectionLabel(selection) {
  if (selection.kind === 'all') return selection.label || 'the whole change'
  return selection.kind === 'file' ? selection.path : `${selection.name}()`
}

/** Why the first test file ranks first, in one or two sentences. When it has no traced call, also
 * the nearest test file that does, so a weaker connection never looks like the strongest one. */
export function runFirstReason(items, selection, changeName) {
  const [first] = items
  if (!first) return null
  if (first.connection === 'self') return { text: `This ${changeName} changes this test file.`, closestCall: null }

  const code = selection.kind === 'all' ? 'the changed code' : selection.kind === 'file' ? `code in ${fileName(selection.path)}` : selectionLabel(selection)
  const steps = first.distance === 1 ? '1 call step' : `${first.distance} call steps`
  const indirectly = first.distance > 1 ? ' through other files' : ''
  let text
  if (first.connection === 'call') {
    text = first.former
      ? `Before this ${changeName}, it reached ${symbolLabel(first.call.changed).name}(), which is now deleted, in ${steps}.`
      : `It reaches ${code} in ${steps}.`
  } else {
    text = first.former
      ? `Before this ${changeName}, it imported a file that is now deleted or moved${indirectly}.`
      : `No call to ${code} was found; it only imports ${selection.kind === 'all' ? 'a' : 'the'} changed file${indirectly}.`
  }
  const closest = first.connection === 'import' && items.find((item) => item.connection === 'call' && !item.former)
  return {
    text: first.edited ? `Edited in this ${changeName}. ${text}` : text,
    closestCall: closest ? { path: closest.path, rank: closest.rank, distance: closest.distance } : null,
  }
}
