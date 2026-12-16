import { useEffect, useMemo, useRef, useState } from 'react'
import { TestCommand } from './ReviewBrief.jsx'
import { CallStep, SourceLocation } from './SourceEvidence.jsx'
import { connectionEvidence, symbolLabel } from './impactGraph.js'
import { shortCommit } from './pullRequest.js'
import {
  changeTargets, connectionLabel, defaultSelection, fileName, folderName, rankedTests, ringLayout, runFirstReason,
  selectionLabel,
} from './testMap.js'

const DESIGN_WIDTH = 1000
const HEIGHT = 470
const CENTER = { width: 240, height: 58 }
const NODE = { width: 210, height: 50 }
const INNER_SLOTS = [[0, -112], [-262, -52], [262, -52], [-262, 52], [262, 52], [0, 112]]
const OUTER_SLOTS = [[-235, -192], [235, -192], [-385, -118], [385, -118], [-385, 118], [385, 118], [-235, 192], [235, 192]]

function BreakableName({ text }) {
  const parts = text.split(/(?<=[_.])/)
  return parts.map((part, index) => <span key={index}>{part}{index < parts.length - 1 && <wbr />}</span>)
}

function versionName(report, source) {
  if (report.pull_request) return source === 'base' ? 'merge base, before this pull request' : 'pull request head'
  return source === 'base' ? 'older version' : 'newer version'
}

function changeTypeLabel(type) {
  return ({ added: 'Added', deleted: 'Deleted', renamed: 'Renamed' })[type] || 'Changed'
}

function optionText(item, counts) {
  const count = counts.get(item.key) || 0
  const tests = `${count} test ${count === 1 ? 'file' : 'files'}`
  return item.kind === 'file'
    ? `Whole file: ${item.path} (${tests})`
    : `${item.name}() · ${changeTypeLabel(item.changeType).toLowerCase()} (${tests})`
}

function TargetPicker({ targets, selection, counts, onSelect }) {
  const [filter, setFilter] = useState('')
  const total = targets.reduce((sum, target) => sum + target.functions.length, 0)
  const query = filter.trim().toLowerCase()
  const all = new Map(targets.flatMap((target) => [target, ...target.functions]).map((item) => [item.key, item]))
  const visible = targets
    .map((target) => ({ ...target, functions: target.functions.filter((item) => !query || item.id.toLowerCase().includes(query)) }))
    .filter((target) => !query || target.path.toLowerCase().includes(query) || target.functions.length)
  const selectedVisible = visible.some((target) => target.key === selection.key || target.functions.some((item) => item.key === selection.key))
  return (
    <div className="target-picker">
      <label htmlFor="changed-target">Changed code <span className="count">{targets.length} {targets.length === 1 ? 'file' : 'files'} · {total} {total === 1 ? 'function' : 'functions'}</span></label>
      <div className="target-controls">
        <select id="changed-target" value={selection.key} onChange={(event) => onSelect(all.get(event.target.value))}>
          {!selectedVisible && <option value={selection.key}>{optionText(selection, counts)}</option>}
          {visible.map((target) => (
            <optgroup key={target.key} label={target.path}>
              <option value={target.key}>{optionText(target, counts)}</option>
              {target.functions.map((item) => <option key={item.key} value={item.key}>{optionText(item, counts)}</option>)}
            </optgroup>
          ))}
        </select>
        {total > 8 && <>
          <label htmlFor="target-filter" className="visually-hidden">Filter changed code</label>
          <input id="target-filter" type="search" placeholder="Filter files and functions" value={filter}
            onChange={(event) => setFilter(event.target.value)} />
        </>}
      </div>
      <p className="field-help">Files are ordered by their best-ranked test file. A whole-file selection also covers module-level code and every changed function in it.</p>
    </div>
  )
}

function useWidth() {
  const element = useRef(null)
  const [width, setWidth] = useState(DESIGN_WIDTH)
  useEffect(() => {
    if (!element.current || typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)))
    observer.observe(element.current)
    return () => observer.disconnect()
  }, [])
  return [element, width]
}

function edgePoint(from, to, box) {
  const dx = to.x - from.x
  const dy = to.y - from.y
  if (!dx && !dy) return from
  const scale = Math.min(Math.abs((box.width / 2) / (dx || 1e-9)), Math.abs((box.height / 2) / (dy || 1e-9)))
  return { x: from.x + dx * Math.min(1, scale), y: from.y + dy * Math.min(1, scale) }
}

