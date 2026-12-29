import { useEffect, useRef, useState } from 'react'
import { SourceLocation } from './SourceEvidence.jsx'
import { endingsOf, everyStep, lineThrough, subwayScene, trainPath } from './subwayScene.js'
import { rankedTests, runFirstReason, WHOLE_CHANGE } from './testMap.js'
import { hasSeenTutorial, rememberTutorial, tutorialSteps } from './tutorial.js'

const ICONS = {
  start: 'M14.5 6.5a4 4 0 0 0-5.3 5.2L3.500 17.400a2.200 2.200 0 0 0 3.100 3.100l5.700-5.700a4 4 0 0 0 5.200-5.300l-2.600 2.600-2.600-.5-.5-2.600z',
  more: 'M6 12h.01M12 12h.01M18 12h.01',
  person: 'M8 8a4 4 0 1 0 8 0a4 4 0 1 0-8 0M5 20.500c0-4 3-6 7-6s7 2 7 6',
  key: 'M4 15.500a4 4 0 1 0 8 0a4 4 0 1 0-8 0m7-3 8-8M16 7.500l3 3',
  lock: 'M5 11h14v9.500H5zM8 11V8a4 4 0 0 1 8 0v3M12 15v2',
  mail: 'M3 5.500h18v13H3zM3.500 7l8.500 6.500L20.500 7',
  link: 'M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.700-5.700l-1.300 1.300M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.700 5.700l1.300-1.300',
  list: 'M9 6.500h11M9 12h11M9 17.500h11M4.500 6.500h.01M4.500 12h.01M4.500 17.500h.01',
  edit: 'm4 20 1-4.500L16.500 4l3.500 3.500L8.500 19z',
  trash: 'M4 6.500h16M9 6.500V4h6v2.500M6.500 6.500 7.500 20h9l1-13.500',
  shield: 'M12 3.500 5 6v6c0 4.500 3 7.500 7 8.500 4-1 7-4 7-8.500V6z',
  page: 'M6 3.500h8l4 4v13H6zM9 12h6M9 16h6',
  cart: 'M3 4h2.500l2.200 11h9.800l2-8H6.500M9 19.500h.01M16 19.500h.01',
  calendar: 'M4 6h16v14H4zM4 10.500h16M8.500 3.500V6M15.500 3.500V6',
  chart: 'M4 4v16h16M8.500 16v-4M12.500 16V8M16.500 16v-6',
  music: 'M6 17.500a2.500 2.500 0 1 0 5 0a2.500 2.500 0 1 0-5 0M11 17.500V5l7-1.500V15M13 15a2.500 2.500 0 1 0 5 0a2.500 2.500 0 1 0-5 0',
  download: 'M12 4v11M7.500 11l4.500 4.500 4.500-4.500M4.500 20h15',
  send: 'M20.500 3.500 3.500 10.500l6.500 3 3 6.500zM10 13.500l4-4',
  gear: 'M8 12a4 4 0 1 0 8 0a4 4 0 1 0-8 0M12 3v3M12 18v3M3 12h3M18 12h3M5.600 5.600l2.100 2.100M16.300 16.300l2.100 2.100M18.400 5.600l-2.100 2.100M7.700 16.300l-2.100 2.100',
  bell: 'M6 17V11a6 6 0 0 1 12 0v6l1.500 1.500h-15zM10 21h4',
}

const fileName = (path) => path.split('/').slice(-2).join('/')
// A line break after the hyphen of "sign-in" makes a short name hard to read.
const unbroken = (text) => text.replaceAll('-', '\u2011')

function CodeLink({ report, item }) {
  return <span className="subway-file"><SourceLocation report={report} source="target" path={item.path} start={item.line}>{fileName(item.path)}, line {item.line}</SourceLocation></span>
}

function ItemList({ items, report }) {
  return <ul>{items.map((item) => (
    <li key={`${item.path}:${item.line}:${item.name}`}><strong>{item.name}</strong> {item.did || item.say} {item.leads_to && `It also leads to “${item.leads_to}”. `}<CodeLink report={report} item={item} /></li>
  ))}</ul>
}

