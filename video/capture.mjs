// Retakes the app screens in shots/. Build the frontend first. The analysis answer is a saved report.
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const app = fileURLToPath(new URL('../frontend', import.meta.url))
const out = fileURLToPath(new URL('shots', import.meta.url))
const report = JSON.parse(readFileSync(`${app}/demo/public/reports/one-line.json`, 'utf8'))
report.subway_available = true
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }
const server = createServer((q, r) => {
  const path = q.url.split('?')[0]
  if (path.includes('analy')) { r.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(report)); return }
  try { r.writeHead(200, { 'Content-Type': types[extname(path)] || 'text/html' }).end(readFileSync(`${app}/dist${path === '/' ? '/index.html' : path}`)) } catch { r.writeHead(404).end() }
})
await new Promise((d) => server.listen(0, '127.0.0.1', d))
const wait = (ms) => new Promise((d) => setTimeout(d, ms))
const profile = mkdtempSync(join(tmpdir(), 'shots-'))
const chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' })
try {
  let port
  for (let i = 0; i < 60 && !port; i += 1) { await wait(200); try { [port] = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n') } catch { /* starting */ } }
  const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((p) => p.type === 'page')
  const socket = new WebSocket(page.webSocketDebuggerUrl); await new Promise((d) => { socket.onopen = d })
  let id = 0; const waiting = new Map()
  socket.onmessage = ({ data }) => { const m = JSON.parse(data); waiting.get(m.id)?.(m); waiting.delete(m.id) }
  const send = (method, params = {}) => new Promise((d) => { waiting.set(++id, d); socket.send(JSON.stringify({ id, method, params })) })
  const run = async (expression) => { const m = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (m.result.exceptionDetails) throw new Error(JSON.stringify(m.result.exceptionDetails)); return m.result.result.value }
  const shot = async (name) => writeFileSync(`${out}/${name}.png`, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'))
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 760, deviceScaleFactor: 2, mobile: false })
  await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` }); await wait(1200)
  const boxes = `(q) => { const r = document.querySelector(q)?.getBoundingClientRect(); return r && [r.x, r.y, r.width, r.height].map(Math.round) }`
  await shot('empty')
  await run(`(() => { const i = document.getElementById('pull_request_url'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'https://github.com/fastapi-users/fastapi-users/pull/1369'); i.dispatchEvent(new Event('input', { bubbles: true })) })()`); await wait(300)
  await shot('link'); console.log('input', await run(`(${boxes})('#pull_request_url')`), 'button', await run(`(${boxes})('.analysis-form button[type=submit]')`))
  await run(`document.querySelector('.analysis-form button[type=submit]').click()`); await wait(1500)
  console.log((await run('document.body.innerText')).slice(0, 700))
  await run(`[...document.querySelectorAll('.view-switch button')].find((b) => b.innerText === 'Subway')?.click()`); await wait(1500)
  console.log('start', await run(`(${boxes})('.is-start .subway-dot')`), await run('document.documentElement.scrollHeight'))
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1000, deviceScaleFactor: 2, mobile: false }); await wait(500)
  await shot('result'); console.log('start', await run(`(${boxes})('.is-start .subway-dot')`))
} finally { chrome.kill(); server.close() }
process.exit(0)
