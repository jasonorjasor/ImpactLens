import { changeTargets, rankedTests } from '../frontend/src/testMap.js'
import { edgePath, ringScene, stepsScene } from '../frontend/src/mapScene.js'

// Every frame is drawn from its time alone, so the film renders the same at any speed.
// Boxes, names, lines, and code come from the saved report, laid out by the app's own map code.

const canvas = document.querySelector('canvas')
const ctx = canvas.getContext('2d')
const [W, H] = [1920, 1080]
const load = async (path) => (await fetch(path)).json()
const image = async (path) => { const picture = new Image(); picture.src = path; await picture.decode(); return picture }
const cue = await load('cues.json')
const report = await load('../frontend/demo/public/reports/one-line.json')
const [emptyShot, linkShot, mapShot] = await Promise.all(['app-empty', 'app-link', 'app-map'].map((name) => image(`shots/${name}.png`)))

const UI = '"Segoe UI Variable Display", "Segoe UI", sans-serif'
const MONO = 'Consolas, Menlo, monospace'
const COLOR = { night: '#070b16', ink: '#14213d', blue: '#2f62f0', sky: '#8fb0ff', first: '#ffd043', text: '#eef3ff', soft: '#9fb0d6' }

const clamp = (value, low = 0, high = 1) => Math.min(high, Math.max(low, value))
const part = (t, start, length) => clamp((t - start) / length)
const mix = (from, to, amount) => from + (to - from) * amount
const smooth = (p) => p * p * p * (p * (p * 6 - 15) + 10)
const out = (p) => 1 - (1 - p) ** 4
const spring = (p) => (p <= 0 ? 0 : p >= 1 ? 1 : 1 - Math.exp(-6.5 * p) * Math.cos(8 * p))
const fade = (t, start, end, rise = 0.5, fall = 0.5) => Math.min(smooth(part(t, start, rise)), 1 - smooth(part(t, end - fall, fall)))
const random = (seed) => { const value = Math.sin(seed * 127.1 + 311.7) * 43758.5453; return value - Math.floor(value) }

const selection = changeTargets(report)[0].functions[0]
const items = rankedTests(report, selection)
const ring = ringScene(selection, items)
const steps = stepsScene(report, selection, items)
const inRing = new Map(ring.nodes.map((node) => [node.key, node]))
const inSteps = new Map(steps.nodes.map((node) => [node.key, node]))
const more = ring.nodes.find((node) => node.kind === 'more')
const tests = items.map((item, index) => {
  const key = `test:${item.path}`
  // A loose grid with the middle left free for the change, in an order that says nothing about rank.
  const cells = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 14, 15, 16, 17, 18, 19]
  const cell = cells[(index * 7 + 4) % 18]
  const far = { x: ((cell % 6) - 2.5) * 292 + (random(index + 1) - 0.5) * 70, y: [-270, -105, 95, 250][Math.floor(cell / 6)] + (random(index + 40) - 0.5) * 60,
    depth: 0.82 + random(index + 80) * 0.36 }
  return { key, index, item, far, ring: inRing.get(key), steps: inSteps.get(key) }
})
const FIRST = tests[0].key
const SECOND = tests[1].key
const TOKEN = steps.nodes.find((node) => node.name === 'generate_state_token()').key
const site = (caller, callee) => report.call_sites.find((call) => call.caller_id.includes(caller) && call.callee_id.includes(callee))
const CODE = {
  first: site('test_jwt.py', 'generate_jwt'),
  token: site('::generate_state_token', 'generate_jwt'),
  second: site('test_router_oauth.py', 'generate_state_token'),
}

const svg = document.createElementNS('http://www.w3.org/2000/svg', 'path')
function route(scene, edge) {
  const nodes = scene === ring ? inRing : inSteps
  const d = edgePath(scene, nodes.get(edge.from), nodes.get(edge.to), edge.trunk)
  svg.setAttribute('d', d)
  const length = svg.getTotalLength()
  const points = Array.from({ length: 60 }, (_, index) => { const at = svg.getPointAtLength((length * index) / 59); return [at.x, at.y] })
  return { ...edge, path: new Path2D(d), length, points }
}
const ringRoutes = ring.edges.map((edge) => route(ring, edge))
const stepRoutes = steps.edges.map((edge) => route(steps, edge))
const hops = [stepRoutes.find((edge) => edge.to === TOKEN), stepRoutes.find((edge) => edge.from === TOKEN && edge.to === SECOND)]