function Panel({ subway, scene, selected, broken, report, pointed, onShowTests }) {
  const stop = scene.stops.find((item) => item.id === selected)
  if (stop) return <>
    <h3>{stop.name}</h3>
    {stop.changed && stop.did && <p>This part changed too. {stop.did}</p>}
    {stop.more ? <ItemList items={stop.more} report={report} /> : <ol>{everyStep(scene.stops, stop.id).map((item) => (
      <li key={item.id} style={{ borderColor: item.color }}><strong>{item.name}</strong> {item.say}
        {item.code && <code>{item.code}</code>} <CodeLink report={report} item={item} /></li>
    ))}</ol>}
  </>
  const endings = endingsOf(scene.stops)
  if (broken) return <>
    <h3>{endings.length} {endings.length === 1 ? 'thing' : 'things'} could stop working</h3>
    <p>{endings.map((item) => item.name).join(', ')}.</p>
  </>
  const apart = subway.parts.filter((part) => !part.reached)
  const tests = rankedTests(report, WHOLE_CHANGE)
  const [first] = tests
  const reason = runFirstReason(tests, WHOLE_CHANGE, report.pull_request ? 'pull request' : 'comparison')
  return <>
    <h3>What changed</h3>
    <ItemList items={subway.parts.filter((part) => part.reached)} report={report} />
    {apart.length > 0 && <><h4>Changed, but no line to something people do was found</h4><ItemList items={apart} report={report} /></>}
    {subway.others?.length > 0 && <><h4>Other code that uses the change</h4><ItemList items={subway.others} report={report} /></>}
    {first && <p className={pointed ? 'is-pointed' : undefined}>Test to run first: <code>{first.path}</code> <button type="button" className="subway-tests" onClick={onShowTests}>See the tests</button><span className="subway-reason">{reason.text}</span></p>}
  </>
}

function Tutorial({ steps, at, onNext, onClose }) {
  const step = steps[at]
  const last = at === steps.length - 1
  return (
    <section className="subway-tutorial" aria-label="Tutorial">
      <p aria-live="polite"><small>{at + 1} of {steps.length}</small> {step.text}</p>
      {!last && <button type="button" className="subway-skip" onClick={onClose}>Skip</button>}
      <button type="button" onClick={onNext}>{last ? 'Done' : step.doIt ? 'Show me' : 'Next'}</button>
    </section>
  )
}