function RingMap({ selection, layout, items, selected, onSelect, onShowAll }) {
  const [container, width] = useWidth()
  const scale = Math.min(1, width / DESIGN_WIDTH)
  const center = { x: width / 2, y: HEIGHT / 2 }
  const place = ([dx, dy]) => ({ x: center.x + dx * scale, y: center.y + dy })
  const nodes = [
    ...layout.inner.map((item, index) => ({ item, ring: 'inner', ...place(INNER_SLOTS[index]) })),
    ...layout.outer.map((item, index) => ({ item, ring: 'outer', ...place(OUTER_SLOTS[index]) })),
  ]
  return (
    <div className="ring-map" ref={container} style={{ height: HEIGHT }}>
      <svg width={width} height={HEIGHT} aria-hidden="true" className="ring-lines">
        <ellipse cx={center.x} cy={center.y} rx={430 * scale} ry={220} className="ring ring-outer" />
        <ellipse cx={center.x} cy={center.y} rx={300 * scale} ry={140} className="ring ring-inner" />
        {nodes.map(({ item, x, y }) => {
          if (item.connection === 'self') return null
          const start = edgePoint(center, { x, y }, CENTER)
          const end = edgePoint({ x, y }, center, NODE)
          return <line key={item.path} x1={start.x} y1={start.y} x2={end.x} y2={end.y}
            className={`ring-edge is-${item.connection} ${item.former ? 'is-former' : ''} ${selected?.path === item.path ? 'is-selected' : ''}`} />
        })}
      </svg>
      <div className="ring-center" style={{ left: center.x, top: center.y, width: CENTER.width * Math.max(scale, .8) }}>
        <span>{selection.kind === 'file' ? 'Changed file' : changeTypeLabel(selection.changeType)}</span>
        <code title={selection.kind === 'file' ? selection.path : selection.id}>{selectionLabel(selection.kind === 'file' ? { ...selection, path: selection.name } : selection)}</code>
        <span className="ring-center-file">{selection.kind === 'file' ? folderName(selection.path) : selection.path}</span>
      </div>
      {nodes.map(({ item, ring, x, y }) => (
        <button type="button" key={item.path}
          className={`ring-node is-${ring} is-${item.connection} ${item.edited ? 'is-edited' : ''} ${item.rank === 1 ? 'is-first' : ''}`}
          style={{ left: x, top: y, width: NODE.width * Math.max(scale, .78) }}
          aria-pressed={selected?.path === item.path} title={item.path}
          aria-label={`Rank ${item.rank}: ${item.path}, ${connectionLabel(item)}${item.edited ? ', edited in this change' : ''}`}
          onClick={() => onSelect(item)}>
          <span className="ring-rank">{item.rank}</span>
          <code><BreakableName text={fileName(item.path)} /></code>
          <span className="ring-kind">{item.edited && item.connection !== 'self' ? 'Edited · ' : ''}{connectionLabel(item)}</span>
        </button>
      ))}
      {layout.innerHidden > 0 && <button type="button" className="ring-more" style={{ left: center.x, top: center.y + 168 }}
        onClick={onShowAll}>+{layout.innerHidden} more edited or traced</button>}
      {layout.outerHidden > 0 && <button type="button" className="ring-more is-outer" style={{ left: center.x, top: center.y + 214 }}
        onClick={onShowAll}>+{layout.outerHidden} more import-only</button>}
      {!items.length && <p className="ring-empty" style={{ top: center.y + 48 }}>No test file is connected to this change by calls or imports. That does not mean it is untested.</p>}
    </div>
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
      <p className="eyebrow">Rank {item.rank} for {selectionLabel(selection)} · rank {item.globalRank} across the {report.pull_request ? 'pull request' : 'comparison'}</p>
      <h3><code>{item.path}</code></h3>
      <p className="evidence-tags">
        {item.edited && <span className="tag tag-edited">Edited in this change</span>}
        <span className={`tag tag-${item.connection}`}>{connectionLabel(item)}</span>
      </p>
      {item.edited && item.connection !== 'self' && <p>Ranked {item.rank === 1 ? 'first' : 'with the edited files'} because this {report.pull_request ? 'pull request' : 'change'} edits it: edited tests often check the change itself.</p>}
      {item.connection === 'call' && <CallEvidence report={report} item={item} />}
      {item.connection === 'import' && item.former && <ImportEvidenceFormer report={report} item={item} />}
      {item.connection === 'import' && !item.former && <>
        <p><strong>{item.path}</strong> loads <code>{item.imported.changed}</code> {item.imported.chain.some((path) => path.endsWith('conftest.py')) ? 'through imports and a pytest fixture' : 'through imports'}{item.distance > 1 ? `, ${item.distance} steps away` : ' directly'}, so its tests may use the changed code. ImpactLens did not find a call from one of its tests to {selection.kind === 'function' ? <code>{selection.name}()</code> : 'the changed functions'}, so treat this as possible, not confirmed.</p>
        <ImportChain report={report} chain={item.imported.chain} source={item.imported.source} />
      </>}
      {item.connection === 'self' && <p>This test file contains the selected change.</p>}
      {item.edited && changedFunctions.length > 0 && <details className="more-results">
        <summary>Show the {changedFunctions.length} edited {changedFunctions.length === 1 ? 'function' : 'functions'} in this file</summary>
        <ul className="plain-list">{changedFunctions.map((symbol) => <li key={symbol.id}><code>{symbol.qualname}</code> · {changeTypeLabel(symbol.change_type)}</li>)}</ul>
      </details>}
      <TestCommand key={item.path} paths={[item.path]} />
      <p className="evidence-note">ImpactLens reads source code and has not run this test. A connection is a reason to run it, not a prediction that it fails.</p>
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
      <p className="section-description">Edited test files first, then traced calls by fewest steps, then files that only import the change by fewest imports.</p>
      <ol>
        {items.map((item) => (
          <li key={item.path}>
            <button type="button" aria-pressed={selected?.path === item.path} onClick={() => onSelect(item)}>
              <span className="ring-rank">{item.rank}</span>
              <code>{item.path}</code>
              <span className="ranked-kind">{item.edited && item.connection !== 'self' ? 'Edited · ' : ''}{connectionLabel(item)}{!shown.has(item.path) ? ' · not drawn on the map' : ''}</span>
            </button>
          </li>
        ))}
      </ol>
    </section>
  )
}

