import { useEffect, useMemo, useRef, useState } from 'react'
import { ChangedLines, FunctionAbout, FunctionRoutes } from './FunctionDetails.jsx'
import { findChange, findLocation, findLocations } from './functionFacts.js'
import MapCanvas from './MapCanvas.jsx'
import { focusedStart, overviewScene, ringScene, sceneToSvg, STEP_LIMIT, stepsScene } from './mapScene.js'
import { TestCommand } from './ReviewBrief.jsx'
import { CallStep, SourceLocation } from './SourceEvidence.jsx'
import { connectionEvidence, symbolLabel } from './connections.js'
import { shortCommit } from './pullRequest.js'
import {
  changeTargets, connectionLabel, defaultSelection, folderName, rankedTests, runFirstReason, selectionLabel, shortLabel,
  WHOLE_CHANGE,
} from './testMap.js'

function versionName(report, source) {
  if (report.pull_request) return source === 'base' ? 'merge base, before this pull request' : 'pull request head'
  return source === 'base' ? 'older version' : 'newer version'
}

function changeTypeLabel(type) {
  return ({ added: 'Added', deleted: 'Deleted', renamed: 'Moved' })[type] || 'Changed'
}

function TargetButton({ item, count, selected, onSelect }) {
  const isFile = item.kind === 'file'
  const change = isFile ? '' : [item.changeType !== 'changed' && changeTypeLabel(item.changeType).toLowerCase(), item.size].filter(Boolean).join(' · ')
  return (
    <button type="button" className={`target-button is-${item.kind}`} aria-pressed={selected} title={isFile ? item.path : item.id}
      onClick={() => onSelect(item)}>
      <span className="target-name">
        <code>{isFile ? item.name : `${item.name}()`}</code>
        {isFile && folderName(item.path) && <span className="target-folder">{folderName(item.path)}</span>}
        {change && <span className="target-change">{change}</span>}
      </span>
      <span className="target-count"><span aria-hidden="true">{count}</span><span className="visually-hidden">{count === 1 ? '1 test file' : `${count} test files`}</span></span>
    </button>
  )
}

function TargetPicker({ targets, whole, selection, counts, onSelect }) {
  const [filter, setFilter] = useState('')
  const list = useRef(null)
  const total = targets.reduce((sum, target) => sum + target.functions.length, 0)
  const query = filter.trim().toLowerCase()
  const visible = targets
    .map((target) => ({ ...target, functions: target.functions.filter((item) => !query || item.id.toLowerCase().includes(query)) }))
    .filter((target) => !query || target.path.toLowerCase().includes(query) || target.functions.length)
  useEffect(() => {
    const button = list.current?.querySelector('[aria-pressed="true"]')
    if (button) list.current.scrollTop = Math.max(0, button.offsetTop - list.current.clientHeight / 2)
  }, [])
  return (
    <section className="target-picker" aria-label="Changed code">
      <h3>Changed code</h3>
      <p className="target-summary"><span>{targets.length} {targets.length === 1 ? 'file' : 'files'}, {total} {total === 1 ? 'function' : 'functions'}</span><span aria-hidden="true">Tests</span></p>
      {targets.length > 1 && <button type="button" className="target-button is-whole" aria-pressed={selection.key === whole.key} onClick={() => onSelect(whole)}>
        <span className="target-name">{whole.title}</span>
        <span className="target-count"><span aria-hidden="true">{counts.get(whole.key)}</span><span className="visually-hidden">{`${counts.get(whole.key)} test files`}</span></span>
      </button>}
      {total > 8 && <>
        <label htmlFor="target-filter" className="visually-hidden">Filter changed code</label>
        <input id="target-filter" type="search" placeholder="Filter files and functions" value={filter}
          onChange={(event) => setFilter(event.target.value)} />
      </>}
      <ul className="target-list" ref={list}>
        {visible.map((target) => (
          <li key={target.key}>
            <TargetButton item={target} count={counts.get(target.key) || 0} selected={target.key === selection.key} onSelect={onSelect} />
            {target.functions.length > 0 && <ul>
              {target.functions.map((item) => <li key={item.key}>
                <TargetButton item={item} count={counts.get(item.key) || 0} selected={item.key === selection.key} onSelect={onSelect} />
              </li>)}
            </ul>}
          </li>
        ))}
        {!visible.length && <li className="target-empty">Nothing matches this filter.</li>}
      </ul>
    </section>
  )
}

