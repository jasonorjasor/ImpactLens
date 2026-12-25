import { board } from './board.js'
import { SCENES as S } from './cues.js'
import { app, end, line, loadShots } from './flat.js'
import { fade, trainScene } from './train.js'
import { FONT } from './util.js'
Promise.all([document.fonts.load(`700 80px ${FONT}`), document.fonts.load(`600 80px ${FONT}`), loadShots()]).then(() => {
  const g = document.getElementById('film').getContext('2d')
  const world = trainScene(Object.assign(document.createElement('canvas'), { width: 1920, height: 1080 }))
  const draw = (t) => {
    if (t < S.city) line(g, t)
    else if (t < S.app) { world.city(g, t - S.city); fade(g, 1 - (t - S.city) / 0.4, '#ffc452') }
    else if (t < S.find) { if (t - S.app < 0.6) world.city(g, t - S.city); app(g, t - S.app) }
    else if (t < S.board) { world.find(g, t - S.find); fade(g, 1 - (t - S.find) / 0.35, '#15171c') }
    else if (t < S.check) board(g, t - S.board)
    else if (t < S.ride) world.check(g, t - S.check)
    else if (t < S.end) world.journey(g, t - S.ride)
    else { const k = t - S.end; if (k < 1.8) world.journey(g, 12, Math.min(1, k / 0.9) || 0.0001); else { g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = '#fff'; g.fillRect(0, 0, 1920, 1080) } end(g, k, k < 1.8 ? world.hub() : [960, 540]) }
  }
  window.drawFilm = draw
})