export default function TestMap({ report }) {
  const targets = useMemo(() => changeTargets(report), [report])
  const counts = useMemo(() => new Map(targets.flatMap((target) => [target, ...target.functions])
    .map((item) => [item.key, rankedTests(report, item).length])), [report, targets])
  const ordered = useMemo(() => {
    const first = (target) => Math.min(...[target, ...target.functions].map((item) => rankedTests(report, item)[0]?.globalRank ?? Infinity))
    return [...targets].sort((left, right) => first(left) - first(right) || Number(left.isTest) - Number(right.isTest) || left.path.localeCompare(right.path))
  }, [report, targets])
  const [selection, setSelection] = useState(() => defaultSelection(report, targets))
  const items = useMemo(() => (selection ? rankedTests(report, selection) : []), [report, selection])
  const [selectedPath, setSelectedPath] = useState(null)
  const selected = items.find((item) => item.path === selectedPath) || items[0] || null
  const evidence = useRef(null)
  if (!selection) return null
  const layout = ringLayout(items)
  const shown = new Set([...layout.inner, ...layout.outer].map((item) => item.path))
  const overall = report.test_suggestions?.[0]
  const reason = runFirstReason(items, selection, report.pull_request ? 'pull request' : 'comparison')

  function choose(target) { setSelection(target); setSelectedPath(null) }
  function inspect(item) {
    setSelectedPath(item.path)
    requestAnimationFrame(() => evidence.current?.querySelector('.test-evidence')?.focus({ preventScroll: true }))
  }

  return (
    <section className="test-map" aria-label="Test map">
      <TargetPicker targets={ordered} selection={selection} counts={counts} onSelect={choose} />
      <div className="test-map-main">
        <div className={`run-first ${items[0] ? '' : 'is-empty'}`} role="status">
          {items[0]
            ? <p><span className="run-first-label">Run first for {selectionLabel(selection)}</span> <code>{items[0].path}</code>{!items[0].edited && ` · ${connectionLabel(items[0]).toLowerCase()}`}</p>
            : <p>No test files are connected to {selectionLabel(selection)}.</p>}
          {reason && <p className="run-first-reason">{reason.text}
            {reason.closestCall && <> Closest test that calls it: <code>{reason.closestCall.path}</code> {`(rank ${reason.closestCall.rank}, ${reason.closestCall.distance === 1 ? '1 call step' : `${reason.closestCall.distance} call steps`})`}.</>}</p>}
          {overall && overall.path !== items[0]?.path && <p className="run-first-overall">Across the whole {report.pull_request ? 'pull request' : 'comparison'}, <code>{overall.path}</code> ranks first.</p>}
        </div>
        <div className="ring-legend">
          <span><i className="legend-line is-call" /> Inner ring: traced call (solid) or edited · {items.filter((item) => item.group < 2).length}</span>
          <span><i className="legend-line is-import" /> Outer ring: imports only (dashed) · {items.filter((item) => item.group === 2).length}</span>
          <span><i className="legend-box is-edited" /> Edited test file</span>
          <span><i className="legend-rank" /> Rank, 1 = run first</span>
        </div>
        <RingMap selection={selection} layout={layout} items={items} selected={selected} onSelect={inspect}
          onShowAll={() => evidence.current?.querySelector('.ranked-tests')?.scrollIntoView({ block: 'start' })} />
        {(layout.innerHidden > 0 || layout.outerHidden > 0) && <p className="ring-hidden">
          The map shows the top {shown.size} of {items.length} test files.
          {layout.innerHidden > 0 && ` ${layout.innerHidden} more edited or traced.`}
          {layout.outerHidden > 0 && ` ${layout.outerHidden} more import-only.`} All are in the ranked list.
        </p>}
        {report.test_links_limit && <p className="map-note">This change has {report.test_links_limit} test connections; only the first 5,000 are shown, so some import-only files may be missing here.</p>}
        <div className="test-map-detail" ref={evidence}>
          {selected && <TestEvidence key={`${selection.key}:${selected.path}`} report={report} item={selected} selection={selection} />}
          <RankedList items={items} selected={selected} onSelect={inspect} shown={shown} />
        </div>
      </div>
    </section>
  )
}
