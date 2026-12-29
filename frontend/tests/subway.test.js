import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { renderComponent } from './renderComponent.js'
import { endingsOf, everyStep, foldEndings, lineThrough, routeTo, subwayScene, trainPath } from '../src/subwayScene.js'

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

/** The shape of mealie #9371: a long line that splits twice, with stops close together. */
const spread = {
  title: 'Splits twice', parts: [part('One'), part('Two')],
  stops: [stop('a', null), stop('b', 'a'), stop('c', 'b'), stop('d', 'c'), stop('d1', 'd', true), stop('c1', 'c', true),
    stop('e', 'b'), stop('e1', 'e', true), stop('f', 'e'), stop('f1', 'f', true)],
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

test('no label covers a line', () => {
  for (const map of [spread, ...maps()]) for (const width of [760, 900, 1100, 1216]) {
    const scene = subwayScene(map, width)
    for (const stop of scene.visible.filter((item) => !item.end)) {
      const half = (stop.nameWidth ?? 150) / 2
      for (const track of scene.tracks) {
        const covered = points(track.d).some(([x, y]) => Math.abs(x - stop.x) < half + 7 && y > stop.y + 25 && y < stop.y + 60)
        assert.ok(!covered, `${map.title} at ${width}: ${stop.name} covers a line`)
      }
    }
  }
})

test('a line everything shares is dark, and its branches differ in color', () => {
  const colors = Object.fromEntries(subwayScene(spread, 1100).stops.map((item) => [item.id, item.color]))
  assert.equal(colors.a, colors.b)
  assert.notEqual(colors.b, colors.c)
  assert.notEqual(colors.c, colors.e)
  assert.equal(colors.c, colors.d1)
  const scene = subwayScene(spread, 1100)
  const [from, to] = [points(scene.stem)[0], points(scene.stem).at(-1)]
  const next = scene.stops.find((item) => item.id === 'c')
  assert.ok(from[0] < to[0] && to[0] < next.x, 'the dark part ends before the branches')
  const straight = subwayScene({ ...spread, stops: spread.stops.slice(0, 2) }, 1100).stops
  assert.notEqual(straight[0].color, colors.a)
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

test('every icon the AI can choose has a picture', () => {
  const listed = readFileSync(new URL('../../impactlens/subway_ai.py', import.meta.url), 'utf8').match(/ICONS = \[([^\]]*)\]/)[1]
  const drawn = readFileSync(new URL('../src/SubwayView.jsx', import.meta.url), 'utf8')
  for (const [, icon] of listed.matchAll(/"(\w+)"/g)) assert.ok(drawn.includes(`  ${icon}: '`), icon)
})

test('a map with no lines still says what changed', async () => {
  const report = { ...saved('one-line'), subway: { title: 'Quiet change', parts: [{ ...part('Tidy up'), reached: false }], stops: [], others: [], dropped: 0 } }
  const html = await renderComponent('/src/App.jsx', 'Report', { report, initialView: 'subway' })
  assert.match(html, /no line to something people do was found/)
  assert.doesNotMatch(html, /What if it breaks/)
  assert.doesNotMatch(html, /Pick any stop/)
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

test('the map says when connections were left out', async () => {
  const report = saved('one-line')
  const show = (dropped) => renderComponent('/src/App.jsx', 'Report', { report: { ...report, subway: { ...report.subway, dropped } }, initialView: 'subway' })
  assert.match(await show(2), /a line may stop early/)
  assert.doesNotMatch(await show(0), /a line may stop early/)
})

const chain = (names, from = null) => names.map((id, index) => (
  { id, from: index ? names[index - 1] : from, name: `Stop ${id}`, say: 'It runs.', changed: false, end: false }))
const long = { title: 'A long way', parts: [{}, {}], stops: [
  ...chain(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j']), ...chain(['k', 'l'], 'j'), ...chain(['m'], 'j'), ...chain(['n', 'o', 'p'])] }
long.stops.forEach((item) => { item.changed = item.from === null; item.end = !long.stops.some((other) => other.from === item.id) })

test('every name on a long map has room, and no step is lost', () => {
  for (const width of [760, 900, 1100, 1216]) {
    const scene = subwayScene(long, width)
    assert.equal(scene.small, width === 760)
    const names = scene.visible.filter((item) => !item.end)
    for (const stop of names) {
      assert.ok(stop.nameWidth >= 70, `${stop.name} at ${width} has ${stop.nameWidth}`)
      for (const other of names.filter((item) => item.id !== stop.id && Math.abs(item.y - stop.y) < 40)) {
        assert.ok(Math.abs(other.x - stop.x) >= (stop.nameWidth + other.nameWidth) / 2, `${stop.name} and ${other.name} overlap at ${width}`)
      }
    }
    assert.deepEqual(everyStep(scene.stops, 'l').map((item) => item.id), ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l'])
  }
})

test('a short map keeps every step, and one that cannot fit shows only its endings', () => {
  assert.equal(subwayScene(spread, 1100).stops.length, spread.stops.length)
  const names = Array.from({ length: 12 }, (_, index) => `s${index}`)
  const branching = { title: 'Branches everywhere', parts: [{}, {}], stops: names.flatMap((id, index) => [
    { id, from: index ? names[index - 1] : null, name: id, end: index === 11 }, ...(index < 11 ? [{ id: `${id}-end`, from: id, name: id, end: true }] : [])]) }
  const scene = subwayScene(branching, 1100)
  assert.ok(scene.small)
  assert.ok(scene.visible.every((item) => item.end))
})

test('the lowest name on a narrow column stays inside the map', () => {
  const map = { ...long, stops: long.stops.map((item) => ({ ...item, name: 'Collect everybody waiting downstairs' })) }
  for (const width of [900, 1100]) {
    const scene = subwayScene(map, width)
    const lowest = scene.visible.filter((item) => !item.end).reduce((a, b) => (b.y > a.y ? b : a))
    assert.ok(lowest.nameWidth < 120, 'each long word needs a row of its own')
    assert.ok(scene.height >= lowest.y + 22 + 4 * 19.2, `four rows end below the map at ${width}`)
  }
})

test('the map says why the first test comes first', async () => {
  const panel = async (id) => (await renderComponent('/src/App.jsx', 'Report', { report: saved(id), initialView: 'subway' })).split('Test to run first:')[1]
  assert.match(await panel('shopping-list'), /First because this pull request also edits it\. No call to the changed code was found/)
  const called = await panel('one-line')
  assert.match(called, /It calls the changed code directly\./)
  assert.doesNotMatch(called, /also edits it/)
})
