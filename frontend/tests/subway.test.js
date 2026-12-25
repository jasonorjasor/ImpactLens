import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { renderComponent } from './renderComponent.js'
import { endingsOf, foldEndings, lineThrough, routeTo, subwayScene, trainPath } from '../src/subwayScene.js'

const saved = (id) => JSON.parse(readFileSync(new URL(`../demo/public/reports/${id}.json`, import.meta.url), 'utf8'))
const part = (name) => ({ name, did: 'It changed.', path: 'app/a.py', line: 1, reached: true })
const stop = (id, from, end = false, extra = {}) => ({ id, ...(from && { from }), name: `Stop ${id}`, say: 'Why.', changed: false, path: 'app/a.py', line: 1, end, icon: 'key', ...extra })

/** Two changes. The second reaches endings right after a stop and one step further on. */
const crowded = {
  title: 'Crowded', parts: [part('One'), part('Two')],
  stops: [stop('a', null), stop('a1', 'a', true), stop('b', null), stop('c', 'b'), stop('c1', 'c', true), stop('c2', 'c', true),
    ...Array.from({ length: 11 }, (_, number) => stop(`b${number}`, 'b', true)),
    stop('d', 'c'), stop('d1', 'd', true)],
}

function points(path) {
  const found = []
  let x = 0; let y = 0
  const go = (toX, toY) => { for (let step = 0; step <= 40; step += 1) found.push([x + (toX - x) * step / 40, y + (toY - y) * step / 40]); x = toX; y = toY }
  for (const [, letter, numbers] of path.matchAll(/([MLHVQq])([^A-Za-z]*)/g)) {
    const n = numbers.trim().split(/[\s,]+/).map(Number)
    if (letter === 'M') [x, y] = n
    else if (letter === 'L') go(n[0], n[1])
    else if (letter === 'H') go(n[0], y)
    else if (letter === 'V') go(x, n[0])
    else if (letter === 'Q') go(n[2], n[3])
    else go(x + n[2], y + n[3])
  }
  return found
}

const maps = () => [crowded, ...['one-line', 'login-timing', 'user-update'].map((id) => saved(id).subway)]

test('no line touches a stop that is not on it', () => {
  for (const map of maps()) for (const width of [343, 760, 1100, 1216]) {
    const scene = subwayScene(map, width)
    for (const track of scene.tracks) {
      const own = scene.stops.find((item) => item.id === track.id)
      for (const other of scene.visible.filter((item) => item.id !== own.id && item.id !== own.from)) {
        const near = Math.min(...points(track.d).map(([x, y]) => Math.hypot(x - other.x, y - other.y)))
        assert.ok(near > 17, `${map.title} at ${width}: ${own.name} touches ${other.name}`)
      }
    }
  }
})

test('stops stay inside the map and apart from each other', () => {
  for (const map of maps()) for (const width of [343, 1100]) {
    const scene = subwayScene(map, width)
    scene.visible.forEach((one, index) => {
      assert.ok(one.x > 0 && one.x < width && one.y > 0 && one.y < scene.height)
      scene.visible.slice(index + 1).forEach((two) => assert.ok(Math.hypot(one.x - two.x, one.y - two.y) > 45, `${one.name} and ${two.name}`))
    })
  }
})

test('a crowded map folds endings and loses none of them', () => {
  const folded = foldEndings(crowded.stops)
  assert.ok(folded.filter((item) => item.end).length <= 8)
  assert.ok(folded.some((item) => item.name === '10 more things'))
  assert.deepEqual(endingsOf(folded).map((item) => item.id).sort(), endingsOf(crowded.stops).map((item) => item.id).sort())
})

test('choosing a stop lights its whole line and nothing else', () => {
  assert.deepEqual(routeTo(crowded.stops, 'c1').map((item) => item.id), ['b', 'c', 'c1'])
  assert.deepEqual([...lineThrough(crowded.stops, 'c')].sort(), ['b', 'c', 'c1', 'c2', 'd', 'd1'])
})

test('the train travels from the change to the stop without a jump', () => {
  for (const width of [343, 1100]) {
    const scene = subwayScene(crowded, width)
    const end = scene.stops.find((item) => item.id === 'd1')
    const path = points(trainPath(scene, 'd1'))
    assert.equal(trainPath(scene, 'd1').match(/M/g).length, 1)
    assert.deepEqual(path.at(-1).map(Math.round), [end.x, end.y].map(Math.round))
    path.slice(1).forEach(([x, y], index) => assert.ok(Math.hypot(x - path[index][0], y - path[index][1]) < 40))
  }
})

test('one changed function is the big circle, and several are counted', () => {
  assert.equal(subwayScene(saved('one-line').subway, 1100).start.name, saved('one-line').subway.stops[0].name)
  assert.equal(subwayScene(crowded, 1100).start.name, '2 parts changed')
})

test('a map with no lines still says what changed', async () => {
  const report = { ...saved('one-line'), subway: { title: 'Quiet change', parts: [{ ...part('Tidy up'), reached: false }], stops: [], others: [], dropped: 0 } }
  const html = await renderComponent('/src/App.jsx', 'Report', { report, initialView: 'subway' })
  assert.match(html, /no line to something people do was found/)
  assert.doesNotMatch(html, /What if it breaks/)
})

test('the subway view is offered only when it can be shown', async () => {
  const { subway, ...plain } = saved('one-line')
  assert.ok(subway)
  assert.doesNotMatch(await renderComponent('/src/App.jsx', 'Report', { report: plain }), />Subway</)
  const html = await renderComponent('/src/App.jsx', 'Report', { report: { ...plain, subway_available: true }, initialView: 'subway' })
  assert.match(html, />Draw the subway map</)
  assert.match(html, /counts toward your Claude plan/)
})

test('no line leaves the circle with a tiny step', () => {
  for (const map of maps()) for (const width of [760, 1100]) {
    for (const track of subwayScene(map, width).tracks.filter((item) => item.step === 0)) {
      const [first, last] = [points(track.d)[0], points(track.d).at(-1)]
      const step = Math.abs(first[1] - last[1])
      assert.ok(step < 1 || step > 24, `${map.title} at ${width}: ${track.id} steps ${step}`)
    }
  }
})
