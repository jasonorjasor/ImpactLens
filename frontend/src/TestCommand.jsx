import { useState } from 'react'
import { suggestedTestCommand } from './reviewBrief.js'

/** The command that runs these test files. The shell matters only when a path needs different quoting. */
export default function TestCommand({ paths, total = paths.length }) {
  const [shell, setShell] = useState('powershell')
  const [status, setStatus] = useState('')
  const command = suggestedTestCommand(paths, shell)
  const sameInBoth = command === suggestedTestCommand(paths, shell === 'powershell' ? 'posix' : 'powershell')

  async function copy() {
    try {
      await navigator.clipboard.writeText(command)
      setStatus('Copied.')
    } catch {
      setStatus('Could not copy. Select the command and copy it.')
    }
  }

  return <details className="test-command">
    <summary>Command to run {paths.length === 1 ? 'the first file' : paths.length < total ? `the first ${paths.length} files` : `all ${total} files`}</summary>
    {command ? <>
      {!sameInBoth && <label>Shell <select value={shell} onChange={(event) => { setShell(event.target.value); setStatus('') }}>
        <option value="powershell">PowerShell</option>
        <option value="posix">Bash / zsh</option>
      </select></label>}
      <textarea aria-label="Command" readOnly value={command} rows={2} onFocus={(event) => event.currentTarget.select()} />
      <button type="button" onClick={copy}>Copy</button> <span role="status">{status}</span>
      <p>Run it from the repository root, at the newer version. It does not replace your full test suite.</p>
    </> : <p>These paths do not fit into one command. Run the listed files yourself.</p>}
  </details>
}
