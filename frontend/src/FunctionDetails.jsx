import { findLocation, findRoutes } from './functionFacts.js'
import { SourceLocation } from './SourceEvidence.jsx'

const SIGNS = { added: '+', removed: '-', same: ' ' }

/** The author's own description of a function. Nothing here is generated. */
export function FunctionDescription({ report, source, id }) {
  const description = findLocation(report, source, id)?.description
  return description ? <p className="function-description">{description}</p> : null
}

export function FunctionSignature({ report, source, id }) {
  const signature = findLocation(report, source, id)?.signature
  return signature ? <code className="function-signature">{signature}</code> : null
}

/** The web addresses a function handles. */
export function FunctionRoutes({ report, source, id }) {
  return findRoutes(report, source, id).map((route) => <p key={`${route.method} ${route.path}`}>
    {route.registration === 'declared' ? 'Declares' : 'Handles'} <code>{route.method} {route.path}</code>
    {route.registration === 'declared' && '. No app registration was found, so this may be part of the address'}.
  </p>)
}

const SMALL_CHANGE = 6

/** A change short enough to show without being asked. */
export function isSmallChange(diff) {
  const size = diff && !diff.truncated ? diff.added + diff.removed : 0
  return size > 0 && size <= SMALL_CHANGE
}

/** The lines that changed inside one function, with three unchanged lines around them unless `only` is set. */
export function ChangedLines({ report, change, only }) {
  const source = change.change_type === 'deleted' ? 'base' : 'target'
  const link = (text) => <SourceLocation report={report} source={source} path={change.path} start={change.line_start} end={change.line_end}>{text}</SourceLocation>
  const { diff } = change
  if (!diff) return <p>The changed lines are not available here. {link('Open the function')}</p>
  if (!diff.lines.length) return <p>The code inside this function is the same. Only its file, its position, or its line endings changed.</p>
  return <>
    <div className="changed-lines" role="region" aria-label="Changed lines" tabIndex={0}>
      <table><tbody>{diff.lines.filter((line) => !only || SIGNS[line.kind]?.trim()).map((line, index) => line.kind === 'skipped'
        ? <tr key={index} className="is-skipped"><td /><td /><td>Unchanged lines not shown</td></tr>
        : <tr key={index} className={`is-${line.kind}`}>
          <td className="line-number">{line.new ?? (source === 'base' ? line.old : '')}</td>
          <td className="line-sign">{SIGNS[line.kind]}</td>
          <td><code>{line.text}</code></td>
        </tr>)}</tbody></table>
    </div>
    {diff.truncated && <p>Only the first {diff.lines.length} lines are shown. {link('Open the function')}</p>}
  </>
}
