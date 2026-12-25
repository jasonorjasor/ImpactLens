import Brand from './Brand.jsx'
import { useEffect, useRef, useState } from 'react'
import { requestAnalysis } from './api.js'
import PullRequestHeading, { PullRequestCommits } from './PullRequestSummary.jsx'
import ReportView, { Section } from './ReportView.jsx'
import SubwayView from './SubwayView.jsx'
import TestMap from './TestMap.jsx'
import { PULL_REQUEST_EXAMPLE, pullRequestLinkError } from './pullRequest.js'

const initialForm = {
  pull_request_url: '',
  repository: '',
  base_commit: '',
  target_commit: '',
  import_root: '',
}

export function Report({ report, initialView = 'tests', onUseImportRoot }) {
  const [view, setView] = useState(initialView)
  const [subway, setSubway] = useState({ map: report.subway })
  const [mapFocus, setMapFocus] = useState(null)
  const detail = useRef(null)
  function explore(focus) {
    setMapFocus(focus)
    setView('tests')
    detail.current?.focus({ preventScroll: true })
    detail.current?.scrollIntoView({ block: 'start' })
  }
  const hasChanges = report.changed_symbols.length > 0
  const warnings = report.analysis_warnings || []
  const hasDetails = Boolean(report.pull_request || report.import_root || warnings.length)
  const routes = report.affected_routes.length
  const hasMap = hasChanges || report.changed_python_files?.length > 0
  const hasSubway = Boolean(report.subway) || (report.subway_available && hasChanges)
  async function drawSubway() {
    setSubway({ loading: true })
    try {
      setSubway({ map: await requestAnalysis({
        repository: report.repository_url,
        base_commit: report.resolved_commits.base,
        target_commit: report.resolved_commits.target,
        ...(report.import_root && { import_root: report.import_root }),
      }, fetch, '/analyze-subway') })
    } catch (caught) {
      setSubway({ error: caught.message })
    }
  }
  return (
    <div className="report">
      <div className="report-top" ref={detail} tabIndex={-1}>
        {report.pull_request ? <PullRequestHeading pull={report.pull_request} /> : <div className="pull-summary">
          <h2 className="pull-title">Changes between two commits</h2>
          <p className="commit-pair"><code>{report.base_commit}</code> → <code>{report.target_commit}</code></p>
        </div>}
        {hasMap && <div className="view-switch" role="group" aria-label="Result view">
          {hasSubway && <button type="button" aria-pressed={view === 'subway'} onClick={() => setView('subway')}>Subway</button>}
          <button type="button" aria-pressed={view === 'tests'} onClick={() => setView('tests')}>Map</button>
          <button type="button" aria-pressed={view === 'report'} onClick={() => setView('report')}>{routes > 0 ? `List (${routes} ${routes === 1 ? 'route' : 'routes'})` : 'List'}</button>
        </div>}
      </div>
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
      {hasMap && (view === 'subway' ? <SubwayView {...subway} report={report} onDraw={drawSubway} onShowTests={() => setView('tests')} />
        : view === 'tests' ? <TestMap report={report} focus={mapFocus} /> : <ReportView report={report} onExplore={explore} />)}
      {hasMap && view !== 'subway' && <p className="report-caution">Read from source code, not run. A link means a test may be affected, not that it fails.</p>}
      {hasDetails && (
        <details className="report-details">
          <summary>Details and limits{report.import_root_detected && ` · imports read from ${report.import_root}/`}{warnings.length > 0 && ` · ${warnings.length} FastAPI ${warnings.length === 1 ? 'declaration' : 'declarations'} not fully traced`}</summary>
          {report.pull_request && <PullRequestCommits pull={report.pull_request} />}
          {report.import_root && !report.import_root_detected && <p>Python import root: <code>{report.import_root}</code></p>}
          {report.import_root_detected && <p>{`Imports are read from ${report.import_root}/, because ${report.import_root_detected.imports} of them, such as `}<code>{report.import_root_detected.example}</code>{', only resolve there. To change this, set the Python import root in a new analysis.'}</p>}
          {warnings.length > 0 && <>
            <p>Some FastAPI declarations could not be fully traced. Routes or dependencies may be missing.</p>
            <Section title="Not fully traced" items={warnings} collapseAfter={3} moreLabel="limitations"
              renderItem={(item) => <><code>{item.path}:{item.line}</code> ({item.source === 'base' ? 'older version' : 'newer version'})<p>{item.message}</p></>} />
          </>}
        </details>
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
        <Brand />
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
