// The flat scenes: the changed line, the real app, and the ending.
import { APP, END, LINE } from './cues.js'
import { COLORS, FONT, clamp, lerp, out, ramp, smooth } from './util.js'
import { fade, say } from './train.js'

const CODE = [[22, ') -> str:'], [23, '    payload = data.copy()'], [24, '    if lifetime_seconds:'], [25, null], [26, '        payload["exp"] = expire'], [27, '    return jwt.encode(payload, _get_secret_value(secret), algorithm=algorithm)']]
const BEFORE = '        expire = datetime.', OLD = 'utcnow()', NEW = 'now(timezone.utc)', AFTER = ' + timedelta(seconds=lifetime_seconds)'
const SIZE = 37, WIDE = 20.34
export function line(g, t) {
  g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = '#0b0d12'; g.fillRect(0, 0, 1920, 1080)
  const go = smooth(t, LINE.stretch, LINE.stretch + 0.72), zoom = 1 + 0.055 * ramp(t, 0, 3), row = 540
  g.translate(960, row); g.scale(zoom, zoom); g.translate(-960, -row)
  g.font = `${SIZE}px Consolas`; g.textAlign = 'left'; g.textBaseline = 'middle'
  const typed = t < LINE.remove ? OLD : NEW.slice(0, Math.max(0, Math.floor((t - LINE.type) / LINE.key) + 1)), lit = smooth(t, LINE.light, LINE.light + 0.25)
  CODE.forEach(([number, text], i) => {
    const y = row + (i - 3) * 78, x = 190; g.globalAlpha = (text === null ? 1 : lerp(1, 0.32, lit)) * (1 - go)
    if (text === null && lit > 0) { g.fillStyle = `rgba(255,181,46,${0.2 * lit})`; g.fillRect(-200, y - 39, (2320) * out(t, LINE.light, LINE.light + 0.5), 78) }
    g.fillStyle = '#5b6475'; g.textAlign = 'right'; g.fillText(String(number), x - 40, y); g.textAlign = 'left'
    if (text !== null) { g.fillStyle = '#c5ccda'; g.fillText(text, x, y); return }
    g.save(); g.globalAlpha = 1 - ramp(go, 0.55, 0.9); g.translate(0, y); g.scale(1, Math.max(0.02, 1 - go)); g.fillStyle = lit > 0.5 ? '#ffd27a' : '#fff'
    g.fillText(BEFORE, x, 0); const at = x + BEFORE.length * WIDE
    if (t > LINE.select && t < LINE.remove) { g.fillStyle = 'rgba(80,130,255,.55)'; g.fillRect(at, -26, OLD.length * WIDE * out(t, LINE.select, LINE.select + 0.3), 52); g.fillStyle = '#fff' }
    g.fillStyle = t >= LINE.remove ? '#ffb52e' : '#fff'; g.fillText(typed, at, 0)
    if (t < LINE.stretch && (t % 0.5 < 0.3 || (t > LINE.remove && t < 2))) { g.fillStyle = '#ffb52e'; g.fillRect(at + typed.length * WIDE + 1, -25, 4, 50) }
    g.fillStyle = lit > 0.5 ? '#ffd27a' : '#fff'; g.fillText(AFTER, at + typed.length * WIDE, 0); g.restore()
  })
  g.globalAlpha = 1; g.setTransform(1, 0, 0, 1, 0, 0)
  if (go > 0) {
    const half = lerp(560, 1100, go), thick = lerp(4, 16, go) + 1200 * smooth(t, 3.62, 4.02) ** 3
    g.save(); g.shadowColor = '#ffb52e'; g.shadowBlur = 60 * go; g.fillStyle = '#ffc452'; g.globalAlpha = ramp(go, 0.1, 0.6); g.fillRect(960 - half, row - thick / 2, half * 2, thick); g.restore()
  }
  say(g, t, 'One line changed.', 160, 104, LINE.light, 3.35, '#fff', 150)
}

