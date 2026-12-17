import { useMemo } from 'react'
import { symbolLabel } from './connections.js'
import { buildReviewBrief } from './reviewBrief.js'
import TestCommand from './TestCommand.jsx'
import { isTestPath, throughOthers } from './testMap.js'

export function SymbolLabel({ identifier }) {
  const { file, name } = symbolLabel(identifier)
  return (
    <span className="symbol-label">
      <code className="symbol-name">{name}</code>
      {identifier.includes('::') && <span className="symbol-file">in <code>{file}</code></span>}
    </span>
  )
}

export function Section({ title, items, renderItem, className = '', collapseAfter = Infinity, moreLabel = 'items', children }) {
  const hidden = items.slice(collapseAfter)
  return (
    <section className={`result-section ${className}`}>
      <div className="section-heading">
        <h3>{title}</h3>
        <span className="count">{items.length}</span>
      </div>
      <ul className="result-list">{items.slice(0, collapseAfter).map((item, index) => <li key={index}>{renderItem(item)}</li>)}</ul>
      {hidden.length > 0 && <details className="more-results">
        <summary>Show {hidden.length} more {moreLabel}</summary>
        <ul className="result-list">{hidden.map((item, index) => <li key={index}>{renderItem(item)}</li>)}</ul>
      </details>}
      {children}
    </section>
  )
}

function describeSuggestion(item) {
  let text
  if (item.reason === 'edited') {
    text = 'Edited in this change'
  } else if (item.reason === 'call') {
    text = item.distance === 1 ? 'Calls the changed code' : `Reaches the changed code${throughOthers(item.distance)}`
  } else {
    const between = (item.via || []).slice(1, -1)
    text = `Only loads the changed code${between.length ? `, through ${between.join(' → ')}` : ''}`
  }
  return item.source === 'base' ? `${text} (before this change)` : text
}

function Reason({ item, historical }) {
  if (item.direct) return `Its code was ${historical ? 'deleted' : 'changed'}.`
  if (!item.roots.length) return 'Linked to changed code. The path is not listed.'
  const others = item.roots.length - 1
  return <>{historical ? 'Used ' : 'May use '}<code title={item.roots[0]}>{symbolLabel(item.roots[0]).name}</code>
    {others > 0 && ` and ${others} other changed ${others === 1 ? 'function' : 'functions'}`}.</>
}

function MapLink({ focus, label, onExplore }) {
  return focus && <button type="button" className="map-link" aria-label={`Show ${label} on the map`} onClick={() => onExplore(focus)}>Show on map</button>
}

function TestRow({ path, reason, linked, historical, onExplore }) {
  const names = (linked?.identifiers || []).map((id) => symbolLabel(id).name)
  return <>
    <p className="result-title"><code>{path}</code> <MapLink focus={linked?.focus} label={`${historical ? 'former ' : ''}${path}`} onExplore={onExplore} /></p>
    <span className="detail">{reason}</span>
    {names.length > 0 && <details className="line-details">
      <summary>{names.length} test {names.length === 1 ? 'function' : 'functions'}</summary>
      <ul className="plain-list">{names.map((name) => <li key={name}><code>{name}</code></li>)}</ul>
    </details>}
  </>
}

function Routes({ title, items, historical, onExplore }) {
  return items.length > 0 && <Section title={title} items={items} collapseAfter={5} moreLabel="routes" renderItem={(route) => <>
    <p className="result-title"><span className="method">{route.method}</span> <code>{route.path}</code>{' '}
      <MapLink focus={route.focus} label={`${historical ? 'former ' : ''}${route.method} ${route.path}`} onExplore={onExplore} /></p>
    <span className="detail"><Reason item={route} historical={historical} />
      {route.registration === 'declared' && ' No app registration was found, so this may be part of the address.'}</span>
  </>} />
}

function Callers({ title, items }) {
  return items.length > 0 && <Section title={title} items={items} collapseAfter={5} moreLabel="functions"
    renderItem={(id) => <SymbolLabel identifier={id} />} />
}