function saveImage(scene, title) {
  const svg = new Blob([sceneToSvg(scene, title)], { type: 'image/svg+xml' })
  const name = `impactlens-${title}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80)
  function download(blob, extension) {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = `${name}.${extension}`
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }
  const image = new Image()
  const source = URL.createObjectURL(svg)
  image.onload = () => {
    // Browsers limit canvas size, so a very large map is saved at a lower resolution.
    const scale = Math.min(2, 8000 / Math.max(image.width, image.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(image.width * scale)
    canvas.height = Math.round(image.height * scale)
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height)
    URL.revokeObjectURL(source)
    canvas.toBlob((blob) => (blob ? download(blob, 'png') : download(svg, 'svg')))
  }
  image.onerror = () => { URL.revokeObjectURL(source); download(svg, 'svg') }
  image.src = source
}

/** The lines that changed in the selected function, or the changed functions of the selected file. */
function ChangePanel({ report, selection, onSelect }) {
  if (selection.kind === 'function') {
    const change = findChange(report, selection.source, selection.id)
    return <div className="change-panel" id="change-panel">
      <p><SourceLocation report={report} source={selection.source} path={change.path} start={change.line_start} end={change.line_end}>{change.path}:{change.line_start}</SourceLocation></p>
      <ChangedLines report={report} change={change} />
    </div>
  }
  return <div className="change-panel" id="change-panel">
    {selection.functions.length
      ? <><p>Select a function to see its changed lines. Changes outside functions are not listed.</p>
        <ul className="change-list">{selection.functions.map((item) => <li key={item.key}>
          <button type="button" onClick={() => onSelect(item)}><code>{item.name}()</code> <span>{[changeTypeLabel(item.changeType), item.size].filter(Boolean).join(' · ')}</span></button>
        </li>)}</ul></>
      : <p>This file changed only outside functions, for example in its imports, constants, or class fields. Those lines are not shown here.</p>}
  </div>
}

/** What a clicked box is and the source lines that lead to it, without leaving the map. */
function BoxCard({ report, selection, node, scene, onClose, onEvidence }) {
  const incoming = node.kind === 'code' ? scene.edges.filter((edge) => edge.to === node.key) : []
  const location = node.kind === 'code' && findLocation(report, node.source, node.symbol)
  const calls = incoming.filter((edge) => edge.kind === 'call' && edge.callee)
  const definitions = node.kind === 'code' && !location ? findLocations(report, node.source, node.symbol) : []
  const change = node.changed && findChange(report, node.source, node.symbol)
  return (
    <section className={`map-card ${change ? 'is-wide' : ''}`} aria-label="Selected box">
      <button type="button" className="map-card-close" onClick={onClose}>Close</button>
      <h4><code>{node.name}</code></h4>
      <p>{location
        ? <SourceLocation report={report} source={node.source} path={location.path} start={location.line_start} end={location.line_end}>{location.path}:{location.line_start}</SourceLocation>
        : node.kind === 'code' && node.symbol === node.title && !node.title.includes('::')
          ? <SourceLocation report={report} source={node.source} path={node.title} start={1}>{node.title}</SourceLocation>
          : node.title}</p>
      {location && <FunctionAbout report={report} source={node.source} id={node.symbol} />}
      {node.changed && <p>Changed in this {report.pull_request ? 'pull request' : 'comparison'}.</p>}
      {change && <ChangedLines report={report} change={change} />}
      {definitions.length > 1 && <p>Several definitions share this name: {definitions.map((item, index) => <span key={item.line_start}>{index > 0 && ', '}
        <SourceLocation report={report} source={node.source} path={item.path} start={item.line_start} end={item.line_end}>line {item.line_start}</SourceLocation></span>)}.</p>}
      {node.route && <FunctionRoutes report={report} source={node.source} id={node.symbol} />}
      {node.source === 'base' && <p>From the older version, before the deletion.</p>}
      {node.kind === 'test' && <>
        <p>{connectionLabel(node.item)}{node.item.edited ? ', edited in this change' : ''}</p>
        {node.item.call && <p>Nearest test: <code>{symbolLabel(node.item.call.chain.at(-1)).name}()</code></p>}
        <button type="button" className="map-card-more" onClick={onEvidence}>Show the evidence below</button>
      </>}
      {calls.length > 0 && <ol>{calls.slice(0, 3).map((edge) => (
        <CallStep key={edge.key} report={report} source={edge.source} step={connectionEvidence(report, edge.source, [edge.callee, edge.caller])[0]} />
      ))}</ol>}
      {calls.length > 3 && <p>{calls.length - 3} more connections lead to this box.</p>}
      {incoming.filter((edge) => edge.kind === 'import').slice(0, 3).map((edge) => (
        <p key={edge.key}>Loads <code>{edge.from === 'change' ? selection.path : scene.nodes.find((item) => item.key === edge.from).title}</code> {edge.from !== 'change' && edge.from.endsWith('conftest.py') ? 'through a pytest fixture' : 'through an import'}.</p>
      ))}
    </section>
  )
}

/** The code between the change and its tests, as a list for screens too small for the map. */
function CodeList({ report, selection, items, openKey }) {
  const scene = useMemo(() => stepsScene(report, selection, items), [report, selection, items])
  const code = scene.nodes.filter((node) => node.kind === 'code' && node.symbol.includes('::'))
  if (!code.length) return null
  return (
    <section className="code-list" aria-label="Code that uses the change">
      <h3>Code that uses it <span className="count">{code.length}</span></h3>
      <ul>{code.map((node) => {
        const edge = scene.edges.find((item) => item.to === node.key && item.callee)
        return <li key={node.key}><details open={node.key === openKey}>
          <summary><code>{node.name}</code> {node.route || node.detail}</summary>
          {edge && <ol><CallStep report={report} source={edge.source} step={connectionEvidence(report, edge.source, [edge.callee, edge.caller])[0]} /></ol>}
        </details></li>
      })}</ul>
      {scene.hidden > 0 && <p>{scene.hidden} more {scene.hidden === 1 ? 'is' : 'are'} listed under Report.</p>}
    </section>
  )
}

function ImportChain({ report, chain, source }) {
  return (
    <ol className="import-chain">
      {chain.map((path, index) => (
        <li key={`${path}-${index}`}>
          <span>{index === 0 ? 'Changed file'
            : chain[index - 1].endsWith('conftest.py') ? 'Uses a fixture from the file above (requested by name, or autouse)'
              : 'Imports the file above'}</span>
          <SourceLocation report={report} source={source} path={path} start={1}><code>{path}</code></SourceLocation>
        </li>
      ))}
    </ol>
  )
}

function TestEvidence({ report, item, selection }) {
  const changedFunctions = report.changed_symbols.filter((symbol) => symbol.path === item.path)
  return (
    <section className="test-evidence" aria-label="Evidence for the selected test file" tabIndex={-1}>
      <h3><code>{item.path}</code></h3>
      <p className="evidence-tags">
        {item.edited && <span className="tag tag-edited">Edited in this change</span>}
        <span className={`tag tag-${item.connection}`}>{connectionLabel(item)}</span>
      </p>
      {item.connection === 'call' && <CallEvidence report={report} item={item} />}
      {item.connection === 'import' && item.former && <ImportEvidenceFormer report={report} item={item} />}
      {item.connection === 'import' && !item.former && <>
        <p>Loads the changed file {item.imported.chain.some((path) => path.endsWith('conftest.py')) ? 'through imports and a pytest fixture' : item.distance > 1 ? `through ${item.distance} imports` : 'directly'}. No call to {selection.kind === 'function' ? <code>{selection.name}()</code> : 'the changed functions'} was found, so this link is possible, not confirmed.</p>
        <ImportChain report={report} chain={item.imported.chain} source={item.imported.source} />
      </>}
      {item.connection === 'self' && <p>This test file contains the selected change.</p>}
      {item.edited && changedFunctions.length > 0 && <details className="more-results">
        <summary>Show the {changedFunctions.length} edited {changedFunctions.length === 1 ? 'function' : 'functions'} in this file</summary>
        <ul className="plain-list">{changedFunctions.map((symbol) => <li key={symbol.id}><code>{symbol.qualname}</code> · {changeTypeLabel(symbol.change_type)}</li>)}</ul>
      </details>}
      <TestCommand key={item.path} paths={[item.path]} />
    </section>
  )
}

function ImportEvidenceFormer({ report, item }) {
  const { imported } = item
  const commit = report.resolved_commits?.[imported.source]
  return <>
    <p className="former-note"><strong>Former import.</strong> This {report.pull_request ? 'pull request' : 'change'} deletes or moves <code>{imported.changed}</code>. Before the change, <strong>{item.path}</strong> loaded it {imported.distance > 1 ? `through ${imported.distance} imports` : 'directly'}. If the test still imports it, the test file may now fail to load; check it.</p>
    <p className="evidence-commit">Source: {versionName(report, imported.source)}{commit && <> · commit <CommitLink report={report} commit={commit} /></>}</p>
    <ImportChain report={report} chain={imported.chain} source={imported.source} />
  </>
}

function CommitLink({ report, commit }) {
  const repository = report.pull_request?.repository || (report.repository_url || '').replace(/^https:\/\/github\.com\//, '')
  const code = <code title={commit}>{shortCommit(commit)}</code>
  return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository) && /^[0-9a-f]{40,64}$/.test(commit)
    ? <a href={`https://github.com/${repository}/commit/${commit}`} target="_blank" rel="noopener noreferrer">{code}</a>
    : code
}

