// Renders the film. Usage: node video/render.mjs OUTPUT_FOLDER [--chrome PATH] [--workers N] [--at SECONDS,SECONDS]
// Saves one JPEG for each frame, or only the frames named with --at. video/README.md has the next steps.
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const [folder, ...rest] = process.argv.slice(2)
const option = (name, fallback) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : fallback)
const chrome = option('--chrome', 'C:/Program Files/Google/Chrome/Application/chrome.exe')
const only = option('--at')
const workers = only ? 1 : Number(option('--workers', 6))
const root = resolve(fileURLToPath(import.meta.url), '../..')
const types = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png' }
const wait = (time) => new Promise((done) => { setTimeout(done, time) })
mkdirSync(folder, { recursive: true })

const server = createServer((request, response) => {
  const file = join(root, decodeURIComponent(new URL(request.url, 'http://localhost').pathname))
  try {
    if (!file.startsWith(root + sep)) throw new Error('outside')
    const body = readFileSync(file)
    response.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream' }).end(body)
  } catch { response.writeHead(404).end() }
})
await new Promise((done) => { server.listen(0, '127.0.0.1', done) })

async function worker(number) {
  const profile = mkdtempSync(join(tmpdir(), 'film-'))
  const browser = spawn(chrome, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' })
  try {
    let port
    for (let tries = 0; tries < 60 && !port; tries += 1) {
      await wait(200)
      try { [port] = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n') } catch { /* not started yet */ }
    }
    const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((item) => item.type === 'page')
    const socket = new WebSocket(page.webSocketDebuggerUrl)
    await new Promise((done) => { socket.onopen = done })
    const waiting = new Map()
    let id = 0
    socket.onmessage = ({ data }) => { const message = JSON.parse(data); waiting.get(message.id)?.(message); waiting.delete(message.id) }
    const run = (expression) => new Promise((done, fail) => {
      waiting.set(++id, ({ result }) => (result.exceptionDetails ? fail(new Error(result.exceptionDetails.exception?.description)) : done(result.result.value)))
      socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }))
    })
    await run(`location.href = 'http://127.0.0.1:${server.address().port}/video/film.html?render'`)
    for (let tries = 0; tries < 100 && !(await run('Boolean(window.film)').catch(() => false)); tries += 1) await wait(100)
    await run("import('/video/film.js').then(() => true)")
    const total = await run('film.frames')
    const fps = 60
    const frames = only ? only.split(',').map((time) => Math.round(Number(time) * fps))
      : Array.from({ length: total }, (_, index) => index).filter((index) => index % workers === number)
    for (const frame of frames) {
      const picture = await run(`film.frame(${frame})`)
      writeFileSync(join(folder, `${String(frame).padStart(5, '0')}.jpg`), Buffer.from(picture.split(',')[1], 'base64'))
    }
    socket.close()
    return frames.length
  } finally { browser.kill() }
}
const done = await Promise.all(Array.from({ length: workers }, (_, number) => worker(number)))
server.close()
console.log(`Saved ${done.reduce((sum, count) => sum + count, 0)} frames to ${folder}`)