function CallerPaths({ paths }) {
  const groups = new Map()
  for (const path of [...paths].sort((left, right) => Number(right.source === 'base') - Number(left.source === 'base'))) {
    const key = `${path.source}:${path.symbols[0]}`
    if (!groups.has(key)) groups.set(key, { key, source: path.source, root: path.symbols[0], paths: [] })
    groups.get(key).paths.push(path)
  }
  return [...groups.values()].map((group) => (
    <div className="path-group" key={group.key}>
      <h4>{group.source === 'base' ? 'Deleted code: ' : 'Changed code: '}<SymbolLabel identifier={group.root} /></h4>
      <ul className="path-list">{group.paths.map((path, index) => (
        <li key={index}>{path.symbols.slice(1).map((id, step) => <span key={step}>{step > 0 && ' → '}<code title={id}>{symbolLabel(id).name}</code></span>)}</li>
      ))}</ul>
    </div>
  ))
}

/** Everything the map is built from, as lists. Each test file, route, and function appears once. */
export default function ReportView({ report, onExplore }) {
  const { target, base } = useMemo(() => buildReviewBrief(report), [report])
  const changed = (source) => new Set(report.changed_symbols
    .filter((symbol) => (symbol.change_type === 'deleted') === (source === 'base')).map((symbol) => symbol.id))
  const callers = (summary, source) => (summary?.affected_symbols || [])
    .filter((id) => !changed(source).has(id) && !isTestPath(symbolLabel(id).file))
  const formerCallers = callers(report.historical_impact, 'base')
  const suggestions = report.test_suggestions || []
  const tests = [
    ...suggestions.map((item) => ({ path: item.path, reason: describeSuggestion(item), linked: target.tests.find((test) => test.path === item.path) })),
    ...target.tests.filter((test) => !suggestions.some((item) => item.path === test.path))
      .map((test) => ({ path: test.path, reason: <Reason item={test} />, linked: test })),
  ]
  const strong = suggestions.filter((item) => item.reason !== 'import')
  const hasHistory = base.routes.length + base.tests.length + formerCallers.length > 0
  const nothingCurrent = !tests.length && !target.routes.length

  return (
    <div className="report-view">
      {tests.length > 0
        ? <Section title="Test files to run" items={tests} collapseAfter={5} moreLabel="test files" renderItem={(item) => <TestRow {...item} onExplore={onExplore} />}>
          <TestCommand paths={(strong.length ? strong : tests).map((item) => item.path)} total={tests.length} />
        </Section>
        : <p className="empty">No test file was linked to this change. That does not mean it is untested.</p>}
      <Routes title="Routes that may be affected" items={target.routes} onExplore={onExplore} />
      {report.changed_symbols.length > 0 && <Section title="Changed functions" items={report.changed_symbols} collapseAfter={8} moreLabel="functions" renderItem={(symbol) => <>
        <SymbolLabel identifier={symbol.id} />
        {['added', 'deleted', 'renamed'].includes(symbol.change_type) && <span className="tag">{symbol.change_type === 'renamed' ? 'moved' : symbol.change_type}</span>}
      </>} />}
      <Callers title="Other code that may use the change" items={callers(report, 'target')} />
      {hasHistory && <details className="report-more" open={nothingCurrent}>
        <summary>What used the deleted code</summary>
        <p>These links come from the older version and may no longer exist.</p>
        <Routes title="Former routes" items={base.routes} historical onExplore={onExplore} />
        {base.tests.length > 0 && <Section title="Former test files" items={base.tests} collapseAfter={5} moreLabel="test files"
          renderItem={(test) => <TestRow path={test.path} reason={<Reason item={test} historical />} linked={test} historical onExplore={onExplore} />} />}
        <Callers title="Former callers" items={formerCallers} />
      </details>}
      {report.evidence_paths.length > 0 && <details className="report-more">
        <summary>All call paths ({report.evidence_paths.length})</summary>
        <p>Each function may use the one before it. These are possible connections, not failures.</p>
        <CallerPaths paths={report.evidence_paths} />
      </details>}
    </div>
  )
}
