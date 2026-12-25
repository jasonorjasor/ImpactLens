const COLORS = ['#0a6fd6', '#f5ae00', '#0a9a5c', '#e3192f', '#8b45d6', '#00a3ad', '#e84a9a']
const MOST_ENDINGS = 8
const SMALL_BELOW = 700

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

/** Places and lines for a subway map, as plain numbers. A narrow map shows only the endings. */
export function subwayScene(subway, width) {
  // Saved maps leave out empty fields, so a first stop may have no "from" at all.
  const { hub, stops: everything } = takeHub({ ...subway, stops: subway.stops.map((stop) => ({ ...stop, from: stop.from ?? null })) })
  const stops = foldEndings(everything)
  const small = width < SMALL_BELOW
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

  const deepest = Math.max(1, ...depth.values())
  const gap = small ? 88 : endings.length > 6 ? 84 : endings.length < 4 ? 130 : 104
  const top = small ? 186 : Math.max(62, (330 - gap * (endings.length - 1)) / 2)
  const height = Math.max(small ? 0 : 330, top + gap * (endings.length - 1) + (small ? 50 : 70))
  const start = { x: small ? 52 : 110, y: small ? 56 : top + gap * (endings.length - 1) / 2 }
  const endX = width * (small ? .42 : .74)
  const firstX = start.x + (endX - start.x) / deepest * 1.12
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
  const placed = stops.map((stop) => ({ ...stop, x: columnOf(stop), y: row(stop), color: COLORS[lane.get(stop.id) % COLORS.length] }))
  const byId = new Map(placed.map((stop) => [stop.id, stop]))

  const spread = Math.min(17, (small ? 56 : 80) / Math.max(1, roots.length))
  if (!small && roots.length) {
    // Move the circle a little when that lets one line leave it straight instead of with a small step.
    const steps = roots.map((stop, index) => byId.get(stop.id).y - start.y - (index - (roots.length - 1) / 2) * spread)
    const least = steps.reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a))
    if (Math.abs(least) < 40) start.y += least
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
    return curve([[start.x, y], start.x + 92 + order * spread, [stop.x, stop.y]], 26)
  }
  const fromStop = (stop) => {
    const before = byId.get(stop.from)
    return curve([[before.x, before.y], before.x + Math.min(column, stop.x - before.x) * .5, [stop.x, stop.y]], Math.min(24, column * .3))
  }
  const visible = small ? placed.filter((stop) => stop.end) : placed
  return {
    small, width, height, stops: placed, visible,
    start: { ...start, name: hub ? hub.name : subway.parts.length === 1 ? '1 part changed' : `${subway.parts.length} parts changed`, changed: Boolean(hub) },
    tracks: visible.map((stop) => ({ id: stop.id, color: stop.color, step: stop.from === null ? 0 : stop.end ? 2 : 1,
      d: small || stop.from === null ? fromStart(stop) : fromStop(stop) })),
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
