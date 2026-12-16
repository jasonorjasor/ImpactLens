import { useEffect, useRef, useState } from 'react'
import { requestAnalysis } from './api.js'
import ImpactMap from './ImpactMap.jsx'
import PullRequestHeading, { PullRequestCommits } from './PullRequestSummary.jsx'
import ReviewBrief from './ReviewBrief.jsx'
import TestMap from './TestMap.jsx'
import { symbolLabel } from './impactGraph.js'
import { PULL_REQUEST_EXAMPLE, pullRequestLinkError } from './pullRequest.js'

const initialForm = {
  pull_request_url: '',
  repository: '',
  base_commit: '',
  target_commit: '',
  import_root: '',
}

function isTestIdentifier(identifier) {
  const path = identifier.split('::', 1)[0]
  const parts = path.split('/')
  const file = parts[parts.length - 1]
  return parts.includes('tests') || file.startsWith('test_') || file.endsWith('_test.py')
}

function SymbolLabel({ identifier }) {
  const { file, name } = symbolLabel(identifier)
  return (
    <span className="symbol-label">
      <code className="symbol-name">{name}</code>
      {identifier.includes('::') && <span className="symbol-file">in <code>{file}</code></span>}
    </span>
  )
}

function describeSuggestion(item) {
  let text
  if (item.reason === 'edited') {
    text = 'edited in this change'
  } else if (item.reason === 'call') {
    const steps = item.distance === 1 ? '1 call step' : `${item.distance} call steps`
    const names = item.tests || []
    text = `reaches the change in ${steps}: ${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`
  } else {
    const between = (item.via || []).slice(1, -1)
    text = `imports the changed code ${between.length ? `through ${between.join(' → ')}` : 'directly'}`
  }
  return item.source === 'base' ? `${text} (before this change)` : text
}

