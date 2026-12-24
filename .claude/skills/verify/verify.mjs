// Usage, from the repository root: node .claude/skills/verify/verify.mjs [lint] [python] [frontend] [app]
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { availableParallelism, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const root = resolve(import.meta.dirname, '../../..')
const frontend = join(root, 'frontend')
const python = [join(root, '.venv/Scripts/python.exe'), join(root, '.venv/bin/python')].find(existsSync) ?? 'python'
const scratch = mkdtempSync(join(tmpdir(), 'impactlens-verify-'))

const REPOSITORY = 'https://github.com/jasonorjasor/ImpactLens'
const CHANGED_CODE = ['d49b888e0f27b7a506f526148f573cd7f690e015', '2b1ccbbb5779a50a7f1dc473d45c26215eaab1ad']
const DOCS_ONLY = ['90c2aa7b79ab746479ca2bd3f556efe796bcb3c0', '2045fb5184543f52ef3ccb349b5a49a951524dfc']

function start(command, args, cwd = root) {
  const child = spawn(command, args, { cwd, windowsHide: true })
  child.output = ''
  child.stdout.on('data', data => { child.output += data })
  child.stderr.on('data', data => { child.output += data })
  child.done = new Promise(finish => {
    child.on('error', error => { child.output += error.message; finish(1) })
    child.on('close', finish)
  })
  return child
}

async function run(command, args, cwd) {
  const child = start(command, args, cwd)
  if (await child.done !== 0) throw new Error(child.output)
  return child.output
}

function expect(what, actual, wanted) {
  const [got, want] = [JSON.stringify(actual), JSON.stringify(wanted)]
  if (got !== want) throw new Error(`${what}: expected ${want}, got ${got}`)
}

const lint = async () => { await run(python, ['-m', 'ruff', 'check', '--no-cache']); return 'no rule broken' }

async function pythonTests() {
  const files = readdirSync(join(root, 'tests')).filter(name => /^test_.*\.py$/.test(name))
    .map(name => ({ path: `tests/${name}`, tests: readFileSync(join(root, 'tests', name), 'utf8').split('def test_').length }))
    .sort((a, b) => b.tests - a.tests)
  const count = Math.max(1, Math.min(6, Math.floor(availableParallelism() / 2)))
  const groups = Array.from({ length: count }, () => ({ tests: 0, paths: [] }))
  for (const file of files) {
    const smallest = groups.reduce((a, b) => (b.tests < a.tests ? b : a))
    smallest.tests += file.tests
    smallest.paths.push(file.path)
  }
  const results = await Promise.allSettled(groups.map((group, index) => run(python,
    ['-m', 'pytest', '-q', '-p', 'no:cacheprovider', `--basetemp=${join(scratch, `pytest-${index}`)}`, ...group.paths])))
  const failures = results.filter(result => result.status === 'rejected')
  if (failures.length) throw new Error(failures.map(result => result.reason.message).join('\n'))
  const passed = results.reduce((sum, result) => sum + Number(result.value.match(/(\d+) passed/)?.[1] ?? 0), 0)
  return `${passed} passed in ${files.length} files`
}

async function frontendTests() {
  const output = await run(process.execPath, ['--test'], frontend)
  return `${output.match(/pass (\d+)/)?.[1]} passed`
}

async function freePort() {
  const server = createServer()
  await new Promise(ready => server.listen(0, '127.0.0.1', ready))
  const { port } = server.address()
  await new Promise(closed => server.close(closed))
  return port
}

async function app() {
  await run(process.execPath, ['node_modules/vite/bin/vite.js', 'build'], frontend)
  const address = `http://127.0.0.1:${await freePort()}`
  const server = start(python, ['-m', 'uvicorn', 'impactlens.web:create_app', '--factory', '--workers', '1', '--port', address.split(':')[2]])
  const analyze = async ([base_commit, target_commit]) => {
    const response = await fetch(`${address}/analyze`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ repository: REPOSITORY, base_commit, target_commit }),
      signal: AbortSignal.timeout(130_000),
    })
    return { status: response.status, body: await response.json() }
  }
  try {
    let health
    for (let attempt = 0; attempt < 60 && !health && server.exitCode === null; attempt++) {
      health = await fetch(`${address}/health`).then(response => response.json()).catch(() => sleep(500))
    }
    expect('health', health, { status: 'ok' })
    expect('page loads', (await (await fetch(address)).text()).includes('id="root"'), true)

    const [changed, docs] = await Promise.all([analyze(CHANGED_CODE), analyze(DOCS_ONLY)])
    expect(`code change (${changed.body.detail ?? 'no error'})`, changed.status, 200)
    expect('changed functions', changed.body.changed_symbols.length, 7)
    expect('caller paths', changed.body.evidence_paths.length, 3)
    expect('test to run first', changed.body.test_suggestions[0]?.path, 'tests/test_api.py')
    expect('analysis errors', changed.body.analysis_errors, [])

    expect(`docs-only change (${docs.body.detail ?? 'no error'})`, docs.status, 200)
    expect('docs-only changed functions', docs.body.changed_symbols, [])
    expect('docs-only suggestions', docs.body.test_suggestions, [])

    expect('unknown commit is refused', (await analyze([CHANGED_CODE[0], 'f'.repeat(40)])).status, 400)
    return 'real change, docs-only change, and unknown commit all answered correctly'
  } catch (error) {
    throw new Error(`${error.message}\n--- server log\n${server.output}`)
  } finally {
    server.kill()
    await server.done
  }
}

const checks = { lint, python: pythonTests, frontend: frontendTests, app }
const chosen = process.argv.slice(2)
const unknown = chosen.filter(name => !Object.hasOwn(checks, name))
if (unknown.length) {
  console.error(`Unknown check: ${unknown.join(', ')}. Choose from: ${Object.keys(checks).join(', ')}`)
  process.exit(2)
}

const results = await Promise.all((chosen.length ? chosen : Object.keys(checks)).map(async name => {
  const began = Date.now()
  const seconds = () => `${Math.round((Date.now() - began) / 1000)}s`
  try {
    const detail = await checks[name]()
    console.log(`PASS  ${name} (${seconds()}): ${detail}`)
    return true
  } catch (error) {
    console.log(`FAIL  ${name} (${seconds()})\n${error.message.split('\n').slice(-60).join('\n')}\n`)
    return false
  }
}))
rmSync(scratch, { recursive: true, force: true, maxRetries: 5 })
process.exitCode = results.every(Boolean) ? 0 : 1