const noise = document.createElement('canvas')
noise.width = noise.height = 512
{
  const grain = noise.getContext('2d')
  const pixels = grain.createImageData(512, 512)
  for (let index = 0; index < pixels.data.length; index += 4) {
    pixels.data[index] = pixels.data[index + 1] = pixels.data[index + 2] = random(index) * 255
    pixels.data[index + 3] = 255
  }
  grain.putImageData(pixels, 0, 0)
}

function draw(alpha, work) {
  if (alpha <= 0.003) return
  ctx.save()
  ctx.globalAlpha *= clamp(alpha)
  work()
  ctx.restore()
}
function box(x, y, width, height, radius) { ctx.beginPath(); ctx.roundRect(x, y, width, height, radius) }
function text(value, x, y, { size, color = COLOR.text, weight = 400, font = UI, align = 'left' }) {
  ctx.font = `${weight} ${size}px ${font}`
  ctx.fillStyle = color
  ctx.textAlign = align
  ctx.fillText(value, x, y)
}
function glow(x, y, radius, color, strength) {
  draw(strength, () => {
    const light = ctx.createRadialGradient(x, y, 0, x, y, radius)
    light.addColorStop(0, `rgba(${color},1)`); light.addColorStop(0.4, `rgba(${color},.32)`); light.addColorStop(1, `rgba(${color},0)`)
    ctx.fillStyle = light
    ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2)
  })
}

/** Words rise one after another. */
function caption(t, start, end, line, { y = 985, size = 62, small } = {}) {
  const shown = fade(t, start, end, 0.01, 0.4)
  if (shown <= 0) return
  ctx.font = `600 ${size}px ${UI}`
  const words = line.split(' ')
  const space = ctx.measureText(' ').width
  const widths = words.map((word) => ctx.measureText(word).width)
  let x = W / 2 - (widths.reduce((sum, width) => sum + width, 0) + space * (words.length - 1)) / 2
  for (const [index, word] of words.entries()) {
    const p = out(part(t, start + index * 0.075, 0.6))
    draw(p * shown, () => text(word, x, y + (1 - p) * 26, { size, weight: 600 }))
    x += widths[index] + space
  }
  if (small) draw(smooth(part(t, start + 0.7, 0.6)) * shown, () => text(small, W / 2, y + 50, { size: 29, color: COLOR.soft, align: 'center' }))
}

function nodeBox(node, x, y, { alpha = 1, scale = 1, lit = 0, dim = 0, known = 1 } = {}) {
  draw(alpha * (1 - dim * 0.75), () => {
    ctx.translate(x, y); ctx.scale(scale, scale)
    const { width, height } = node
    const [left, top] = [-width / 2, -height / 2]
    const change = node.kind === 'change'
    if (change || lit) { ctx.shadowColor = change ? 'rgba(47,98,240,.9)' : `rgba(255,208,67,${0.75 * lit})`; ctx.shadowBlur = change ? 46 : 60 * lit }
    box(left, top, width, height, change ? 11 : 9)
    ctx.fillStyle = change ? COLOR.blue : node.kind === 'code' ? '#101a33' : '#19264a'
    ctx.fill()
    if (lit) { ctx.globalAlpha *= lit; ctx.fillStyle = COLOR.first; ctx.fill(); ctx.globalAlpha /= lit }
    ctx.shadowBlur = 0
    ctx.lineWidth = 1.5
    ctx.strokeStyle = change ? '#86a6ff' : lit > 0.5 ? '#fff0b8' : node.connection === 'call' && known > 0.5 ? '#5f87f5' : '#4a5d92'
    ctx.stroke()
    const ink = lit > 0.5 ? COLOR.ink : COLOR.text
    if (change) {
      text(node.label, 0, top + 19, { size: 12, align: 'center', color: '#dbe5ff' })
      text(node.name, 0, 5, { size: 15, weight: 700, font: MONO, align: 'center', color: '#fff' })
      text(node.detail, 0, 25, { size: 12, align: 'center', color: '#dbe5ff' })
      return
    }
    if (node.kind === 'more') { text(node.name, 0, 4, { size: 12, align: 'center', color: COLOR.soft }); return }
    const start = left + (node.kind === 'test' ? 36 : 12)
    if (node.kind === 'test') {
      ctx.beginPath(); ctx.arc(left + 19, 0, 10, 0, 7); ctx.fillStyle = lit > 0.5 ? COLOR.ink : '#2b3b69'; ctx.fill()
      if (known > 0) draw(known, () => text(node.rank, left + 19, 4, { size: 11, weight: 700, align: 'center', color: '#fff' }))
    }
    const lines = node.lines || [node.name]
    const detail = !node.lines && known > 0 && node.detail
    const size = Math.max(...lines.map((line) => line.length)) > 21 ? 11.5 : 13
    lines.forEach((line, index) => text(line, start, (detail ? mix(5, -4, known) : lines.length > 1 ? -4 : 5) + index * 17, { size, weight: 700, font: MONO, color: ink }))
    if (detail) text(detail.length > 31 ? `${detail.slice(0, 30)}…` : detail, start, 15, { size: 11.5, color: lit > 0.5 ? '#4a4320' : known < 1 ? `rgba(159,176,214,${known})` : COLOR.soft })
  })
}

