import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { arrowPoints, besideCard, bringIntoView, connectedTo, edgePath, fitView, frameHeight, nameLength, shortName, zoomAt } from './mapScene.js'

const START = { width: 940, height: 470 }
const DRAG_DISTANCE = 4
const PAN_STEP = 60
const READABLE = 0.65
const MANY_LINES = 40

function nodeClass(node, { selected, dim }) {
  return [
    'map-box', `is-${node.kind}`, node.connection && `is-${node.connection}`, node.edited && 'is-edited', node.changed && 'is-changed',
    node.rank === 1 && 'is-first', node.lines && 'is-name-only', selected && 'is-selected', dim && 'is-dim',
  ].filter(Boolean).join(' ')
}

function NodeContent({ node }) {
  if (node.kind === 'more') return node.name
  if (node.lines) return <>
    <span className="ring-rank">{node.rank}</span>
    {node.lines.map((line) => <code key={line}>{line}</code>)}
  </>
  return <>
    {node.kind === 'change' && <span className="map-box-label">{node.label}</span>}
    {node.rank && <span className="ring-rank">{node.rank}</span>}
    <code className={node.kind !== 'change' && node.name.length > 20 ? 'is-long' : undefined}>{shortName(node.name, nameLength(node))}</code>
    <span className="map-box-detail">{node.route ? <strong>{node.route}</strong> : node.detail}</span>
  </>
}

function Zone({ zone }) {
  const className = `zone ${zone.file ? 'is-file' : `tone-${zone.tone}`} is-${zone.key.split(':')[0]}`
  return zone.shape === 'ellipse'
    ? <ellipse rx={zone.rx} ry={zone.ry} className={className} />
    : <rect x={zone.left} y={zone.top} width={zone.right - zone.left} height={zone.bottom - zone.top} rx={zone.file ? 10 : 16} className={className} />
}

