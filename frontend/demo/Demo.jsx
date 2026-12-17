import { Report } from '../src/App.jsx'
import examples from './examples.json'

const REPOSITORY = 'https://github.com/jasonorjasor/ImpactLens'

/** The example named in the page address, or the first one. */
export function exampleFor(hash) {
  return examples.find((item) => `#${item.id}` === hash) || examples[0]
}

export default function Demo({ example, report, error }) {
  return (
    <main className="page">
      <header className="site-header">
        <strong>ImpactLens</strong>
        <span className="brand-subtitle">Python change analysis</span>
        <a className="demo-source" href={REPOSITORY}>Source code</a>
      </header>
      <div className="intro">
        <h1>Which tests does this pull request need?</h1>
        <p>ImpactLens reads a Python pull request and maps the tests connected to it, with the lines of code in between. These are real pull requests, analyzed in advance. To analyze your own, <a href={`${REPOSITORY}#install-locally`}>run it on your computer</a>.</p>
      </div>
      <nav className="demo-examples" aria-label="Example pull requests">
        {examples.map((item) => (
          <a key={item.id} href={`#${item.id}`} aria-current={item.id === example.id ? 'true' : undefined}>
            <strong>{item.title}</strong>
            <span>{item.summary}</span>
          </a>
        ))}
      </nav>
      {error && <p className="error" role="alert">{error}</p>}
      {!error && !report && <p role="status">Loading the example.</p>}
      {report && <div className="result"><Report key={example.id} report={report} initialView="tests" /></div>}
    </main>
  )
}