function line(edge, p, { alpha = 1, strong = 0 } = {}) {
  if (p <= 0) return
  const call = edge.kind === 'call'
  draw(alpha, () => {
    ctx.strokeStyle = call ? '#6f97ff' : '#56679a'
    ctx.lineWidth = call ? 2.5 + strong * 1.5 : 1.3
    ctx.lineCap = 'round'
    if (call) { ctx.shadowColor = '#3f74ff'; ctx.shadowBlur = 12 + strong * 18; ctx.setLineDash([edge.length * p, edge.length + 1]) }
    else { ctx.globalAlpha *= p; ctx.setLineDash([2, 6]) }
    ctx.stroke(edge.path)
  })
}
/** A light that travels along a line, with a short tail. */
function pulse(edge, p, color = '205,222,255') {
  if (p <= 0 || p >= 1) return
  for (let tail = 0; tail < 9; tail += 1) {
    const [x, y] = edge.points[Math.round(clamp(p - tail * 0.016) * 59)]
    glow(x, y, 15 - tail * 1.2, color, 0.85 * (1 - tail / 9))
  }
}

function codeCard(t, start, end, call, highlight, { x, y, width = 760 }) {
  const shown = fade(t, start, end, 0.45, 0.35)
  if (shown <= 0) return
  const rise = (1 - out(part(t, start, 0.7))) * 34
  draw(shown, () => {
    ctx.translate(x, y + rise)
    ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = 50; ctx.shadowOffsetY = 18
    // The card turns solid before its text appears, so nothing behind it shows through.
    ctx.globalAlpha = Math.min(1, shown * 3)
    box(0, 0, width, 124, 16); ctx.fillStyle = '#0d1530'; ctx.fill()
    ctx.shadowColor = 'transparent'
    ctx.globalAlpha = shown
    ctx.lineWidth = 1.5; ctx.strokeStyle = '#33467c'; ctx.stroke()
    text(call.path, 28, 42, { size: 21, color: COLOR.soft })
    text(call.line, 28, 90, { size: 25, font: MONO, color: '#5d6d9b' })
    const from = 28 + 25 * 0.55 * 4.6
    const [before, after] = call.code.split(highlight)
    ctx.font = `400 25px ${MONO}`
    const lead = ctx.measureText(before).width
    ctx.font = `700 25px ${MONO}`
    const wide = ctx.measureText(highlight).width
    const swipe = out(part(t, start + 0.5, 0.55))
    box(from + lead - 6, 63, (wide + 12) * swipe, 38, 7); ctx.fillStyle = 'rgba(255,208,67,.24)'; ctx.fill()
    text(before, from, 90, { size: 25, font: MONO })
    text(highlight, from + lead, 90, { size: 25, weight: 700, font: MONO, color: COLOR.first })
    text(after, from + lead + wide, 90, { size: 25, font: MONO })
  })
}