export function SubwayMap({ subway, report, onShowTests }) {
  const box = useRef(null)
  const whole = useRef(null)
  const [width, setWidth] = useState(1100)
  const [selected, setSelected] = useState(null)
  const [broken, setBroken] = useState(false)
  const steps = tutorialSteps(Boolean(report.test_suggestions?.length))
  const [at, setAt] = useState(() => (hasSeenTutorial() ? null : 0))
  useEffect(() => {
    const watcher = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)))
    watcher.observe(box.current)
    return () => watcher.disconnect()
  }, [])
  const scene = subwayScene(subway, width)
  const lit = scene.stops.some((stop) => stop.id === selected) ? lineThrough(scene.stops, selected) : null
  const dim = (id) => (lit && !lit.has(id) ? ' is-dim' : '')
  const now = scene.stops.length > 0 ? steps[at]?.id : undefined
  const pointed = (...ids) => (ids.includes(now) ? ' is-pointed' : '')
  const goTo = (next) => {
    if (next >= steps.length) { rememberTutorial(); setAt(null); return }
    const { id } = steps[next]
    if (id !== 'why') setSelected(null)
    setBroken(id === 'could')
    setAt(next)
  }
  const choose = (id) => {
    if (now === 'pick' && scene.stops.some((stop) => stop.id === id && stop.end)) goTo(at + 1)
    setSelected(selected === id ? null : id)
  }
  const next = () => (now === 'pick' ? choose(endingsOf(scene.stops)[0].id) : goTo(at + 1))
  const pressBreak = () => {
    if (now === 'break') { goTo(at + 1); return }
    setBroken(!broken)
    setSelected(null)
  }
  useEffect(() => {
    if (at > 0) whole.current.querySelector('.is-pointed')?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  }, [at])
  // Lines share their first stretch, so the lit ones are drawn last.
  const tracks = [...scene.tracks].sort((a, b) => Number(!dim(a.id)) - Number(!dim(b.id)))
  return (
    <div ref={whole} className={`subway${scene.small ? ' is-small' : ''}${broken ? ' is-broken' : ''}`}
      onKeyDown={(event) => { if (event.key === 'Escape') setSelected(null) }}>
      <div className="subway-top">
        <div>
          <h3 className="subway-title">{subway.title}</h3>
          {scene.stops.length > 0 && <p>Follow a color from the change to something people do. {scene.visible.some((stop) => stop.changed && !stop.end) ? 'Filled dots changed too. ' : ''}Pick any stop.</p>}
        </div>
        {scene.stops.length > 0 && <div className="subway-actions">
          {!now && <button type="button" className="subway-how" onClick={() => goTo(0)}>How to read this</button>}
          <button type="button" className={`subway-break${pointed('break')}`} aria-pressed={broken} onClick={pressBreak}>{broken ? 'Put it back' : 'What if it breaks?'}</button>
        </div>}
      </div>
      {now && <Tutorial steps={steps} at={at} onNext={next} onClose={() => goTo(steps.length)} />}
      <div className="subway-map" ref={box} style={{ height: scene.height }} role="group" aria-label="Subway map">
        <svg aria-hidden="true">
          {tracks.map((track) => <path key={track.id} className={`subway-track${dim(track.id)}`} d={track.d}
            style={{ '--line': track.color, '--step': track.step }} />)}
          {scene.stem && <path className="subway-track" d={scene.stem} style={{ '--line': scene.stemColor, '--step': 1 }} />}
          {lit && !broken && <circle key={selected} className="subway-train" r={scene.small ? 9 : 12}
            style={{ offsetPath: `path("${trainPath(scene, selected)}")` }} />}
        </svg>
        <button type="button" className={`subway-stop is-start${pointed('start')}`} aria-pressed={selected === 'start'} onClick={() => choose('start')}
          style={{ left: scene.start.x, top: scene.start.y }}>
          <span className="subway-dot"><svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS.start} /></svg></span>
          <span className="subway-name">{unbroken(scene.start.name)}{scene.start.changed && <small>changed</small>}</span>
        </button>
        {scene.visible.map((stop) => (
          <button key={stop.id} type="button" aria-pressed={selected === stop.id} onClick={() => choose(stop.id)}
            className={`subway-stop${stop.end ? ' is-end' : ''}${stop.changed ? ' is-changed' : ''}${dim(stop.id)}${stop.end ? pointed('pick', 'could') : ''}`}
            style={{ left: stop.x, top: stop.y, '--line': stop.color, '--step': stop.end ? 3 : 1 }}>
            <span className="subway-dot">{stop.end && <svg viewBox="0 0 24 24" aria-hidden="true"><path d={ICONS[stop.icon] || ICONS.page} /></svg>}</span>
            <span className="subway-name" style={{ maxWidth: stop.nameWidth }}>{unbroken(stop.name)}{stop.end && stop.changed && <small>changed too</small>}</span>
          </button>
        ))}
      </div>
      <section className={`subway-panel${pointed('why')}`} aria-live="polite">
        <Panel subway={subway} scene={scene} selected={selected} broken={broken} report={report} pointed={now === 'test'} onShowTests={onShowTests} />
      </section>
      <p className="subway-note">An AI found and named the stops. ImpactLens checked that each connection is in the code. {subway.dropped > 0 && 'It left out some that it could not confirm, so a line may stop early. '}The AI can miss a stop or choose a wrong name, and a stop could be affected, not proven broken.</p>
    </div>
  )
}

export default function SubwayView({ map, loading, error, report, onDraw, onShowTests }) {
  if (map) return <SubwayMap subway={map} report={report} onShowTests={onShowTests} />
  return (
    <div className="subway-empty">
      <h3>See this change as a subway map</h3>
      <p>Claude Code on this computer reads the change and names each stop in everyday words. ImpactLens checks every connection. It takes one to three minutes and counts toward your Claude plan.</p>
      <button type="button" disabled={loading} onClick={onDraw}>{loading ? 'Drawing the map…' : 'Draw the subway map'}</button>
      {loading && <p role="status">Reading the code. You can look at the other views while you wait.</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  )
}