const pictures = {}
export const loadShots = () => Promise.all(['empty', 'link', 'result'].map((name) => new Promise((done, fail) => { const image = new Image(); image.onload = () => { pictures[name] = image; done() }; image.onerror = fail; image.src = `shots/${name}.png` })))
const FRAME = { x: 243, y: 196, k: 1.12, w: 1280, h: 760 }
function cursor(g, x, y, press) {
  g.save(); g.translate(x, y); g.scale(2.5 * (1 - 0.14 * press), 2.5 * (1 - 0.14 * press)); g.shadowColor = 'rgba(0,0,0,.35)'; g.shadowBlur = 8; g.shadowOffsetY = 3
  g.beginPath(); for (const [i, [a, b]] of [[0, 0], [0, 17], [4.2, 13.3], [7, 19.6], [9.8, 18.3], [7.1, 12.2], [12.6, 12.2]].entries()) g[i ? 'lineTo' : 'moveTo'](a, b)
  g.closePath(); g.fillStyle = '#15171c'; g.fill(); g.shadowColor = 'transparent'; g.lineWidth = 1.3; g.strokeStyle = '#fff'; g.stroke(); g.restore()
}
export function app(g, t) {
  g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = '#dfe5f1'; g.fillRect(0, 0, 1920, 1080)
  const rise = 1 - out(t, 0, 0.6), result = t >= APP.result, dive = smooth(t, APP.dive, 6.05) ** 1.6
  const at = (x, y) => [FRAME.x + x * FRAME.k, FRAME.y + y * FRAME.k], punch = smooth(t, 0.6, 1.25) * (1 - smooth(t, 2.6, 3.05))
  const [hx, hy] = at(142, 571 - 142), [px, py] = at(470, 330)
  g.save()
  const zoom = lerp(1 + 0.42 * punch + 0.035 * ramp(t, 3, 5.2), 19, dive), fx = lerp(lerp(960, px + 130, punch), hx, clamp(dive * 9)), fy = lerp(lerp(540, py + 20, punch), hy, clamp(dive * 9))
  g.translate(lerp(960, 960, dive), 540 + rise * 1000); g.scale(zoom, zoom); g.translate(-fx, -fy)
  const [x, y] = [FRAME.x, FRAME.y], w = FRAME.w * FRAME.k, h = FRAME.h * FRAME.k
  g.save(); g.shadowColor = 'rgba(25,40,80,.28)'; g.shadowBlur = 70; g.shadowOffsetY = 26; g.fillStyle = '#fff'; g.beginPath(); g.roundRect(x, y, w, h, 16); g.fill(); g.restore()
  g.save(); g.beginPath(); g.roundRect(x, y, w, h, 16); g.clip()
  const page = (name, sy) => { g.drawImage(pictures[name], 0, sy * 2, 2500, FRAME.h * 2, x, y, w * 2500 / 2560, h) }
  page(t < APP.paste ? 'empty' : 'link', 0)
  if (t >= APP.paste && t < APP.paste + 0.5) { const [ix, iy] = at(57, 271); g.fillStyle = `rgba(60,110,255,${0.28 * (1 - ramp(t, APP.paste, APP.paste + 0.5))})`; g.fillRect(ix, iy, 966 * FRAME.k, 46 * FRAME.k) }
  if (result) {
    const [mx, my] = at(0, 240 - 142 + 4); g.save(); g.beginPath(); g.rect(x, y, w, my - y); g.rect(mx, my, w * smooth(t, APP.result - 0.1, APP.result + 1.25), h); g.fillStyle = '#fff'; g.save(); g.beginPath(); g.rect(x, y, w, h); g.fill(); g.restore()
    g.beginPath(); g.rect(x, y, w, my - y); g.rect(mx, my, w * smooth(t, APP.result - 0.1, APP.result + 1.25), h); g.clip(); page('result', 142); g.restore()
  }
  g.restore()
  if (!result) {
    const [ax, ay] = at(1500, 700), [bx, by] = at(420, 296), [cx, cy] = at(170, 428), one = smooth(t, 0.3, 0.95), two = smooth(t, 1.75, 2.4)
    const press = Math.max(...[APP.focus, APP.click].map((when) => clamp(1 - Math.abs(t - when) / 0.12)))
    const mx = lerp(lerp(ax, bx, one), cx, two), my = lerp(lerp(ay, by, one), cy, two)
    for (const when of [APP.focus, APP.click]) { const k = ramp(t, when, when + 0.45); if (k > 0 && k < 1) { g.strokeStyle = `rgba(10,111,214,${1 - k})`; g.lineWidth = 5; g.beginPath(); g.arc(mx, my, 10 + 55 * out(k, 0, 1), 0, 7); g.stroke() } }
    cursor(g, mx, my, press)
  }
  g.restore()
  say(g, t, 'Paste a pull request link.', 968, 92, 0.2, 2.55, '#15171c', 300)
  say(g, t, 'See everything that uses the change.', 142, 58, 3.1, 5.0, '#15171c', 243)
  const note = ramp(t, 3.1, 3.4) * (1 - ramp(t, 4.9, 5.1)); if (note > 0) { g.globalAlpha = note; g.fillStyle = '#4f5a72'; g.font = `600 27px ${FONT}`; g.textAlign = 'right'; g.textBaseline = 'alphabetic'; g.fillText('Sped up: takes 1 to 3 minutes', 1677, 142); g.globalAlpha = 1 }
  fade(g, ramp(t, 5.88, 5.98), '#15171c')
}