function background(t, bright = 1) {
  ctx.fillStyle = COLOR.night
  ctx.fillRect(0, 0, W, H)
  glow(W * 0.5 + Math.sin(t * 0.17) * 180, H * 0.42 + Math.cos(t * 0.13) * 90, 1150, '44,86,205', 0.6 * bright)
  glow(W * 0.16, H * 0.95, 850, '24,52,130', 0.55 * bright)
  for (let index = 0; index < 70; index += 1) {
    const depth = 0.3 + random(index + 200) * 0.7
    const x = ((random(index + 300) * W + t * 9 * depth) % (W + 40)) - 20
    const y = ((random(index + 400) * H - t * 13 * depth) % (H + 40) + H + 40) % (H + 40) - 20
    draw(0.22 * depth * bright, () => { ctx.fillStyle = '#a9c0ff'; ctx.beginPath(); ctx.arc(x, y, 1.1 + depth * 1.6, 0, 7); ctx.fill() })
  }
}
function finish(t, frame) {
  const edge = ctx.createRadialGradient(W / 2, H / 2, H * 0.45, W / 2, H / 2, H * 1.08)
  edge.addColorStop(0, 'transparent'); edge.addColorStop(1, `rgba(0,0,0,${mix(0.55, 0.12, fade(t, cue.app, cue.proof + 0.1))})`)
  ctx.fillStyle = edge; ctx.fillRect(0, 0, W, H)
  draw(0.035, () => {
    ctx.globalCompositeOperation = 'overlay'
    const [x, y] = [random(frame + 5) * 512, random(frame + 9) * 512]
    for (let left = -x; left < W; left += 512) for (let top = -y; top < H; top += 512) ctx.drawImage(noise, left, top)
  })
  const black = Math.max(1 - part(t, 0, 0.7), part(t, cue.length - 0.9, 0.8))
  draw(black, () => { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H) })
}
function scrim(alpha) {
  draw(alpha, () => {
    const shade = ctx.createLinearGradient(0, H - 330, 0, H - 90)
    shade.addColorStop(0, 'transparent'); shade.addColorStop(1, 'rgba(5,8,18,.94)')
    ctx.fillStyle = shade; ctx.fillRect(0, H - 330, W, 330)
  })
}

const at = (key) => inSteps.get(key)
const shots = [
  [cue.scatter, 0, 0, 5.2], [cue.scatter + 1.7, 0, 40, 1.02], [cue.impact, 0, 40, 1.12],
  [cue.impact + 0.35, 0, 40, 1.2], [cue.impact + 2.6, 0, 62, 1.5], [cue.first - 0.5, 0, 62, 1.56],
  [cue.first + 1.5, inRing.get(FIRST).x + 120, inRing.get(FIRST).y + 55, 2.7], [cue.steps - 0.3, inRing.get(FIRST).x + 135, inRing.get(FIRST).y + 55, 2.8],
  [cue.steps + 1.5, 270, 125, 1.72], [cue.steps + 2.2, 270, 125, 1.74],
  [cue.steps + 3.6, at(TOKEN).x + 40, at(TOKEN).y + 95, 2.35], [cue.steps + 4.7, at(TOKEN).x + 50, at(TOKEN).y + 95, 2.4],
  [cue.steps + 6, at(SECOND).x - 60, at(SECOND).y + 110, 2.35], [cue.app + 0.6, at(SECOND).x - 50, at(SECOND).y + 110, 2.45],
]
function camera(t) {
  const next = shots.findIndex(([time]) => time > t)
  if (next === 0) return { x: shots[0][1], y: shots[0][2], z: shots[0][3] }
  if (next === -1) { const [, x, y, z] = shots.at(-1); return { x, y, z } }
  const [from, to] = [shots[next - 1], shots[next]]
  const p = smooth(part(t, from[0], to[0] - from[0]))
  return { x: mix(from[1], to[1], p), y: mix(from[2], to[2], p), z: from[3] * (to[3] / from[3]) ** p }
}

