import { sourceLink, symbolLabel } from './connections.js'

export function SourceLocation({ report, source, path, start, end = start, children }) {
  const href = sourceLink(report, source, path, start, end)
  return href
    ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
    : <span>{children}</span>
}

export function CallStep({ report, source, step }) {
  function siteRow(site) {
    return (
      <li key={`${site.path}:${site.line}:${site.column}`}>
        <SourceLocation report={report} source={source} path={site.path} start={site.line} end={site.line_end}>
          {site.path}:{site.line}{site.line_end > site.line ? `–${site.line_end}` : ''}
        </SourceLocation>
        <span className="match-basis">{site.receiver_annotation
          ? <>Matched by the parameter annotation <code>{site.receiver_annotation}</code></>
          : site.receiver_constructor
          ? <>Matched by <code>{site.expression.split('.')[0]} = {site.receiver_constructor}(...)</code> on line {site.receiver_line}</>
          : site.resolution === 'import' ? 'Matched through an imported name' : 'Matched by a name in the same file'}</span>
        <pre><code>{site.code}{site.code_truncated ? ' …' : ''}</code></pre>
        {site.relationship === 'fastapi_dependency' && <p>Declared with Depends(): FastAPI supplies this dependency when handling a request. This is not a direct call in the function body.</p>}
      </li>
    )
  }
  return (
    <li className="call-evidence-step">
      <p><code>{symbolLabel(step.caller).name}</code> {step.sites.some((site) => site.relationship === 'fastapi_dependency') ? 'depends on' : 'calls'} <code>{symbolLabel(step.callee).name}</code></p>
      {step.sites.length === 0
        ? <p>Call-site evidence is unavailable for this step.</p>
        : <>
          <ul className="call-site-list">{step.sites.slice(0, 2).map(siteRow)}</ul>
          {step.sites.length > 2 && <details className="more-results">
            <summary>Show {step.sites.length - 2} more call {step.sites.length === 3 ? 'site' : 'sites'}</summary>
            <ul className="call-site-list">{step.sites.slice(2).map(siteRow)}</ul>
          </details>}
        </>}
    </li>
  )
}
