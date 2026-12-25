// A station board that flips code names into the names people read. Drawn only from the time.
import { COLUMN, FLIP, ROW_STARTS as START } from './cues.js'
import { COLORS, FONT, clamp, hash, lerp, out, ramp, smooth } from './util.js'
const ROWS = [
  ['generate_jwt', 'Make a timed pass', '#f4f4f1'],
  ['login', 'Log in', COLORS.blue],
  ['callback', 'Sign in with another site', COLORS.teal],
  ['forgot_password', 'Ask for a new password', COLORS.yellow],
  ['request_verify_token', 'Ask to check an email', COLORS.green],
  ['authorize', 'Start a social sign-in', COLORS.purple],
]
const COLS = 25, W = 59, H = 100, GAP = 5, LEFT = 212, TOP = 262, STEP = 122
const REEL = ' abcdefghijklmnopqrstuvwxyz-_ASLM'
const letter = (row, col, index, last) => {
  if (index <= 0) return ROWS[row][0][col] || ' '
  if (index >= last) return ROWS[row][1][col] || ' '
  return REEL[Math.floor(hash(row * 997 + col * 31 + index * 7) * REEL.length)]
}
const steps = (row, col) => {
  const from = ROWS[row][0][col] || ' ', to = ROWS[row][1][col] || ' '
  return from === to && from === ' ' ? 3 : 7 + Math.floor(hash(row * 53 + col) * 5)
}
export const flips = () => ROWS.flatMap((_, row) => Array.from({ length: COLS }, (__, col) => Array.from({ length: steps(row, col) }, (___, i) => [START[row] + col * COLUMN + (i + 0.5) * FLIP, col / COLS, ROWS[row][1][col] ? 1 : 0.4])).flat())

function half(g, char, x, y, top, squash, shade, row, done) {
  g.save()
  g.translate(x, y + H / 2)
  g.scale(1, squash)
  g.beginPath()
  g.roundRect(0, top ? -H / 2 : 1.5, W, H / 2 - 1.5, top ? [7, 7, 0, 0] : [0, 0, 7, 7])
  g.clip()
  const face = g.createLinearGradient(0, -H / 2, 0, H / 2)
  face.addColorStop(0, '#2c313b'); face.addColorStop(0.49, '#232731'); face.addColorStop(0.51, '#1c2028'); face.addColorStop(1, '#242933')
  g.fillStyle = face
  g.fillRect(0, -H / 2, W, H)
  g.fillStyle = done ? '#ffffff' : '#ffc02e'
  g.font = `600 70px ${FONT}`
  g.textAlign = 'center'
  g.textBaseline = 'alphabetic'
  g.fillText(char, W / 2, 25)
  if (shade > 0) { g.fillStyle = `rgba(0,0,0,${shade})`; g.fillRect(0, -H / 2, W, H) }
  g.restore()
}

function cell(g, row, col, t) {
  const x = LEFT + col * (W + GAP), y = TOP + row * STEP
  const last = steps(row, col)
  const clock = (t - START[row] - col * COLUMN) / FLIP
  const index = clamp(Math.floor(clock), 0, last)
  const now = letter(row, col, index, last)
  if (clock <= 0 || index >= last) {
    half(g, now, x, y, true, 1, 0, row, index >= last)
    half(g, now, x, y, false, 1, 0, row, index >= last)
    return
  }
  const next = letter(row, col, index + 1, last), k = clock - index, done = index + 1 >= last
  half(g, next, x, y, true, 1, 0.35 * (1 - k), row, done)
  half(g, now, x, y, false, 1, 0.3 * k, row, false)
  if (k < 0.5) half(g, now, x, y, true, Math.cos(k * Math.PI), k * 0.7, row, false)
  else half(g, next, x, y, false, -Math.cos(k * Math.PI), (1 - k) * 0.5, row, done)
}

export function board(g, t) {
  g.setTransform(1, 0, 0, 1, 0, 0)
  g.fillStyle = '#0b0d12'
  g.fillRect(0, 0, 1920, 1080)
  const pull = smooth(t, 1.6, 3), drift = 1 + 0.02 * ramp(t, 3, 8), early = 1 + 0.05 * ramp(t, 0, 1.6)
  const drop = (1 - out(t, 0, 0.55)) * -900 - smooth(t, 7.55, 8) * 1150
  const zoom = lerp(1.64 * early, 1, pull) * drift
  g.translate(960, 540 + drop)
  g.scale(zoom, zoom)
  g.translate(-lerp(632, 960, pull), -lerp(330, 540, pull))
  g.fillStyle = '#171a21'
  g.beginPath(); g.roundRect(60, 60, 1800, 960, 26); g.fill()
  g.strokeStyle = '#2d323d'; g.lineWidth = 3; g.stroke()
  for (const x of [330, 1590]) { g.fillStyle = '#2d323d'; g.fillRect(x - 9, -400, 18, 460) }
  g.font = `600 58px ${FONT}`; g.textAlign = 'left'; g.textBaseline = 'alphabetic'
  const swap = smooth(t, 2.4, 3.1) + smooth(t, 5, 5.6)
  g.save(); g.beginPath(); g.rect(110, 104, 1500, 90); g.clip()
  g.fillStyle = '#ffc02e'; g.fillText('What the code calls it', 118, 172 - swap * 92)
  g.fillStyle = '#ffffff'; g.fillText('What people call it', 118, 264 - swap * 92)
  g.fillStyle = '#ffffff'; g.fillText('An AI picks the names', 118, 356 - swap * 92)
  g.restore()
  ROWS.forEach((row, number) => {
    const y = TOP + number * STEP
    const lit = smooth(t, START[number] + 1.15, START[number] + 1.6)
    g.fillStyle = '#343a46'; g.beginPath(); g.arc(150, y + H / 2, 30, 0, 7); g.fill()
    g.globalAlpha = lit; g.fillStyle = row[2]; g.beginPath(); g.arc(150, y + H / 2, 30 * lerp(1.45, 1, out(t, START[number] + 1.15, START[number] + 1.7)), 0, 7); g.fill()
    g.globalAlpha = 1
    for (let col = 0; col < COLS; col += 1) cell(g, number, col, t)
  })
  g.setTransform(1, 0, 0, 1, 0, 0)
  const glow = g.createRadialGradient(960, 500, 420, 960, 540, 1200)
  glow.addColorStop(0, 'rgba(0,0,0,0)'); glow.addColorStop(1, 'rgba(0,0,0,.55)')
  g.fillStyle = glow; g.fillRect(0, 0, 1920, 1080)
}