function opening(t) {
  const { edit, scatter } = cue
  const leave = smooth(part(t, scatter, 1.1))
  const size = 39
  const advance = () => { ctx.font = `400 ${size}px ${MONO}`; return ctx.measureText('m').width }
  const wide = advance()
  const [before, was, now, after] = ['expire = datetime.', 'utcnow()', 'now(timezone.utc)', ' + timedelta(seconds=lifetime_seconds)']
  const typed = Math.round(now.length * smooth(part(t, edit + 0.55, 0.95)))
  const erased = Math.round(was.length * part(t, edit, 0.4))
  const middle = t < edit + 0.5 ? was.slice(0, was.length - erased) : now.slice(0, typed)
  const total = (before.length + mix(was.length, now.length, smooth(part(t, edit + 0.5, 1))) + after.length) * wide
  draw(1 - smooth(part(t, scatter + 0.25, 0.65)), () => {
    ctx.translate(W / 2, 500); ctx.scale(mix(1 + t * 0.008, 0.2, leave), mix(1 + t * 0.008, 0.2, leave))
    const x = -total / 2
    const done = smooth(part(t, edit + 1.5, 0.5))
    draw(part(t, 0.3, 0.8), () => {
      box(x - 48, -60, total + 96, 94, 16)
      ctx.fillStyle = `rgba(${mix(30, 38, done)},${mix(44, 120, done)},${mix(88, 90, done)},${mix(0.6, 0.4, done)})`; ctx.fill()
      text('25', x - 60, -92, { size: 25, font: MONO, color: '#5d6d9b' })
      text('fastapi_users/jwt.py', x - 14, -92, { size: 25, color: COLOR.soft })
      text(before, x, 0, { size, font: MONO })
      const changed = t < edit + 0.5 ? '#ff9c9c' : '#8df0b4'
      const from = x + before.length * wide
      if (middle) { box(from - 5, -36, middle.length * wide + 10, 48, 8); ctx.fillStyle = t < edit + 0.5 ? `rgba(255,90,90,${0.28 * part(t, edit - 0.5, 0.4)})` : 'rgba(80,230,140,.17)'; ctx.fill() }
      text(middle, from, 0, { size, font: MONO, color: t < edit - 0.4 ? COLOR.text : changed })
      if (t > edit - 0.6 && t < scatter && (t < edit + 1.7 || t % 1 < 0.55)) { ctx.fillStyle = COLOR.first; ctx.fillRect(from + middle.length * wide + 3, -34, 4, 44) }
      text(after, from + Math.max(middle.length, mix(was.length - erased, typed, part(t, edit + 0.4, 0.2))) * wide, 0, { size, font: MONO })
    })
  })
  caption(t, edit + 1.6, scatter + 0.3, 'You changed one line.', { y: 760, size: 82 })
}

