const COLORS = ['#0a6fd6', '#f5ae00', '#0a9a5c', '#e3192f', '#8b45d6', '#00a3ad', '#e84a9a']
const TRUNK = '#15171c'
const MOST_ENDINGS = 8
const SMALL_BELOW = 700
const NAME_WIDTH = 150
const HALF_LINE = 7
const LEAST_COLUMN = 90

const childrenOf = (stops, id) => stops.filter((stop) => stop.from === id)

/** The stops from the change to one stop, in order. */
export function routeTo(stops, id) {
  const route = []
  for (let stop = stops.find((item) => item.id === id); stop; stop = stops.find((item) => item.id === stop.from)) route.unshift(stop)
  return route
}

/** A stop, everything before it, and everything after it. */
export function lineThrough(stops, id) {
  const ids = new Set(routeTo(stops, id).map((stop) => stop.id))
  const waiting = [id]
  while (waiting.length) childrenOf(stops, waiting.pop()).forEach((stop) => { ids.add(stop.id); waiting.push(stop.id) })
  return ids
}

/** Put endings that share a stop into one "more things" ending until the map is easy to take in. */
export function foldEndings(stops, most = MOST_ENDINGS) {
  let shown = stops
  while (shown.filter((stop) => stop.end).length > most) {
    const groups = Map.groupBy(shown.filter((stop) => stop.end && !stop.more), (stop) => stop.from)
    const [from, group] = [...groups].sort((a, b) => b[1].length - a[1].length)[0] || []
    if (!group || group.length < 3) break
    const more = group.slice(1)
    shown = [...shown.filter((stop) => !more.includes(stop)),
      { id: `more-${from}`, from, name: `${more.length} more things`, say: 'These use it too.', changed: false, end: true, icon: 'more', more }]
  }
  return shown
}

/** Put a plain run of steps into one "more steps" stop until no line is longer than the map has room for. */
export function foldSteps(stops, most) {
  let shown = stops
  for (;;) {
    const line = shown.map((stop) => routeTo(shown, stop.id)).reduce((a, b) => (b.length > a.length ? b : a), [])
    if (line.length <= most) return shown
    const plain = (stop) => !stop.end && !stop.changed && childrenOf(shown, stop.id).length === 1
    const runs = line.map((_, index) => {
      const rest = line.slice(index)
      const stopsAt = rest.findIndex((stop) => !plain(stop))
      return stopsAt < 0 ? rest : rest.slice(0, stopsAt)
    })
    const run = runs.reduce((a, b) => (b.length > a.length ? b : a)).slice(0, line.length - most + 1)
    if (run.length < 2) return shown
    const steps = run.flatMap((stop) => stop.steps || [stop])
    const folded = { ...run[0], name: `${steps.length} more steps`, say: '', steps }
    shown = shown.filter((stop) => !run.includes(stop) || stop === run[0])
      .map((stop) => (stop === run[0] ? folded : stop.from === run.at(-1).id ? { ...stop, from: folded.id } : stop))
  }
}

/** Every step from the change to one stop, including the ones folded together. */
export const everyStep = (stops, id) => routeTo(stops, id).flatMap((stop) => (
  stop.steps ? stop.steps.map((step) => ({ ...step, color: stop.color })) : [stop]))

/** A single changed function is the big circle itself, so it is not drawn a second time. */
function takeHub(subway) {
  const roots = childrenOf(subway.stops, null)
  if (subway.parts.length !== 1 || roots.length !== 1 || roots[0].end) return { hub: null, stops: subway.stops }
  const hub = roots[0]
  return { hub, stops: subway.stops.filter((stop) => stop !== hub).map((stop) => (stop.from === hub.id ? { ...stop, from: null } : stop)) }
}

function curve(points, radius) {
  const [[x1, y1], bend, [x2, y2]] = points
  const height = Math.abs(y2 - y1)
  if (height < 1) return `M${x1} ${y1}H${x2}`
  const way = Math.sign(y2 - y1)
  const round = Math.min(radius, height / 2)
  return `M${x1} ${y1}H${bend - round}Q${bend} ${y1} ${bend} ${y1 + way * round}V${y2 - way * round}Q${bend} ${y2} ${bend + round} ${y2}H${x2}`
}