function CallEvidence({ report, item }) {
  const { call } = item
  const steps = [...connectionEvidence(report, call.source, call.chain)].reverse()
  const commit = report.resolved_commits?.[call.source]
  const test = symbolLabel(call.chain.at(-1)).name
  const changed = symbolLabel(call.chain[0]).name
  const movedTo = item.former ? [...new Set(report.changed_symbols
    .filter((symbol) => symbol.change_type === 'added' && symbol.qualname === changed && symbol.path !== symbolLabel(call.chain[0]).file)
    .map((symbol) => symbol.path))] : []
  return <>
    {item.former
      ? <p className="former-note"><strong>Former connection.</strong> This {report.pull_request ? 'pull request' : 'change'} removes <code>{changed}()</code> from <code>{symbolLabel(call.chain[0]).file}</code>.{' '}
        {movedTo.length > 0 && <>It adds a function with the same name in <code>{movedTo.join(', ')}</code>, so it probably moved; ImpactLens does not yet follow moves. </>}
        Before the change, <code>{test}</code> reached it in {call.distance === 1 ? 'one call step' : `${call.distance} call steps`}. {movedTo.length ? 'Run the test to confirm it still finds the code.' : 'The test may now fail or need updating.'}</p>
      : <p><code>{test}</code> reaches <code>{changed}()</code> in {call.distance === 1 ? 'one call step' : `${call.distance} call steps`}. Each step below shows the line that makes the call.</p>}
    <p className="evidence-commit">Source: {versionName(report, call.source)}{commit && <> · commit <CommitLink report={report} commit={commit} /></>}</p>
    <ol className="call-evidence-list">{steps.map((step, index) => <CallStep key={index} report={report} source={call.source} step={step} />)}</ol>
  </>
}