function map(t) {
  const { scatter, impact, first, steps: toSteps, app } = cue
  const cam = camera(t)
  const sway = [Math.sin(t * 0.5) * 3, Math.cos(t * 0.4) * 2]
  const shift = smooth(part(t, toSteps, 1.5))
  const settle = (index) => spring(part(t, impact + 0.25 + (index % 10) * 0.075, 1.5))
  const zones = out(part(t, impact, 1.6)) * (1 - smooth(part(t, toSteps, 0.7)))
  const push = smooth(part(t, first, 0.9)) * (1 - shift)
  const lit = smooth(part(t, first + 0.5, 0.6))

  ctx.save()
  ctx.translate(W / 2, H / 2); ctx.scale(cam.z, cam.z); ctx.translate(-cam.x + sway[0] / cam.z, -cam.y + sway[1] / cam.z)

  draw(zones, () => {
    const near = ring.zones.find((zone) => zone.key === 'near')
    for (const ripple of ring.ripples) {
      ctx.beginPath(); ctx.ellipse(0, 0, ripple.rx * zones, ripple.ry * zones, 0, 0, 7)
      ctx.strokeStyle = 'rgba(120,152,255,.17)'; ctx.lineWidth = 2; ctx.stroke()
    }
    ctx.beginPath(); ctx.ellipse(0, 0, near.rx * zones, near.ry * zones, 0, 0, 7)
    const light = ctx.createRadialGradient(0, 0, 20, 0, 0, near.rx)
    light.addColorStop(0, 'rgba(62,112,255,.5)'); light.addColorStop(1, 'rgba(42,82,210,.24)')
    ctx.fillStyle = light; ctx.fill(); ctx.strokeStyle = 'rgba(134,166,255,.5)'; ctx.stroke()
  })
  for (let wave = 0; wave < 4; wave += 1) {
    const p = part(t, impact + wave * 0.17, 1.9)
    draw((1 - p) ** 2 * 0.9 * (p > 0), () => {
      ctx.beginPath(); ctx.ellipse(0, 0, 90 + out(p) * 900, 38 + out(p) * 430, 0, 0, 7)
      ctx.strokeStyle = '#9dbaff'; ctx.lineWidth = 5 * (1 - p); ctx.shadowColor = '#5a8bff'; ctx.shadowBlur = 24; ctx.stroke()
    })
  }

  draw(shift, () => {
    for (const zone of steps.zones) {
      const height = (zone.bottom - zone.top) * shift
      box(zone.left, zone.top, zone.right - zone.left, height, 16)
      ctx.fillStyle = `rgba(52,96,232,${[0.27, 0.18, 0.11][zone.tone]})`; ctx.fill()
      text(zone.label, zone.labelX, zone.labelY + 5, { size: 14, weight: 600, align: 'center', color: '#c9d8ff' })
    }
  })

  ringRoutes.forEach((edge, index) => {
    const call = edge.kind === 'call'
    line(edge, smooth(part(t, impact + 1.7 + index * 0.05, 0.7)), { alpha: (1 - smooth(part(t, toSteps, 0.4))) * (call ? 1 : 1 - push * 0.7), strong: edge.to === FIRST ? push : 0 })
    if (call) for (let beat = 0; beat < 5; beat += 1) if (t < toSteps - 0.2) pulse(edge, part(t, impact + 3 + beat * 2 + index * 0.4, 0.9))
  })
  const walk = [part(t, toSteps + 2.3, 1.1), part(t, toSteps + 4.8, 1.1)]
  const following = smooth(part(t, toSteps + 2, 0.6))
  stepRoutes.forEach((edge) => {
    const hop = hops.indexOf(edge)
    line(edge, smooth(part(t, toSteps + 1.1, 0.8)), { alpha: hop < 0 ? 1 - following * 0.72 : 1, strong: hop >= 0 ? walk[hop] : 0 })
  })
  hops.forEach((edge, index) => pulse(edge, smooth(walk[index])))

  const route = new Set(['change', TOKEN, SECOND])
  for (const node of steps.nodes.filter((item) => item.kind === 'code')) {
    nodeBox(node, node.x, node.y, { alpha: smooth(part(t, toSteps + 0.8, 0.7)), dim: route.has(node.key) ? 0 : following })
  }
  const others = tests.map((entry) => {
    const appear = smooth(part(t, scatter + 0.3 + entry.index * 0.05, 0.7))
    const p = settle(entry.index)
    const drift = { x: entry.far.x + Math.sin(t * 0.6 + entry.index) * 14, y: entry.far.y + Math.cos(t * 0.5 + entry.index * 2) * 12 }
    const target = entry.ring || more
    const x = mix(drift.x, target.x, p)
    const y = mix(drift.y, target.y, p)
    const goal = entry.steps || target
    const gone = entry.ring ? 1 : 1 - smooth(part(t, impact + 0.9, 0.6)) + shift * (entry.steps ? 1 : 0)
    const isFirst = entry.key === FIRST
    const dim = isFirst ? following * 0.3 : Math.max(push * 0.75, route.has(entry.key) ? 0 : following)
    const shape = shift > 0.5 && entry.steps ? entry.steps : entry.ring || entry.steps
    const arrived = entry.key === SECOND ? smooth(part(t, toSteps + 5.7, 0.5)) : 0
    return { entry, shape: arrived ? { ...shape } : shape, x: mix(x, goal.x, shift), y: mix(y, goal.y, shift),
      known: smooth(part(t, impact + 1.5, 0.5)),
      alpha: appear * clamp(gone) * mix(mix(0.88, 1, random(entry.index + 7)), 1, p), scale: mix(entry.far.depth, 1, clamp(p)) * (1 + (isFirst ? push * 0.05 : 0)),
      lit: isFirst ? lit : 0, dim, arrived }
  })
  for (const node of others) {
    if (node.arrived) glow(node.x, node.y, 190, '110,155,255', 0.75 * node.arrived)
    nodeBox(node.shape, node.x, node.y, node)
  }
  nodeBox(more, more.x, more.y, { alpha: smooth(part(t, impact + 1.5, 0.5)) * (1 - shift) * (1 - push * 0.6) })
  const beat = Math.exp(-Math.max(0, t - impact) * 5) * (t > impact)
  glow(0, 0, 420, '120,165,255', 0.9 * beat)
  nodeBox({ ...inRing.get('change'), width: mix(inRing.get('change').width, at('change').width, shift) }, 0, 0,
    { alpha: smooth(part(t, scatter + 0.4, 0.45)), scale: 1 + beat * 0.12 + (1 - out(part(t, scatter + 0.35, 1))) * 0.35 })
  draw(smooth(part(t, impact + 2, 0.6)) * (1 - shift) * (1 - push * 0.6), () => {
    for (const zone of ring.zones) {
      if (zone.key === 'near') { box(zone.labelX - 62, zone.labelY - 12, 124, 24, 12); ctx.fillStyle = '#2a4cab'; ctx.fill() }
      text(zone.label, zone.labelX, zone.labelY + 5, { size: 15, weight: 600, align: 'center', color: '#e3ebff' })
    }
  })
  ctx.restore()

  scrim(Math.max(fade(t, scatter + 1, impact), smooth(part(t, impact + 1.6, 0.8))))
  caption(t, scatter + 1.5, impact - 0.25, '18 test files. Which one do you run first?')
  caption(t, impact + 2.1, first - 0.1, 'The closer a test sits, the sooner to run it.')
  codeCard(t, first + 1.4, toSteps - 0.1, CODE.first, 'generate_jwt', { x: 980, y: 560, width: 700 })
  caption(t, first + 1.1, toSteps - 0.1, 'Start here. This line calls your change.')
  caption(t, toSteps + 0.9, toSteps + 2.3, 'Then see how they connect.')
  codeCard(t, toSteps + 3.1, toSteps + 5, CODE.token, 'generate_jwt', { x: 560, y: 640, width: 960 })
  codeCard(t, toSteps + 5.6, app, CODE.second, 'generate_state_token', { x: 760, y: 640, width: 860 })
  caption(t, toSteps + 2.6, app - 0.1, 'Every step is a real line of code.')
}