/** Draws a scene that can be dragged, zoomed, and explored one box at a time. */
export default function MapCanvas({ scene, sceneKey, selectedKey, openAt, onSelect, controls, options, children, tall }) {
  const panel = useRef(null)
  const frame = useRef(null)
  const size = useRef(START)
  const drag = useRef(null)
  const moved = useRef(false)
  const [view, setView] = useState(() => fitView(scene, START.width, START.height, READABLE))
  const [dragging, setDragging] = useState(false)
  const [hovered, setHovered] = useState(null)
  const [cardOnLeft, setCardOnLeft] = useState(false)
  const drawn = useRef(null)
  const nodes = useMemo(() => new Map(scene.nodes.map((node) => [node.key, node])), [scene])
  const current = useRef(null)
  current.current = { scene, openAt }

  function open() {
    moved.current = false
    const { width, height } = size.current
    showCard(fitView(current.current.scene, width, height, READABLE))
  }
  function showCard(from) {
    const { width, height } = size.current
    const node = current.current.scene.nodes.find((item) => item.key === current.current.openAt)
    const card = frame.current?.querySelector('.map-card')
    if (!node || !card) { setView(from); return }
    const placed = besideCard(from, node, card.offsetWidth, width, height)
    setCardOnLeft(placed.onLeft)
    setView(placed.view)
  }
  function fit() {
    moved.current = true
    setView(fitView(current.current.scene, size.current.width, size.current.height))
  }
  function zoom(factor, point = { x: size.current.width / 2, y: size.current.height / 2 }) {
    moved.current = true
    setView((before) => zoomAt(before, factor, point))
  }
  function pan(x, y) {
    moved.current = true
    setView((before) => ({ ...before, x: before.x + x, y: before.y + y }))
  }

  useLayoutEffect(() => {
    if (frame.current) size.current = { width: frame.current.clientWidth, height: frame.current.clientHeight }
    const sameMap = drawn.current === `${sceneKey} ${tall}`
    drawn.current = `${sceneKey} ${tall}`
    if (sameMap) { showCard(view); return }
    setHovered(null)
    open()
  }, [sceneKey, tall, openAt])
  useEffect(() => { if (openAt) frame.current?.querySelector('.map-card')?.scrollIntoView({ block: 'nearest' }) }, [openAt])
  useEffect(() => { if (tall) panel.current?.scrollIntoView({ block: 'start' }) }, [tall])

  useEffect(() => {
    const element = frame.current
    if (!element) return undefined
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      size.current = { width: element.clientWidth, height: element.clientHeight }
      if (!moved.current) open()
    })
    observer?.observe(element)
    // React attaches wheel listeners as passive, which cannot stop the browser's own page zoom.
    function wheel(event) {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      const box = element.getBoundingClientRect()
      zoom(Math.exp(-Math.max(-60, Math.min(60, event.deltaY)) * 0.008), { x: event.clientX - box.left, y: event.clientY - box.top })
    }
    element.addEventListener('wheel', wheel, { passive: false })
    return () => { observer?.disconnect(); element.removeEventListener('wheel', wheel) }
  }, [])

  function startDrag(event) {
    panel.current.querySelector('.map-menu').open = false
    if (event.button !== 0 || event.target.closest('.map-card')) return
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, active: false }
  }
  function moveDrag(event) {
    const state = drag.current
    if (!state || state.id !== event.pointerId) return
    const x = event.clientX - state.x
    const y = event.clientY - state.y
    if (!state.active) {
      if (Math.hypot(x, y) < DRAG_DISTANCE) return
      state.active = true
      setDragging(true)
      frame.current.setPointerCapture(event.pointerId)
    }
    state.x = event.clientX
    state.y = event.clientY
    pan(x, y)
  }
  function endDrag() {
    if (drag.current?.active) {
      setDragging(false)
      // The browser sends a click after a drag; it must not select the box under the pointer.
      const stop = (event) => { event.stopPropagation(); event.preventDefault() }
      frame.current.addEventListener('click', stop, { capture: true, once: true })
      setTimeout(() => frame.current?.removeEventListener('click', stop, { capture: true }), 0)
    }
    drag.current = null
  }
  function key(event) {
    if (event.target !== frame.current) return
    const actions = {
      ArrowLeft: () => pan(PAN_STEP, 0), ArrowRight: () => pan(-PAN_STEP, 0), ArrowUp: () => pan(0, PAN_STEP), ArrowDown: () => pan(0, -PAN_STEP),
      '+': () => zoom(1.25), '=': () => zoom(1.25), '-': () => zoom(0.8), 0: fit,
    }
    if (!actions[event.key] || event.ctrlKey || event.metaKey || event.altKey) return
    event.preventDefault()
    actions[event.key]()
  }
  function reveal(node) {
    moved.current = true
    setView((before) => bringIntoView(before, node, { right: size.current.width, height: size.current.height }))
  }

  const focus = useMemo(() => (hovered && nodes.has(hovered) ? connectedTo(scene, hovered) : null), [scene, nodes, hovered])
  const path = useMemo(() => (selectedKey && nodes.has(selectedKey) ? connectedTo(scene, selectedKey).edges : new Set()), [scene, nodes, selectedKey])

  return (
    <div className="map-canvas-panel" ref={panel}>
      <div className="map-bar">
        {controls}
        <div className="map-buttons">
          <button type="button" aria-label="Zoom out" onClick={() => zoom(0.8)}>-</button>
          <button type="button" aria-label="Zoom in" onClick={() => zoom(1.25)}>+</button>
          <button type="button" onClick={fit}>Fit</button>
          <details className="map-menu"><summary>Options</summary><div>{options}</div></details>
        </div>
      </div>
      <div className={`map-frame ${dragging ? 'is-dragging' : ''} ${tall ? 'is-tall' : ''} ${cardOnLeft ? 'has-card-left' : ''}`} ref={frame} tabIndex={0} role="group" style={{ height: tall ? undefined : frameHeight(scene) }}
        aria-label="Map. Use the arrow keys to move, plus and minus to zoom, and 0 to fit."
        onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag} onKeyDown={key}>
        <div className="map-world" key={sceneKey} style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}>
          <svg width="1" height="1" aria-hidden="true" className={scene.edges.length > MANY_LINES && !focus ? 'is-busy' : undefined}>
            {scene.zones.filter((zone) => zone.key === 'far').map((zone) => <Zone key={zone.key} zone={zone} />)}
            {(scene.ripples || []).map((ring) => <ellipse key={ring.rx} rx={ring.rx} ry={ring.ry} className="ripple" />)}
            {scene.zones.filter((zone) => zone.key !== 'far').map((zone) => <Zone key={zone.key} zone={zone} />)}
            {[...scene.edges].sort((left, right) => path.has(left.key) - path.has(right.key)).map((edge) => {
              const state = `is-${edge.kind} ${edge.former ? 'is-former' : ''} ${path.has(edge.key) ? 'is-selected' : ''} ${focus && !focus.edges.has(edge.key) ? 'is-dim' : ''}`
              return <g key={edge.key}>
                <path d={edgePath(scene, nodes.get(edge.from), nodes.get(edge.to), edge.route)} className={`ring-edge ${state}`} />
                {scene.arrows && edge.route && <polygon points={arrowPoints(edge)} className={`edge-arrow ${state}`} />}
              </g>
            })}
          </svg>
          {scene.zones.map((zone) => <span key={zone.key} className={`zone-label ${zone.file ? 'is-file' : `tone-${zone.tone}`}`} style={{ left: zone.labelX, top: zone.labelY }}>{zone.file ? shortName(zone.label, 32) : zone.label}</span>)}
          {scene.nodes.map((node) => {
            const props = {
              className: nodeClass(node, { selected: node.key === selectedKey, dim: focus && !focus.nodes.has(node.key) }),
              style: { left: node.x - node.width / 2, top: node.y - node.height / 2, width: node.width, height: node.height },
              title: node.title,
              onPointerEnter: () => { if (!drag.current) setHovered(node.key) },
              onPointerLeave: () => setHovered(null),
            }
            return <button type="button" key={node.key} {...props} aria-pressed={node.kind === 'more' || node.kind === 'change' ? undefined : node.key === selectedKey}
                aria-label={node.kind === 'test' ? `Rank ${node.rank}: ${node.title}, ${node.detail}` : node.kind === 'change' ? `${node.label}: ${node.title}. Show what changed` : undefined}
                onFocus={(event) => { if (event.target.matches(':focus-visible')) reveal(node) }}
                onClick={() => onSelect(node)}><NodeContent node={node} /></button>
          })}
        </div>
        {children}
      </div>
    </div>
  )
}