function RankedList({ items, selected, onSelect, shown }) {
  return (
    <section className="ranked-tests" aria-label="Ranked test files">
      <h3>Test files to run <span className="count">{items.length}</span></h3>
      <p className="section-description">Edited files first, then calls, then imports. Nearest first.</p>
      <ol>
        {items.map((item) => (
          <li key={item.path}>
            <button type="button" aria-pressed={selected?.path === item.path} onClick={() => onSelect(item)}>
              <span className="ring-rank">{item.rank}</span>
              <code>{item.path}</code>
              <span className="ranked-kind">{shortLabel(item)}{!shown.has(item.path) ? ' · not on this map' : ''}</span>
            </button>
          </li>
        ))}
      </ol>
    </section>
  )
}

/** With `focus`, opens on that changed function and the code or test linked from the report. */
export default function TestMap({ report, focus }) {
  const changeName = report.pull_request ? 'pull request' : 'comparison'
  const whole = useMemo(() => ({ ...WHOLE_CHANGE, title: `Whole ${changeName}`, label: `the whole ${changeName}` }), [changeName])
  const targets = useMemo(() => changeTargets(report), [report])
  const counts = useMemo(() => new Map([whole, ...targets.flatMap((target) => [target, ...target.functions])]
    .map((item) => [item.key, rankedTests(report, item).length])), [report, targets, whole])
  const ordered = useMemo(() => {
    const first = (target) => Math.min(...[target, ...target.functions].map((item) => rankedTests(report, item)[0]?.globalRank ?? Infinity))
    return [...targets].sort((left, right) => first(left) - first(right) || Number(left.isTest) - Number(right.isTest) || left.path.localeCompare(right.path))
  }, [report, targets])
  const focused = focus && targets.flatMap((target) => target.functions).find((item) => item.id === focus.root && item.source === focus.source)
  const [start] = useState(() => (focused ? focusedStart(report, focused, rankedTests(report, focused), focus.identifier) : null))
  const [selection, setSelection] = useState(() => focused || defaultSelection(report, targets))
  const items = useMemo(() => (selection ? rankedTests(report, selection) : []), [report, selection])
  const [selectedPath, setSelectedPath] = useState(start?.testPath || null)
  const selected = items.find((item) => item.path === selectedPath) || items[0] || null
  const [mode, setMode] = useState(start ? 'steps' : 'tests')
  const [expanded, setExpanded] = useState(false)
  const [stepLimit, setStepLimit] = useState(start?.limit || STEP_LIMIT)
  const [showImports, setShowImports] = useState(true)
  const [tall, setTall] = useState(false)
  const [cardKey, setCardKey] = useState(start?.cardKey || null)
  const [showChange, setShowChange] = useState(Boolean(start && !start.cardKey))
  const header = useRef(null)
  const evidence = useRef(null)
  const scene = useMemo(() => {
    if (!selection) return null
    const visible = showImports ? items : items.filter((item) => item.group < 2)
    if (selection.kind === 'all') return overviewScene(report, ordered, visible, { expanded })
    return mode === 'steps' ? stepsScene(report, selection, visible, { limit: stepLimit }) : ringScene(selection, visible, { expanded })
  }, [report, selection, ordered, items, mode, expanded, stepLimit, showImports])
  if (!selection) return null
  const isWhole = selection.kind === 'all'
  const isSteps = !isWhole && mode === 'steps'
  const shown = new Set(scene.nodes.filter((node) => node.kind === 'test').map((node) => node.title))
  const importCount = items.filter((item) => item.group === 2).length
  const overall = report.test_suggestions?.[0]
  const reason = runFirstReason(items, selection, changeName)
  const card = cardKey && scene.nodes.find((node) => node.key === cardKey)

  function choose(target) {
    setSelection(target)
    setSelectedPath(null)
    setCardKey(null)
    setExpanded(false)
    setStepLimit(STEP_LIMIT)
  }
  function changeMode(next) { setMode(next); setCardKey(null) }
  function showEvidence() {
    const section = evidence.current?.querySelector('.test-evidence')
    section?.focus({ preventScroll: true })
    section?.scrollIntoView({ block: 'nearest' })
  }
  function inspect(item) {
    setSelectedPath(item.path)
    setCardKey(null)
    requestAnimationFrame(() => evidence.current?.querySelector('.test-evidence')?.focus({ preventScroll: true }))
  }
  function openBox(node) {
    if (node.kind === 'more') { setExpanded(true); return }
    if (node.kind === 'change') {
      setShowChange(true)
      setCardKey(null)
      requestAnimationFrame(() => header.current?.scrollIntoView({ block: 'nearest' }))
      return
    }
    if (node.kind === 'target') { choose(node.target); return }
    if (node.kind === 'test') setSelectedPath(node.item.path)
    setCardKey(node.key)
  }
  function save() {
    const pull = report.pull_request
    saveImage(scene, [pull && `${pull.repository} #${pull.number}`, isWhole ? whole.title : selectionLabel(selection)].filter(Boolean).join(': '))
  }

  return (
    <section className={`test-map ${tall ? 'is-wide' : ''}`} aria-label="Test map">
      <TargetPicker targets={ordered} whole={whole} selection={selection} counts={counts} onSelect={choose} />
      <div className="test-map-main">
        {!isWhole && <div className="change-header" ref={header}>
          <div className="change-title">
            <h3><code>{selection.kind === 'file' ? selection.name : `${selection.name}()`}</code></h3>
            <button type="button" aria-expanded={showChange} aria-controls="change-panel" onClick={() => setShowChange(!showChange)}>
              {showChange ? 'Hide what changed' : 'See what changed'}{selection.size && ` (${selection.size})`}
            </button>
          </div>
          {selection.kind === 'function' && <FunctionAbout report={report} source={selection.source} id={selection.id} />}
          {selection.kind === 'function' && <FunctionRoutes report={report} source={selection.source} id={selection.id} />}
          {showChange && <ChangePanel report={report} selection={selection} onSelect={choose} />}
        </div>}
        <div className={`run-first ${items[0] ? '' : 'is-empty'}`} role="status">
          {items[0]
            ? <p><span className="run-first-label">Run first for {selectionLabel(selection)}</span> <code>{items[0].path}</code></p>
            : <p>{`No test file is connected to ${selectionLabel(selection)}. That does not mean it is untested.`}</p>}
          {reason && <p className="run-first-reason">{reason.text}
            {reason.closestCall && <> Closest test that calls it: <code>{reason.closestCall.path}</code> {`(rank ${reason.closestCall.rank}, ${reason.closestCall.distance === 1 ? '1 call step' : `${reason.closestCall.distance} call steps`})`}.</>}</p>}
          {overall && !isWhole && overall.path !== items[0]?.path && <p className="run-first-overall">Across the whole {changeName}, <code>{overall.path}</code> ranks first.</p>}
        </div>
        <MapCanvas scene={scene} sceneKey={[selection.key, mode, expanded, stepLimit, showImports].join()} tall={tall}
          openAt={card?.key} selectedKey={card ? card.key : !isWhole && selected ? `test:${selected.path}` : null} onSelect={openBox}
          controls={<div className="map-options">
            {!isWhole && <div className="map-modes" role="group" aria-label="Map view">
              <button type="button" aria-pressed={!isSteps} onClick={() => changeMode('tests')}>Tests</button>
              <button type="button" aria-pressed={isSteps} onClick={() => changeMode('steps')}>Code in between</button>
            </div>}
            {importCount > 0 && <label className="map-check"><input type="checkbox" checked={showImports}
              onChange={(event) => { setShowImports(event.target.checked); setCardKey(null) }} /> Tests that only import it ({importCount})</label>}
          </div>}
          actions={<>
            <button type="button" aria-pressed={tall} onClick={() => setTall(!tall)}>{tall ? 'Shrink' : 'Expand'}</button>
            <button type="button" onClick={save}>Save image</button>
          </>}>
          {card && <BoxCard report={report} selection={selection} node={card} scene={scene} onClose={() => setCardKey(null)} onEvidence={showEvidence} />}
          {scene.nodes.length === 1 && <p className="map-empty">{items.length ? 'Only import-only tests are connected. Turn them on to see them.' : 'No connected test files'}</p>}
        </MapCanvas>
        <div className="ring-legend">
          <span><i className="legend-line is-call" /> Calls the changed code</span>
          <span><i className="legend-line is-import" /> Only imports it</span>
          <span><i className="legend-box is-edited" /> Edited in this {changeName}</span>
          <span>Numbers show the order to run tests</span>
        </div>
        <p className="map-tip">{isWhole ? 'Changed files are in the middle, with stronger links on the right and import-only tests on the left. Select a file to open it. '
          : isSteps ? 'Read from left to right: the change, the code that uses it, then the tests. Select a box to see the line of code. ' : 'Select the black box to see what changed, or a test to see why it is here. '}Drag to move. Hold Ctrl and scroll to zoom.</p>
        {scene.hidden > 0 && <p className="ring-hidden">{isSteps
          ? <>{scene.hidden} more {scene.hidden === 1 ? 'box is' : 'boxes are'} not drawn. <button type="button" className="map-link" onClick={() => setStepLimit(stepLimit + STEP_LIMIT)}>Show more</button></>
          : <>The map shows {shown.size} of {items.length} test files. <button type="button" className="map-link" onClick={() => setExpanded(true)}>Show all</button></>}</p>}
        {expanded && <p className="ring-hidden">Showing every test file. <button type="button" className="map-link" onClick={() => setExpanded(false)}>Show fewer</button></p>}
        {report.test_links_limit && <p className="map-note">This change has {report.test_links_limit} test connections; only the first 5,000 are shown, so some import-only files may be missing here.</p>}
        {!isWhole && <CodeList report={report} selection={selection} items={items} openKey={cardKey} />}
        <div className="test-map-detail" ref={evidence}>
          {selected && <TestEvidence key={`${selection.key}:${selected.path}`} report={report} item={selected} selection={selection} />}
          <RankedList items={items} selected={selected} onSelect={inspect} shown={shown} />
        </div>
      </div>
    </section>
  )
}