function Section({ title, description, items, renderItem, emptyText = 'None found', className = '', collapseAfter, moreLabel = 'items' }) {
  const visibleItems = collapseAfter ? items.slice(0, collapseAfter) : items
  const hiddenItems = collapseAfter ? items.slice(collapseAfter) : []
  return (
    <section className={`result-section ${className}`}>
      <div className="section-heading">
        <h3>{title}</h3>
        <span className="count">{items.length}</span>
      </div>
      {description && <p className="section-description">{description}</p>}
      {items.length === 0 ? (
        <p className="empty">{emptyText}</p>
      ) : (
        <ul className="result-list">
          {visibleItems.map((item, index) => (
            <li key={index}>{renderItem(item)}</li>
          ))}
        </ul>
      )}
      {hiddenItems.length > 0 && (
        <details className="more-results">
          <summary>Show {hiddenItems.length} more {moreLabel}</summary>
          <ul className="result-list">
            {hiddenItems.map((item, index) => (
              <li key={index}>{renderItem(item)}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}

function WhyListed({ identifier, changedIds, evidencePaths, historical, kind }) {
  if (changedIds.has(identifier)) {
    return (
      <p className={`why-listed ${kind === 'test' ? 'why-listed--compact' : ''}`}>
        <strong>Why listed:</strong> {historical
          ? 'Its Python code was deleted in this comparison.'
          : 'Its Python code changed in this comparison.'}
      </p>
    )
  }

  const path = evidencePaths.find((item) => (
    item.source === (historical ? 'base' : 'target') && item.symbols.includes(identifier)
  ))
  return (
    <p className={`why-listed ${kind === 'test' ? 'why-listed--compact' : ''}`}>
      <strong>Why listed:</strong>{' '}
      {path ? (
        <>
          {historical ? 'In the older version, it may have used ' : 'May use '}
          <SymbolLabel identifier={path.symbols[0]} /> directly or through other functions.
        </>
      ) : (
        <>Source analysis linked this {kind} to changed code. A matching path is not shown.</>
      )}
    </p>
  )
}

function ImpactSummary({ report, evidencePaths, historical = false, changedIds }) {
  const relatedTests = report.related_tests.filter((test) => !changedIds.has(test))
  return (
    <div className="result-grid">
      <div className="result-column">
        <Section
          title={historical ? 'Routes in the older version' : 'Routes to review'}
          description={historical
            ? 'These routes may have used deleted code before the change.'
            : 'App URLs changed directly or linked to changed code.'}
          items={report.affected_routes}
          renderItem={(route) => (
            <>
              <span className="method">{route.method}</span> <code>{route.path}</code>
              {route.registration === 'declared' && <span className="detail">Declared on a router; app registration was not found. This may be a partial address.</span>}
              <span className="detail">Handled by <SymbolLabel identifier={route.symbol_id} /></span>
              <WhyListed identifier={route.symbol_id} changedIds={changedIds}
                evidencePaths={evidencePaths} historical={historical} kind="route" />
            </>
          )}
        />
        <Section
          title={historical ? 'Other callers in the older version' : 'Other code callers'}
          description="Code outside the Changes list that may use changed code."
          items={report.affected_symbols.filter(
            (symbol) => !changedIds.has(symbol) && !isTestIdentifier(symbol),
          )}
          emptyText="No other code callers found."
          renderItem={(symbol) => <SymbolLabel identifier={symbol} />}
        />
      </div>
      <div className="result-column">
        <Section
          title={historical ? 'Tests in the older version' : 'Additional tests to review'}
          description={historical
            ? 'These tests may have used deleted code before the change.'
            : 'Tests that were not edited but may use changed code.'}
          items={relatedTests}
          collapseAfter={4}
          moreLabel="tests"
          emptyText={report.related_tests.length > 0
            ? (historical
              ? 'The deleted tests appear under Changes above.'
              : 'The linked tests were edited in this commit and appear under Changes above.')
            : 'No additional tests found.'}
          renderItem={(test) => (
            <>
              <SymbolLabel identifier={test} />
              <WhyListed identifier={test} changedIds={changedIds}
                evidencePaths={evidencePaths} historical={historical} kind="test" />
            </>
          )}
        />
      </div>
    </div>
  )
}

function PathCard({ path }) {
  return (
    <ol className="path-steps">
      {path.symbols.slice(1).map((symbol, index) => (
        <li key={index}>
          <span className="step-label">Used by</span>
          <SymbolLabel identifier={symbol} />
        </li>
      ))}
    </ol>
  )
}

function CallerPaths({ paths, hasDeletedCode }) {
  const groups = []
  for (const path of paths) {
    const key = `${path.source}:${path.symbols[0]}`
    let group = groups.find((item) => item.key === key)
    if (!group) {
      group = { key, source: path.source, root: path.symbols[0], paths: [] }
      groups.push(group)
    }
    group.paths.push(path)
  }

  return (
    <section className="result-section path-section">
      <div className="section-heading">
        <h3>Possible caller paths</h3>
        <span className="count">{paths.length}</span>
      </div>
      <p className="section-description">
        {hasDeletedCode && 'Older-version paths appear first. '}
        Each next step may use the step above it through a call or a FastAPI dependency. These are possible connections, not failures.
      </p>
      {groups.length === 0 ? (
        <p className="empty">No caller paths found.</p>
      ) : groups.map((group) => (
        <div className="path-group" key={group.key}>
          <div className="path-group-meta">
            <span className="path-source">{group.source === 'base' ? 'Older version, before deletion' : 'Newer version'}</span>
            <span className="path-count">{group.paths.length} {group.paths.length === 1 ? 'path' : 'paths'}</span>
          </div>
          <h4>{group.source === 'base' ? 'Deleted code: ' : 'Changed code: '}
            <SymbolLabel identifier={group.root} />
          </h4>
          <PathCard path={group.paths[0]} />
          {group.paths.length > 1 && (
            <details className="more-results">
              <summary>Show {group.paths.length - 1} more {group.paths.length === 2 ? 'path' : 'paths'} from this code</summary>
              {group.paths.slice(1).map((path, index) => (
                <div className="extra-path" key={index}><PathCard path={path} /></div>
              ))}
            </details>
          )}
        </div>
      ))}
    </section>
  )
}

export function Report({ report, initialView = 'report', onUseImportRoot }) {
  const [view, setView] = useState(initialView)
  const [mapFocus, setMapFocus] = useState(null)
  const detail = useRef(null)
  useEffect(() => {
    if (mapFocus && view === 'map') {
      detail.current?.scrollIntoView({ block: 'start' })
      detail.current?.focus({ preventScroll: true })
    }
  }, [mapFocus, view])
  function explore(focus) {
    setMapFocus((previous) => ({ ...focus, requestId: (previous?.requestId || 0) + 1 }))
    setView('map')
  }
  const hasChanges = report.changed_symbols.length > 0
  const warnings = report.analysis_warnings || []
  const hasDetails = Boolean(report.pull_request || report.import_root || warnings.length)
  const routes = report.affected_routes.length
  const targetChangedIds = new Set(report.changed_symbols
    .filter((symbol) => symbol.change_type !== 'deleted')
    .map((symbol) => symbol.id))
  const baseChangedIds = new Set(report.changed_symbols
    .filter((symbol) => symbol.change_type === 'deleted')
    .map((symbol) => symbol.id))
  const displayPaths = [...report.evidence_paths].sort(
    (left, right) => Number(right.source === 'base') - Number(left.source === 'base'),
  )
  const testFiles = (
    <Section
      title="Test files to run"
      description="Ranked: edited tests, then tests reached through calls, then files that only import the changed code."
      items={report.test_suggestions || []}
      collapseAfter={5}
      moreLabel="test files"
      emptyText="No test files found."
      renderItem={(item) => (
        <>
          <code>{item.path}</code>
          <span className="detail">{describeSuggestion(item)}</span>
        </>
      )}
    />
  )
  return (
    <div className="report">
      {report.pull_request ? <PullRequestHeading pull={report.pull_request} /> : (
        <div className="report-heading">
          <div>
            <p className="eyebrow">Analysis result</p>
            <h2>Potential impact</h2>
          </div>
          <p className="commit-pair">
            <span><span className="commit-label">Older</span> <code>{report.base_commit}</code></span>
            <span><span className="commit-label">Newer</span> <code>{report.target_commit}</code></span>
          </p>
        </div>
      )}
      {hasDetails && (
        <details className="report-details">
          <summary>Details and limits{report.import_root_detected && ` · imports read from ${report.import_root}/`}{warnings.length > 0 && ` · ${warnings.length} FastAPI ${warnings.length === 1 ? 'declaration' : 'declarations'} not fully traced`}</summary>
          {report.pull_request && <PullRequestCommits pull={report.pull_request} />}
          {report.import_root && !report.import_root_detected && <p>Python import root: <code>{report.import_root}</code></p>}
          {report.import_root_detected && <p>{`Imports are read from ${report.import_root}/, because ${report.import_root_detected.imports} of them, such as `}<code>{report.import_root_detected.example}</code>{', only resolve there. To change this, set the Python import root in a new analysis.'}</p>}
          {warnings.length > 0 && <>
            <p>Some FastAPI declarations could not be fully traced. Routes or dependencies may be missing.</p>
            <Section title="Analysis limitations" items={warnings} collapseAfter={3} moreLabel="limitations"
              renderItem={(item) => <><code>{item.path}:{item.line}</code> ({item.source === 'base' ? 'older version' : 'newer version'})<p>{item.message}</p></>} />
          </>}
        </details>
      )}
      {!hasChanges && (
        <div className="report-explainer">
          <p><strong>No changed Python functions or methods detected.</strong> Other changes may still need review.</p>
          <p>Class attributes, module-level code, documentation, and non-Python files can change without appearing here.</p>
        </div>
      )}
      {report.import_root_hint && !report.import_root && (
        <div className="import-hint" role="note">
          <p><strong>Try the Python import root <code>{report.import_root_hint.folder}</code>.</strong>{' '}
            {report.import_root_hint.imports} imports in this project, such as <code>{report.import_root_hint.example}</code>, only resolve from inside <code>{report.import_root_hint.folder}/</code>. ImpactLens could not follow them from the repository root, so test files may be missing.</p>
          {onUseImportRoot && <button type="button" onClick={() => onUseImportRoot(report.import_root_hint.folder)}>Analyze again with import root {report.import_root_hint.folder}</button>}
        </div>
      )}
      {report.analysis_errors?.length > 0 && (
        <div className="analysis-notice">
          <p className="caution">Some files could not be analyzed. Results may be incomplete.</p>
          <Section
            title="Files not analyzed"
            items={report.analysis_errors}
            renderItem={(item) => (
              <><code>{item.path}</code><span className="detail">{item.source} version: {item.error}</span></>
            )}
          />
        </div>
      )}
      {report.evidence_limit && (
        <div className="analysis-notice">
          <p className="caution">ImpactLens stopped listing impact paths after reaching its limit of {report.evidence_limit.limit} {report.evidence_limit.resource}, so some paths are missing from the map. Changed code, callers, routes, and tests are complete.</p>
        </div>
      )}
      {(hasChanges || report.changed_python_files?.length > 0) && <div className="view-bar analysis-detail" ref={detail} tabIndex={-1}>
        <div className="view-switch" role="group" aria-label="Result view">
        <button type="button" aria-pressed={view === 'tests'} onClick={() => setView('tests')}>Test map</button>
        {hasChanges && <button type="button" aria-pressed={view === 'map'} onClick={() => setView('map')}>Call paths</button>}
        <button type="button" aria-pressed={view === 'report'} onClick={() => setView('report')}>{routes > 0 ? `Report (${routes} ${routes === 1 ? 'route' : 'routes'})` : 'Report'}</button>
        </div>
        <p>Read from source code, not run. A link means a test may be affected, not that it fails.</p>
      </div>}
      {view === 'tests' && (hasChanges || report.changed_python_files?.length > 0) && <TestMap report={report} />}
      {hasChanges && view === 'map' && <ImpactMap key={mapFocus?.requestId || 0} report={report} initialFocus={mapFocus} />}
      {!hasChanges && report.changed_python_files?.length > 0 && view === 'report' && testFiles}
      {hasChanges && view === 'report' && (
        <>
          <ReviewBrief report={report} onExplore={explore} />
          <div className="changes-grid">
            <Section
              className="changes-section"
              title="Changes in this comparison"
              description="Functions and methods, including tests, whose Python code differs between the two versions."
              items={report.changed_symbols}
              renderItem={(symbol) => (
                <>
                  <SymbolLabel identifier={symbol.id} />
                  <span className="detail">
                    {isTestIdentifier(symbol.id) ? 'Test code · ' : ''}
                    {symbol.change_type === 'added' ? 'Added' : symbol.change_type === 'deleted' ? 'Deleted' : 'Changed'}
                  </span>
                  {(symbol.changed_lines?.length > 0 || symbol.removed_lines?.length > 0) && (
                    <details className="line-details">
                      <summary>Show line numbers</summary>
                      {symbol.changed_lines?.length > 0 && (
                        <span className="detail">Newer version: {symbol.changed_lines.join(', ')}</span>
                      )}
                      {symbol.removed_lines?.length > 0 && (
                        <span className="detail">Older version, removed lines: {symbol.removed_lines.join(', ')}</span>
                      )}
                    </details>
                  )}
                </>
              )}
            />
          </div>
          {testFiles}
          <h3 className="group-heading">Possible effects in the newer version</h3>
          <ImpactSummary report={report} evidencePaths={report.evidence_paths}
            changedIds={targetChangedIds} />
          {baseChangedIds.size > 0 && (
            <>
              <h3 className="group-heading">What used to depend on deleted code</h3>
              <p className="caution">
                These links come from the older version. The callers, routes, and tests
                may no longer exist in the newer version.
              </p>
              <ImpactSummary report={report.historical_impact} evidencePaths={report.evidence_paths}
                historical changedIds={baseChangedIds} />
            </>
          )}
          <CallerPaths paths={displayPaths} hasDeletedCode={baseChangedIds.size > 0} />
        </>
      )}
    </div>
  )
}

export default function App() {
  const [form, setForm] = useState(initialForm)
  const [mode, setMode] = useState('pull_request')
  const [report, setReport] = useState(null)
  const [error, setError] = useState('')
  const [linkError, setLinkError] = useState('')
  const [loading, setLoading] = useState(false)
  const [submitted, setSubmitted] = useState(null)
  const [editing, setEditing] = useState(false)
  const result = useRef(null)
  const showForm = !report || editing
  useEffect(() => {
    if (!report) return
    window.scrollTo(0, 0)
    result.current?.focus({ preventScroll: true })
  }, [report])

  function toggleForm() {
    if (editing) {
      setMode(submitted.mode)
      setForm(submitted.form)
      setLinkError('')
    }
    setEditing(!editing)
  }

  function updateField(event) {
    setForm({ ...form, [event.target.name]: event.target.value })
    if (event.target.name === 'pull_request_url') setLinkError('')
  }

  function submitForm(event) {
    event.preventDefault()
    analyze({ mode, form })
  }

  async function analyze(request) {
    const { mode, form } = request
    setError('')
    const importRoot = form.import_root.trim()
    let path = '/analyze'
    let payload
    if (mode === 'pull_request') {
      const problem = pullRequestLinkError(form.pull_request_url)
      if (problem) { setLinkError(problem); return }
      path = '/analyze-pull-request'
      payload = { pull_request_url: form.pull_request_url.trim() }
    } else {
      payload = {
        repository: form.repository.trim(),
        base_commit: form.base_commit.trim(),
        target_commit: form.target_commit.trim(),
      }
    }
    if (importRoot) payload.import_root = importRoot
    setReport(null)
    setEditing(false)
    setMode(mode)
    setForm(form)
    setSubmitted(request)
    setLoading(true)
    try {
      setReport(await requestAnalysis(payload, fetch, path))
    } catch (caught) {
      setError(caught.message || 'Could not reach the API')
    } finally {
      setLoading(false)
    }
  }

  return (
    <main className="page">
      <header className="site-header">
        <strong>ImpactLens</strong>
        <span className="brand-subtitle">Python change analysis</span>
        {report && <button type="button" className="header-action" aria-expanded={editing} onClick={toggleForm}>{editing ? 'Cancel' : 'New analysis'}</button>}
      </header>

      <div className={report ? 'visually-hidden' : 'intro'}>
        <h1>Which tests does this pull request need?</h1>
        <p>Paste a public GitHub pull request to see the Python code it changes and the tests connected to it.</p>
      </div>

      {showForm && <form className="analysis-form" onSubmit={submitForm} noValidate>
        <div className="mode-switch" role="group" aria-label="What to compare">
          <button type="button" aria-pressed={mode === 'pull_request'} onClick={() => setMode('pull_request')}>Pull request link</button>
          <button type="button" aria-pressed={mode === 'commits'} onClick={() => setMode('commits')}>Two commits</button>
        </div>
        {mode === 'pull_request' ? (
          <div>
            <label htmlFor="pull_request_url">GitHub pull request</label>
            <input
              id="pull_request_url"
              name="pull_request_url"
              type="url"
              placeholder={PULL_REQUEST_EXAMPLE}
              value={form.pull_request_url}
              onChange={updateField}
              aria-invalid={Boolean(linkError)}
              aria-describedby={linkError ? 'pull-request-error' : 'pull-request-help'}
            />
            {linkError
              ? <p className="field-error" id="pull-request-error">{linkError}</p>
              : <p className="field-help" id="pull-request-help">Public repositories only.</p>}
          </div>
        ) : (
          <>
            <label htmlFor="repository">GitHub repository</label>
            <input
              id="repository"
              name="repository"
              type="url"
              placeholder="https://github.com/owner/repository"
              value={form.repository}
              onChange={updateField}
              required
            />
            <div className="commit-fields">
              <div>
                <label htmlFor="base_commit">Older commit (base)</label>
                <input
                  id="base_commit"
                  name="base_commit"
                  placeholder="Older commit SHA"
                  value={form.base_commit}
                  onChange={updateField}
                  required
                />
              </div>
              <div>
                <label htmlFor="target_commit">Newer commit (target)</label>
                <input
                  id="target_commit"
                  name="target_commit"
                  placeholder="Newer commit SHA"
                  value={form.target_commit}
                  onChange={updateField}
                  required
                />
              </div>
            </div>
          </>
        )}
        <details className="import-root-field" open={Boolean(form.import_root) || undefined}>
          <summary>Advanced</summary>
          <label htmlFor="import_root">Python import root <span className="optional">(optional)</span></label>
          <input
            id="import_root"
            name="import_root"
            value={form.import_root}
            onChange={updateField}
            aria-describedby="import-root-help"
          />
          <p className="field-help" id="import-root-help">The folder imports start from, if it is not the repository root. For example, <code>backend</code> when <code>backend/app/main.py</code> is imported as <code>app.main</code>. Leave it empty to let ImpactLens choose, or enter <code>.</code> for the repository root.</p>
        </details>
        <button type="submit" disabled={loading}>
          {loading ? 'Analyzing…' : (mode === 'pull_request' ? 'Map this pull request' : 'Analyze changes')}
        </button>
        {loading && <p className="field-help" role="status">Downloading the repository and reading its Python files. This usually takes 10 to 40 seconds.</p>}
        {error && <p className="error" role="alert">{error}</p>}
      </form>}

      {report && <div ref={result} tabIndex={-1} className="result"><Report key={JSON.stringify([report.resolved_commits, report.import_root])} report={report} initialView="tests"
        onUseImportRoot={(folder) => analyze({ ...submitted, form: { ...submitted.form, import_root: folder } })} /></div>}
    </main>
  )
}