function appWindow(t) {
  const { app, result, proof } = cue
  const enter = out(part(t, app, 1.1))
  const leave = smooth(part(t, proof - 0.5, 0.6))
  const reveal = smooth(part(t, result - 0.3, 1.1))
  const zoom = 1 + part(t, app, 6.4) * 0.035
  const [width, height] = [1376, 822]
  draw(1 - leave, () => {
    ctx.translate(W / 2, mix(H + 560, 470, enter) - leave * 60); ctx.scale(zoom, zoom)
    ctx.shadowColor = 'rgba(70,120,255,.45)'; ctx.shadowBlur = 110
    box(-width / 2, -height / 2, width, height, 18); ctx.fillStyle = '#fff'; ctx.fill()
    ctx.shadowColor = 'transparent'
    ctx.clip()
    // The form is shown closer than the map. Both are screenshots of the app.
    const unit = linkShot.width / 1280
    const near = width / 1040
    const place = (picture, x, y, wide, tall) => ctx.drawImage(picture, x * unit, y * unit, wide * unit, tall * unit,
      -width / 2 + x * near, -height / 2 + y * near, wide * near, tall * near)
    if (reveal < 1) place(emptyShot, 0, 0, 1280, 800)
    const typed = smooth(part(t, app + 1.1, 1.2))
    if (typed > 0 && reveal < 1) { place(linkShot, 57, 266, 966, 55); const x = 72 + 412 * typed; ctx.fillStyle = '#fff'; ctx.fillRect(-width / 2 + x * near, -height / 2 + 279 * near, (1010 - x) * near, 28 * near) }
    const press = fade(t, app + 2.7, app + 3.4, 0.15, 0.3)
    draw(press * 0.45 * (reveal < 1), () => { box(-width / 2 + 57 * near, -height / 2 + 403 * near, 173 * near, 43 * near, 8); ctx.fillStyle = '#6f97ff'; ctx.fill() })
    if (reveal > 0) {
      // The map opens as a ripple from the button.
      const [x, y] = [-width / 2 + 143 * near, -height / 2 + 424 * near]
      const circle = () => { ctx.beginPath(); ctx.arc(x, y, reveal * 1420, 0, 7) }
      ctx.save(); circle(); ctx.clip()
      ctx.drawImage(mapShot, -width / 2, -height / 2, width, width * mapShot.height / mapShot.width)
      ctx.restore()
      draw(1 - reveal, () => { circle(); ctx.strokeStyle = '#2f62f0'; ctx.lineWidth = 10; ctx.stroke() })
    }
  })
  caption(t, app + 0.6, result - 0.1, 'Paste a public pull request link.', { y: 1000 })
  caption(t, result + 0.4, proof - 0.2, 'Get the map.', { y: 1000 })
}