/** About how far below its stop a name ends, when each row holds the words that fit. */
function nameDepth(name, width) {
  const letters = (width - 8) / 8
  let [rows, used] = [1, 0]
  for (const word of name.split(' ')) {
    if (used && used + 1 + word.length > letters) { rows += 1; used = 0 }
    used += (used ? 1 : 0) + word.length
  }
  return 26 + rows * 19.2
}

/** Places and lines for a subway map, as plain numbers. A narrow map shows only the endings. */
export function subwayScene(subway, width) {
  // Saved maps leave out empty fields, so a first stop may have no "from" at all.
  const { hub, stops: everything } = takeHub({ ...subway, stops: subway.stops.map((stop) => ({ ...stop, from: stop.from ?? null })) })
  const complete = foldEndings(everything)
  const lines = childrenOf(complete, null).length
  // The first stop must be past the bends of the lines that leave the circle.
  const firstGap = 92 + Math.min(17, 80 / Math.max(1, lines)) * (lines - 1) + LEAST_COLUMN / 2
  const most = 1 + Math.floor((width * .74 - 110 - firstGap) / LEAST_COLUMN)
  const shorter = foldSteps(complete, most)
  const small = width < SMALL_BELOW || shorter.some((stop) => routeTo(shorter, stop.id).length > Math.max(2, most))
  const stops = small ? complete : shorter
  const roots = childrenOf(stops, null)
  const lane = new Map()
  const depth = new Map()
  const endings = []
  const walk = (stop, level, root) => {
    depth.set(stop.id, level)
    lane.set(stop.id, root)
    const next = childrenOf(stops, stop.id)
    if (!next.length) endings.push(stop.id)
    next.forEach((child) => walk(child, level + 1, root))
  }
  roots.forEach((stop, index) => walk(stop, 1, index))

  // One shared line is drawn dark up to its first split, so that each branch can have its own color.
  const colors = new Map()
  const paint = (stop, color) => { colors.set(stop.id, color); childrenOf(stops, stop.id).forEach((child) => paint(child, color)) }
  const trunk = []
  let branches = roots
  while (branches.length === 1) { trunk.push(branches[0]); branches = childrenOf(stops, branches[0].id) }
  if (!branches.length) { branches = roots; trunk.length = 0 }
  else trunk.forEach((stop) => colors.set(stop.id, TRUNK))
  branches.forEach((stop, index) => paint(stop, COLORS[index % COLORS.length]))

  const deepest = Math.max(1, ...depth.values())
  const gap = small ? 88 : endings.length > 6 ? 84 : endings.length < 4 ? 130 : 104
  const top = small ? 186 : Math.max(62, (330 - gap * (endings.length - 1)) / 2)
  const height = Math.max(small ? 0 : 330, top + gap * (endings.length - 1) + (small ? 50 : 70))
  const start = { x: small ? 52 : 110, y: small ? 56 : top + gap * (endings.length - 1) / 2 }
  const endX = width * (small ? .42 : .74)
  const firstX = start.x + Math.max((endX - start.x) / deepest * 1.12, small ? 0 : firstGap)
  const column = (endX - firstX) / Math.max(1, deepest - 1)

  const rows = new Map(endings.map((id, index) => [id, top + gap * index]))
  const row = (stop) => {
    if (!rows.has(stop.id)) {
      const next = childrenOf(stops, stop.id).map(row)
      rows.set(stop.id, (next[0] + next.at(-1)) / 2)
    }
    return rows.get(stop.id)
  }
  const columnOf = (stop) => (stop.end ? endX : deepest < 3 ? start.x + (endX - start.x) * .5 : firstX + column * (depth.get(stop.id) - 1))
  const placed = stops.map((stop) => ({ ...stop, x: columnOf(stop), y: row(stop), color: colors.get(stop.id) }))
  const byId = new Map(placed.map((stop) => [stop.id, stop]))

  const spread = Math.min(17, (small ? 56 : 80) / Math.max(1, roots.length))
  if (!small && roots.length) {
    // Move the circle a little when that lets one line leave it straight instead of with a small step.
    const steps = roots.map((stop, index) => byId.get(stop.id).y - start.y - (index - (roots.length - 1) / 2) * spread)
    const least = steps.reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a))
    if (Math.abs(least) < 40) start.y += least
  }
  const turns = []
  const turn = (points, radius) => {
    const [[, y1], x, [, y2]] = points
    if (Math.abs(y2 - y1) >= 1) turns.push({ x, top: Math.min(y1, y2), bottom: Math.max(y1, y2) })
    return curve(points, radius)
  }
  const fromStart = (stop) => {
    const index = lane.get(stop.id)
    const offset = (index - (roots.length - 1) / 2) * spread
    if (small) {
      const x = start.x - offset
      const round = Math.min(22, stop.x - x)
      return `M${x} ${start.y}V${stop.y - round}q0 ${round} ${round} ${round}H${stop.x}`
    }
    const y = start.y + offset
    const order = stop.y < y ? index : roots.length - 1 - index
    return turn([[start.x, y], start.x + 92 + order * spread, [stop.x, stop.y]], 26)
  }
  const fromStop = (stop) => {
    const before = byId.get(stop.from)
    return turn([[before.x, before.y], before.x + Math.min(column, stop.x - before.x) * .5, [stop.x, stop.y]], Math.min(24, column * .3))
  }
  const visible = small ? placed.filter((stop) => stop.end) : placed
  const tracks = visible.map((stop) => ({ id: stop.id, color: stop.color, step: stop.from === null ? 0 : stop.end ? 2 : 1,
    d: small || stop.from === null ? fromStart(stop) : fromStop(stop) }))
  // A name sits on white below its stop, so it must end before the nearest line that turns there.
  visible.filter((stop) => !stop.end).forEach((stop) => {
    const beside = turns.filter((item) => item.bottom > stop.y + 20 && item.top < stop.y + 90).map((item) => Math.abs(item.x - stop.x))
    stop.nameWidth = Math.min(NAME_WIDTH, deepest < 3 ? NAME_WIDTH : Math.floor(column) - 8, Math.floor(2 * (Math.min(...beside) - HALF_LINE - 3)))
  })
  const lowest = Math.max(height, ...visible.filter((stop) => !stop.end).map((stop) => Math.ceil(stop.y + nameDepth(stop.name, stop.nameWidth) + 12)))
  const last = !small && trunk.length ? byId.get(trunk.at(-1).id) : null
  const split = last && Math.min(...turns.filter((item) => item.x > last.x && item.top <= last.y && item.bottom >= last.y).map((item) => item.x))
  return {
    small, width, height: lowest, stops: placed, visible, tracks,
    stem: last ? `M${last.x} ${last.y}H${split - Math.min(24, column * .3)}` : null, stemColor: TRUNK,
    start: { ...start, name: hub ? hub.name : subway.parts.length === 1 ? '1 part changed' : `${subway.parts.length} parts changed`, changed: Boolean(hub) },
  }
}

/** One path along a whole route, for the train. */
export function trainPath(scene, id) {
  const onRoute = new Set(routeTo(scene.stops, id).map((stop) => stop.id))
  return scene.tracks.filter((track) => onRoute.has(track.id))
    .sort((a, b) => a.step - b.step || scene.stops.findIndex((stop) => stop.id === a.id) - scene.stops.findIndex((stop) => stop.id === b.id))
    .map((track, index) => (index ? track.d.replace(/^M([\d.-]+) /, 'L$1 ') : track.d)).join('')
}

/** Every ending by name, including the ones folded together. */
export const endingsOf = (stops) => stops.flatMap((stop) => stop.more || (stop.end ? [stop] : []))
