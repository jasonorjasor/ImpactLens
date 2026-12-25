import Brand from '../src/Brand.jsx'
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
        <Brand />
        <span className="brand-subtitle">Python change analysis</span>
        <a className="demo-source" href={REPOSITORY}>Source code</a>
      </header>
      <div className="demo-top">
      <div className="intro">
        <h1>See what a Python change affects</h1>
        <p>Follow a change into the code that uses it, and on to the tests to run. <a href={`${REPOSITORY}#try-it-on-your-own-code`}>Map your own</a></p>
      </div>
      <nav className="demo-examples" aria-label="Example pull requests">
        {examples.map((item) => (
          <a key={item.id} href={`#${item.id}`} aria-current={item.id === example.id ? 'true' : undefined}>
            {item.title}
          </a>
        ))}
      </nav>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {!error && !report && <p role="status">Loading the example.</p>}
      {report && <div className="result"><Report key={example.id} report={report} initialView={report.subway ? 'subway' : 'tests'} /></div>}
    </main>
  )
}