function proofScene(t) {
  const { proof, end } = cue
  const shown = fade(t, proof, end + 0.2, 0.5, 0.5)
  draw(shown, () => {
    for (let index = 0; index < 25; index += 1) {
      const [x, y] = [W / 2 + ((index % 5) - 2) * 92 - 440, 480 + (Math.floor(index / 5) - 2) * 92]
      const appear = spring(part(t, proof + 0.2 + index * 0.025, 0.8))
      const hit = index < 23 ? smooth(part(t, proof + 1.3 + index * 0.04, 0.35)) : 0
      glow(x, y, 75, '255,208,67', hit * 0.4)
      ctx.beginPath(); ctx.arc(x, y, Math.max(0, 25 * appear), 0, 7); ctx.fillStyle = '#26345f'; ctx.fill()
      draw(hit, () => { ctx.beginPath(); ctx.arc(x, y, 25, 0, 7); ctx.fillStyle = COLOR.first; ctx.fill() })
    }
    const count = Math.round(23 * part(t, proof + 1.3, 1.15))
    draw(smooth(part(t, proof + 1, 0.5)), () => {
      text(String(count), 920, 480, { size: 210, weight: 700, color: COLOR.first })
      ctx.font = `700 210px ${UI}`
      const wide = ctx.measureText(String(count)).width
      text('of 25', 945 + wide, 480, { size: 78, weight: 600 })
      text('breaking changes had a failing test', 928, 565, { size: 43, weight: 600 })
      text('in the first five suggestions.', 928, 623, { size: 43, weight: 600 })
    })
    draw(smooth(part(t, proof + 2.2, 0.6)), () => text('Benchmark on three open-source projects, chosen before scoring', 928, 688, { size: 25, color: COLOR.soft }))
  })
}

function ending(t) {
  const start = cue.end
  draw(smooth(part(t, start + 0.1, 0.6)), () => {
    const y = 370
    for (let wave = 0; wave < 3; wave += 1) {
      const p = part(t, start + 0.25 + wave * 0.2, 2.2)
      draw((1 - p) ** 2 * 0.7 * (p > 0), () => { ctx.beginPath(); ctx.arc(W / 2, y, 90 + out(p) * 760, 0, 7); ctx.strokeStyle = '#7fa2ff'; ctx.lineWidth = 4 * (1 - p); ctx.stroke() })
    }
    glow(W / 2, y, 460, '70,120,255', 0.75)
    for (const [index, [radius, color]] of [[104, '#cfdcfd'], [68, '#8fabf6'], [36, '#1a44c2']].entries()) {
      ctx.beginPath(); ctx.arc(W / 2, y, Math.max(0, radius * spring(part(t, start + 0.15 + (2 - index) * 0.12, 1))), 0, 7); ctx.fillStyle = color; ctx.fill()
    }
  })
  caption(t, start + 0.7, cue.length + 1, 'ImpactLens', { y: 612, size: 116 })
  caption(t, start + 1.2, cue.length + 1, 'Know which test to run first.', { y: 696, size: 48 })
  draw(smooth(part(t, start + 2, 0.7)), () => {
    ctx.font = `600 34px ${UI}`
    const link = 'jasonorjasor.github.io/ImpactLens'
    const wide = ctx.measureText(link).width + 76
    box(W / 2 - wide / 2, 772, wide, 78, 39); ctx.fillStyle = COLOR.first; ctx.fill()
    text(link, W / 2, 823, { size: 34, weight: 600, color: COLOR.ink, align: 'center' })
    text('It reads your code and never runs it. Links are possible effects, not proof.', W / 2, 920, { size: 26, color: COLOR.soft, align: 'center' })
  })
}

export function render(t, frame = Math.round(t * cue.fps)) {
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  background(t)
  if (t < cue.scatter + 1.2) opening(t)
  if (t >= cue.scatter && t < cue.app + 1) draw(1 - smooth(part(t, cue.app, 0.7)), () => map(t))
  if (t >= cue.app && t < cue.proof + 0.2) appWindow(t)
  if (t >= cue.proof && t < cue.end + 0.3) proofScene(t)
  if (t >= cue.end) ending(t)
  finish(t, frame)
}

window.film = {
  frames: cue.fps * cue.length,
  frame(index) { render(index / cue.fps, index); return canvas.toDataURL('image/jpeg', 0.95) },
}
if (!new URLSearchParams(location.search).has('render')) {
  const start = performance.now()
  const play = (now) => { render(((now - start) / 1000) % cue.length); requestAnimationFrame(play) }
  requestAnimationFrame(play)
} else render(0)
