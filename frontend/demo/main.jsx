import { createRoot } from 'react-dom/client'
import Demo, { exampleFor } from './Demo.jsx'
import '../src/styles.css'
import '../src/subway.css'
import './demo.css'

const root = createRoot(document.getElementById('root'))

async function show() {
  const example = exampleFor(window.location.hash)
  root.render(<Demo example={example} />)
  let result
  try {
    const response = await fetch(`./reports/${example.id}.json`)
    if (!response.ok) throw new Error(response.statusText)
    result = { report: await response.json() }
  } catch {
    result = { error: 'This example could not be loaded. Reload the page to try again.' }
  }
  // Another example may have been chosen while this one was loading.
  if (exampleFor(window.location.hash) === example) root.render(<Demo example={example} {...result} />)
}

window.addEventListener('hashchange', show)
show()