export function end(g, t, hub) {
  const [hx, hy] = hub, open = smooth(t, END.iris, END.iris + 0.75)
  if (open > 0) { g.setTransform(1, 0, 0, 1, 0, 0); g.save(); g.fillStyle = '#fff'; g.beginPath(); g.arc(hx, hy, 2100 * open, 0, 7); g.fill(); g.restore() }
  if (t < END.iris + 0.4) return
  const cx = 520, cy = 480, grow = smooth(t, 1.3, 2.05), lines = [[COLORS.green, -270], [COLORS.yellow, -90], [COLORS.blue, 90], [COLORS.purple, 270]]
  g.lineWidth = 26; g.lineCap = 'round'; g.lineJoin = 'round'
  lines.forEach(([color, off], i) => {
    const lane = (i - 1.5) * 30, path = new Path2D(`M -40 ${cy + off} H 150 C 270 ${cy + off} 250 ${cy + lane} 370 ${cy + lane} H ${cx}`)
    g.strokeStyle = color; g.setLineDash([900 * grow, 2000]); g.stroke(path); g.setLineDash([])
    const pop = out(t, 1.55 + i * 0.06, 1.95 + i * 0.06); if (pop > 0) { g.beginPath(); g.arc(90, cy + off, 24 * pop, 0, 7); g.fillStyle = '#fff'; g.fill(); g.lineWidth = 11; g.stroke(); g.lineWidth = 26 }
  })
  const back = (k) => (k <= 0 ? 0 : 1 + 2.2 * (k - 1) ** 3 + 1.2 * (k - 1) ** 2)
  for (const [r, color, wait] of [[130, '#cfdcfd', 0], [85, '#8fabf6', 0.07], [45, '#1a44c2', 0.14]]) { const k = back(ramp(t, END.logo - 0.08 + wait, END.logo + 0.4 + wait)); if (k > 0) { g.fillStyle = color; g.beginPath(); g.arc(cx, cy, Math.max(0, r * k), 0, 7); g.fill() } }
  for (const when of [END.logo + 0.1, END.logo + 0.6, END.logo + 2, END.logo + 3]) { const k = ramp(t, when, when + 1.4); if (k > 0 && k < 1) { g.strokeStyle = `rgba(26,68,194,${0.35 * (1 - k)})`; g.lineWidth = 6; g.beginPath(); g.arc(cx, cy, 130 + 170 * out(k, 0, 1), 0, 7); g.stroke() } }
  const wipe = out(t, END.name, END.name + 0.6); g.save(); g.beginPath(); g.rect(690, cy - 160, 1200 * wipe, 260); g.clip(); g.fillStyle = '#14213d'; g.font = `700 196px ${FONT}`; g.textAlign = 'left'; g.textBaseline = 'alphabetic'; g.fillText('ImpactLens', 700, cy + 68); g.restore()
  say(g, t, 'See what a change can reach.', cy + 186, 66, END.tag, 99, '#3d4963', 704)
  say(g, t, 'github.com/jasonorjasor/ImpactLens', cy + 292, 48, END.link, 99, '#0a6fd6', 704)
}
