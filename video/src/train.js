// A ride along one real line of the map, then the view from above. Drawn only from the time.
import * as THREE from 'three'
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js'
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js'
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js'
import { CHECKS, FAKE, FIND, RIDE } from './cues.js'
import { EVIDENCE } from './evidence.js'
import { COLORS, FONT, clamp, hash, lerp, out, ramp, smooth } from './util.js'

const V = (x, y, z) => new THREE.Vector3(x, y, z)
class Track {
  constructor(points, radius = 9) {
    const list = [V(points[0][0], 0, points[0][1])]
    for (let i = 1; i < points.length - 1; i += 1) {
      const [a, b, c] = [points[i - 1], points[i], points[i + 1]].map(([x, z]) => V(x, 0, z))
      const cut = Math.min(radius, a.distanceTo(b) / 2, b.distanceTo(c) / 2)
      const p = b.clone().lerp(a, cut / a.distanceTo(b)), q = b.clone().lerp(c, cut / b.distanceTo(c))
      for (let k = 0; k <= 16; k += 1) { const m = k / 16; list.push(p.clone().lerp(b, m).lerp(b.clone().lerp(q, m), m)) }
    }
    const end = points.at(-1); list.push(V(end[0], 0, end[1]))
    this.points = [list[0]]; this.far = [0]
    for (let i = 1; i < list.length; i += 1) {
      const gap = list[i].distanceTo(list[i - 1]); if (gap < 1e-4) continue
      const parts = Math.ceil(gap / 1.2)
      for (let k = 1; k <= parts; k += 1) { this.points.push(list[i - 1].clone().lerp(list[i], k / parts)); this.far.push(this.far.at(-1) + gap / parts) }
    }
    this.length = this.far.at(-1)
  }
  at(s) {
    const d = clamp(s, 0, this.length); let i = this.far.findIndex((f) => f >= d); i = Math.max(1, i)
    const k = (d - this.far[i - 1]) / (this.far[i] - this.far[i - 1])
    const pos = this.points[i - 1].clone().lerp(this.points[i], k)
    const dir = this.points[i].clone().sub(this.points[i - 1]).normalize()
    return { pos: pos.addScaledVector(dir, s - d), dir }
  }
}
const LEAD = 60
const ride = new Track([[-LEAD, 0], [30, 0], [42, 9], [74, 9], [86, 0], [128, 0]])
const LINES = [
  { color: COLORS.green, y: 0.02, from: 0, path: [[0, 0], [7, 0], [41, -36], [106, -36]], stops: [['Make an email check pass', 60], ['Ask to check an email', 106, 1]] },
  { color: COLORS.yellow, y: 0.05, from: 0, path: [[0, 0], [8, 0], [26, -18], [106, -18]], stops: [['Make a reset pass', 48], ['Ask for a new password', 106, 1]] },
  { color: COLORS.pink, y: 0.08, from: 62, path: [[56, 26], [60, 26], [73, 40], [106, 40]], stops: [['Link another site account', 106, 1]] },
  { color: COLORS.purple, y: 0.1, from: 0, path: [[0, 0], [9, 0], [33, 26], [106, 26]], stops: [['Make a social sign-in pass', 52], ['Start a social sign-in', 106, 1]] },
  { color: COLORS.teal, y: 0.12, from: 92, path: [[90, 0], [94, 0], [106, 13], [128, 13]], stops: [['Sign in with another site', 128, 1]] },
  { color: COLORS.blue, y: 0.16, from: 0, path: [[0, 0], [30, 0], [42, 9], [74, 9], [86, 0], [128, 0]], stops: [['Make a sign-in pass', 56], ['Hand out the sign-in pass', 90], ['Log in', 128, 1]] },
]
const RED = new THREE.Color(COLORS.red), front = { value: -10 }, shown = { value: 999 }

function ribbon(track, width, height, y, material, base) {
  const shape = [[-width / 2, 0], [-width / 2, height * 0.6], [-width / 2 + 0.25, height], [width / 2 - 0.25, height], [width / 2, height * 0.6], [width / 2, 0]]
  const position = [], far = [], index = [], n = shape.length
  track.points.forEach((p, i) => {
    const dir = track.points[Math.min(i + 1, track.points.length - 1)].clone().sub(track.points[Math.max(i - 1, 0)]).normalize(), side = V(-dir.z, 0, dir.x)
    shape.forEach(([a, b]) => { position.push(p.x + side.x * a, y + b, p.z + side.z * a); far.push(base + track.far[i]) })
    if (i) for (let k = 0; k < n - 1; k += 1) { const a = (i - 1) * n + k, b = i * n + k; index.push(a, a + 1, b, a + 1, b + 1, b) }
  })
  const flat = new THREE.BufferGeometry()
  flat.setAttribute('position', new THREE.Float32BufferAttribute(position, 3)); flat.setAttribute('far', new THREE.Float32BufferAttribute(far, 1)); flat.setIndex(index)
  const geometry = flat.toNonIndexed(); geometry.computeVertexNormals()
  const mesh = new THREE.Mesh(geometry, material); mesh.receiveShadow = true
  return mesh
}
function paint(color, glow) {
  const material = new THREE.MeshStandardMaterial({ color, roughness: 0.55, side: THREE.DoubleSide })
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { uFront: front, uShown: shown, uRed: { value: RED }, uGlow: { value: glow } })
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nattribute float far; varying float vFar;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvFar = far;')
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uFront, uGlow, uShown; uniform vec3 uRed; varying float vFar;')
      .replace('#include <color_fragment>', '#include <color_fragment>\nif (vFar > uShown || (vFar > -1.0 && vFar < 6.0)) discard; float tip = exp(-abs(uShown - vFar) * 0.5); float hit = smoothstep(vFar - 1.0, vFar + 1.0, uFront); diffuseColor.rgb = mix(diffuseColor.rgb, uRed, hit);')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\nfloat edge = exp(-abs(uFront - vFar) * 0.28); totalEmissiveRadiance += diffuseColor.rgb * uGlow + uRed * edge * 1.6 + vec3(1.0, 0.95, 0.8) * tip * 1.5;')
  }
  return material
}
function sign(name, color) {
  const canvas = document.createElement('canvas'); canvas.width = 2048; canvas.height = 384
  const g = canvas.getContext('2d')
  g.fillStyle = '#f7f7f4'; g.fillRect(0, 0, 2048, 384); g.fillStyle = color; g.fillRect(0, 318, 2048, 66)
  g.fillStyle = '#15171c'; g.textAlign = 'center'; g.textBaseline = 'middle'
  let size = 210; do { g.font = `700 ${size}px ${FONT}`; size -= 6 } while (g.measureText(name).width > 1880)
  g.fillText(name, 1024, 170)
  const map = new THREE.CanvasTexture(canvas); map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 16
  return map
}

export function trainScene(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true })
  renderer.setPixelRatio(1); renderer.setSize(1920, 1080, false)
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap
  renderer.toneMapping = THREE.NeutralToneMapping; renderer.toneMappingExposure = 1.12
  const scene = new THREE.Scene(), night = new THREE.Color('#111827')
  scene.background = night; scene.fog = new THREE.Fog(night, 40, 150)
  const camera = new THREE.PerspectiveCamera(46, 16 / 9, 0.3, 600)
  scene.add(new THREE.HemisphereLight('#8fb0ff', '#1b2030', 1.5))
  const moon = new THREE.DirectionalLight('#fff0d8', 2.6); moon.castShadow = true; moon.shadow.mapSize.set(4096, 4096)
  Object.assign(moon.shadow.camera, { left: -48, right: 48, top: 48, bottom: -48, near: 1, far: 220 }); moon.shadow.bias = -0.0006; moon.shadow.normalBias = 0.05
  scene.add(moon, moon.target)
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(900, 900), new THREE.MeshStandardMaterial({ color: '#1a2233', roughness: 0.95 }))
  ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground)

  // One building for each of the 88 Python files in the project.
  const tracks = [ride, ...LINES.map((line) => new Track(line.path))]
  const windows = document.createElement('canvas'); windows.width = windows.height = 256
  const w = windows.getContext('2d'); w.fillStyle = '#000'; w.fillRect(0, 0, 256, 256)
  for (let i = 0; i < 64; i += 1) { const lit = hash(i * 13 + 5); w.fillStyle = lit > 0.62 ? '#ffc86a' : lit > 0.5 ? '#6b7fa8' : '#10141d'; w.fillRect((i % 8) * 32 + 9, Math.floor(i / 8) * 32 + 8, 14, 17) }
  const lights = new THREE.CanvasTexture(windows); lights.wrapS = lights.wrapT = THREE.RepeatWrapping; lights.colorSpace = THREE.SRGBColorSpace; lights.anisotropy = 8
  const wall = new THREE.MeshStandardMaterial({ color: '#2b3650', roughness: 0.85, emissive: '#fff', emissiveMap: lights, emissiveIntensity: 0.75 })
  const roof = new THREE.MeshStandardMaterial({ color: '#34415f', roughness: 0.9 })
  const placed = []
  for (let i = 0; placed.length < 88 && i < 6000; i += 1) {
    const x = -46 + hash(i * 3) * 215, z = -78 + hash(i * 3 + 1) * 156, size = 5 + hash(i * 3 + 2) * 5
    if (ride.points.some((p) => Math.hypot(p.x - x, p.z - z) < size * 0.75 + 11)) continue
    if (placed.some((b) => Math.hypot(b.x - x, b.z - z) < (b.size + size) * 0.78)) continue
    if (tracks.some((track) => track.points.some((p) => Math.hypot(p.x - x, p.z - z) < size * 0.75 + 4.6))) continue
    const inside = x > -5 && x < 135 && Math.abs(z) < 44, high = inside ? 2.5 + hash(i * 7) * 5 : 6 + hash(i * 7) * 17
    placed.push({ x, z, size })
    const box = new THREE.BoxGeometry(size, high, size), uv = box.attributes.uv
    for (let k = 0; k < uv.count; k += 1) uv.setXY(k, uv.getX(k) * Math.round(size / 1.3) / 8 + (i % 8) / 8, uv.getY(k) * Math.max(1, Math.round(high / 1.6)) / 8 + (i % 5) / 8)
    const mesh = new THREE.Mesh(box, [wall, wall, roof, roof, wall, wall]); mesh.position.set(x, high / 2, z); mesh.castShadow = mesh.receiveShadow = true; scene.add(mesh)
  }

  const lead = ribbon(new Track([[-LEAD, 0], [7, 0]]), 3, 0.3, 0, new THREE.MeshStandardMaterial({ color: '#4a546b', roughness: 0.8, side: THREE.DoubleSide }), -LEAD); scene.add(lead)
  const stations = [], gates = []
  const white = new THREE.MeshStandardMaterial({ color: '#fff', roughness: 0.6, emissive: '#fff', emissiveIntensity: 0.18 })
  const steel = new THREE.MeshStandardMaterial({ color: '#8d97ab', roughness: 0.5, metalness: 0.3 })
  function station(name, pos, dir, color, far, end, gantry) {
    const radius = end ? 4 : 3.1, rim = new THREE.MeshStandardMaterial({ color, roughness: 0.5, emissive: color, emissiveIntensity: 0.35 })
    const ring = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, 0.36, 64), rim), disc = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.7, radius * 0.7, 0.42, 64), white)
    for (const mesh of [ring, disc]) { mesh.position.copy(pos).setY(0.34); mesh.receiveShadow = true; scene.add(mesh) }
    if (gantry) {
      const gate = new THREE.Group(), width = 13
      for (const z of [-1, 1]) { const post = new THREE.Mesh(new THREE.BoxGeometry(0.32, 8.4, 0.32), steel); post.position.set(0, 4.2, z * width / 2); post.castShadow = true; gate.add(post) }
      const face = new THREE.MeshBasicMaterial({ map: sign(name, color), toneMapped: false }); face.color.setScalar(0.92)
      const plate = new THREE.Mesh(new THREE.BoxGeometry(0.25, 2.44, width), [steel, face, steel, steel, steel, steel]); plate.position.y = 7.4; plate.castShadow = true; gate.add(plate)
      gate.position.copy(pos); gate.rotation.y = -Math.atan2(dir.z, dir.x); scene.add(gate); gates.push(gate)
    }
    stations.push({ name, pos: pos.clone(), rim, meshes: [ring, disc], color: new THREE.Color(color), css: color, far, end })
  }
  LINES.forEach((line, number) => {
    const track = tracks[number + 1]
    scene.add(ribbon(track, 3, 0.3, line.y, paint(line.color, 0.3), line.from))
    for (const [name, x, end] of line.stops) {
      const i = track.points.findIndex((p) => p.x >= x - 0.01), spot = track.at(track.far[i])
      station(name, spot.pos, spot.dir, line.color, line.from + track.far[i], end, line.color === COLORS.blue)
    }
  })
  station('Make a timed pass', V(8, 0, 0), V(1, 0, 0), '#15171c', 0, 1, true)

  // The train.
  const body = new THREE.MeshStandardMaterial({ color: '#f4f5f7', roughness: 0.32, metalness: 0.15 }), stripe = new THREE.MeshStandardMaterial({ color: COLORS.blue, roughness: 0.4, emissive: COLORS.blue, emissiveIntensity: 0.35 })
  const glass = new THREE.MeshStandardMaterial({ color: '#0d1320', roughness: 0.15, metalness: 0.4 }), warm = new THREE.MeshStandardMaterial({ color: '#ffe3a8', emissive: '#ffcf7a', emissiveIntensity: 0.85 })
  const lamp = new THREE.MeshStandardMaterial({ color: '#fff', emissive: '#fff6dd', emissiveIntensity: 5 }), tail = new THREE.MeshStandardMaterial({ color: '#ff5a4a', emissive: '#ff3a2a', emissiveIntensity: 2.6 })
  const box = (x, y, z, material, r = 0.12) => new THREE.Mesh(new RoundedBoxGeometry(x, y, z, 5, r), material)
  const cars = [0, 1, 2, 3].map((number) => {
    const car = new THREE.Group(), add = (mesh, x, y, z) => { mesh.position.set(x, y, z); mesh.castShadow = true; car.add(mesh) }
    add(box(7.6, 2.7, 2.5, body, 0.55), 0, 2.05, 0); add(box(7.4, 0.34, 2.56, stripe), 0, 1.2, 0); add(box(6.6, 0.3, 1.7, steel), 0, 3.42, 0)
    for (const x of [-2.6, -0.9, 0.9, 2.6]) add(box(1.3, 0.85, 2.56, warm, 0.1), x, 2.35, 0)
    for (const x of [-2.4, 2.4]) add(box(1.7, 0.6, 2, glass), x, 0.72, 0)
    if (number === 0) { add(box(0.3, 1.15, 2, glass), 3.72, 2.35, 0); for (const z of [-0.85, 0.85]) add(box(0.16, 0.3, 0.46, lamp, 0.07), 3.8, 1.3, z) }
    if (number === 3) { add(box(0.3, 1.0, 1.7, glass), -3.72, 2.4, 0); for (const z of [-0.85, 0.85]) add(box(0.16, 0.3, 0.46, tail, 0.07), -3.8, 1.3, z) }
    scene.add(car); return car
  })
  const beam = new THREE.SpotLight('#ffe9bd', 480, 60, 0.42, 0.6, 1.7); scene.add(beam, beam.target)

  const target = new THREE.WebGLRenderTarget(1920, 1080, { type: THREE.HalfFloatType, samples: 4 })
  const composer = new EffectComposer(renderer, target)
  composer.addPass(new RenderPass(scene, camera)); composer.addPass(new UnrealBloomPass(new THREE.Vector2(1920, 1080), 0.32, 0.5, 0.92)); composer.addPass(new OutputPass())

  // A made-up connection, in pieces, for the checking scene.
  const fakeTrack = new Track([[56, 9], [59, 9], [69, 19], [90, 19]]), fakeStop = V(90, 0, 19), fakeParts = []
  const chalk = new THREE.MeshStandardMaterial({ color: '#c9d2e4', roughness: 0.7, emissive: '#8b97b0', emissiveIntensity: 0.3 })
  for (let s = 3; s < fakeTrack.length - 3; s += 2.7) {
    const { pos, dir } = fakeTrack.at(s), piece = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.34, 2.2), chalk)
    piece.rotation.order = 'YXZ'; piece.castShadow = true; scene.add(piece); fakeParts.push({ piece, pos, turn: -Math.atan2(dir.z, dir.x), k: s / fakeTrack.length })
  }
  const fakeDisc = new THREE.Mesh(new THREE.CylinderGeometry(3.1, 3.1, 0.5, 48), chalk); scene.add(fakeDisc); fakeParts.push({ piece: fakeDisc, pos: fakeStop, turn: 0, k: 1 })

  const beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.7, 90, 24, 1, true), new THREE.MeshBasicMaterial({ color: '#ffb52e', transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false }))
  beacon.position.set(8, 45, 0); scene.add(beacon)
  const spot = new THREE.PointLight('#ffb52e', 0, 60, 1.6); spot.position.set(8, 5, 0); scene.add(spot)
  const rings = FIND.rings.map(() => { const ring = new THREE.Mesh(new THREE.RingGeometry(0.94, 1, 96), new THREE.MeshBasicMaterial({ color: '#ffc658', transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide })); ring.rotation.x = -Math.PI / 2; ring.position.set(8, 0.7, 0); scene.add(ring); return ring })

  const STOP = LEAD + 132, travel = (t) => { // fast, then a smooth stop at "Log in"
    const go = 31.5, brake = 3.7, end = RIDE.stop
    if (t <= brake) return STOP - go * (end - brake) / 2 - go * (brake - t)
    const k = clamp((end - t) / (end - brake)); return STOP - go * (end - brake) / 2 * k * k
  }
  const above = (drift) => [V(78 + drift * 3, 119, 62 - drift * 3), V(78 + drift * 3, 0, -3)]

  function render(state) {
    const { pos, aim, fov = 46, fog = [160, 420], reveal = 999, wave = -12, fold = 0, focus = V(62, 0, 0), wide = 98, train = null, glow = 0, hub = 1, hubY = 0, fake = null, ringTime = null, time = 0 } = state
    cars.forEach((car, number) => {
      car.visible = train !== null; if (train === null) return
      const mid = train - 4 - number * 8, a = ride.at(mid - 2.4).pos, b = ride.at(mid + 2.4).pos
      car.position.copy(a).lerp(b, 0.5).setY(0.42 + 0.025 * Math.sin(time * 31 + number)); car.rotation.y = -Math.atan2(b.z - a.z, b.x - a.x)
    })
    beam.visible = lead.visible = train !== null
    if (train !== null) { beam.position.copy(ride.at(train).pos).setY(1.8); beam.target.position.copy(ride.at(train + 18).pos).setY(0) }
    moon.target.position.copy(focus); moon.position.copy(focus).add(V(-34, 62, 38))
    Object.assign(moon.shadow.camera, { left: -wide, right: wide, top: wide, bottom: -wide }); moon.shadow.camera.updateProjectionMatrix()
    beacon.visible = glow > 0; beacon.material.opacity = 0.8 * glow; spot.intensity = 900 * glow
    camera.position.copy(pos); camera.fov = fov; camera.updateProjectionMatrix(); camera.lookAt(aim)
    ;[scene.fog.near, scene.fog.far] = fog
    front.value = wave; shown.value = reveal
    gates.forEach((gate) => { gate.scale.y = Math.max(0.001, fold); gate.visible = fold > 0.01 })
    for (const stop of stations) {
      const first = stop.far === 0, age = first ? hub : clamp((reveal - stop.far + 2) / 9), pop = first ? hub : age < 1 ? 1 + 2.4 * (age - 1) ** 3 + 1.4 * (age - 1) ** 2 : 1
      stop.shown = age
      for (const mesh of stop.meshes) { mesh.visible = age > 0.01; mesh.scale.set(Math.max(0.01, pop), 1, Math.max(0.01, pop)); mesh.position.y = 0.34 + (first ? hubY : 0) }
      const hit = clamp((wave - stop.far) / 3), flash = Math.exp(-Math.max(0, wave - stop.far) / 12) * (hit > 0 ? 1 : 0)
      const color = stop.color.clone().lerp(RED, hit); stop.rim.color.copy(color); stop.rim.emissive.copy(color); stop.rim.emissiveIntensity = 0.35 + flash * 1.8
    }
    fakeParts.forEach(({ piece, pos: at, turn, k }, i) => {
      piece.visible = fake !== null && fake.grow > k - 0.02 && fake.fall < 1.4; if (!piece.visible) return
      const f = Math.max(0, fake.fall - hash(i * 5) * 0.35), kick = 1 - Math.exp(-f * 6)
      piece.position.set(at.x + kick * (hash(i) - 0.5) * 9, 0.3 + kick * 5 - f * f * 26, at.z + kick * (2 + hash(i + 40) * 7))
      piece.rotation.set(f * (hash(i + 9) - 0.5) * 9, turn + f * (hash(i + 3) - 0.5) * 5, f * (hash(i + 6) - 0.5) * 11)
    })
    rings.forEach((ring, i) => { const k = ringTime === null ? 0 : ramp(ringTime, FIND.rings[i], FIND.rings[i] + 1.7); ring.visible = k > 0 && k < 1; ring.scale.setScalar(4 + 34 * out(k, 0, 1)); ring.material.opacity = (1 - k) ** 1.5 })
    composer.render()
  }
  const place = (point) => { const p = point.clone().project(camera); return [(p.x + 1) * 960, (1 - p.y) * 540] }
  function names(g, alpha, wave = -12) {
    if (alpha <= 0) return
    stations.forEach((stop) => {
      if (stop.shown < 0.4) return
      const [x, y] = place(stop.pos.clone().setY(0.5)), red = wave > stop.far, right = stop.end && stop.far > 5
      g.globalAlpha = alpha * ramp(stop.shown, 0.4, 0.9); g.font = `600 ${stop.end ? 33 : 25}px ${FONT}`; g.textBaseline = 'middle'; g.textAlign = right ? 'left' : 'center'
      const tx = right ? x + 46 : x, ty = right ? y : y + (stop.end ? 60 : 46)
      g.lineJoin = 'round'; g.lineWidth = 9; g.strokeStyle = 'rgba(14,19,31,.88)'; g.strokeText(stop.name, tx, ty)
      g.fillStyle = red ? '#ff8d95' : '#fff'; g.fillText(stop.name, tx, ty)
    })
    g.globalAlpha = 1
  }
  const veil = (g, amount) => { const fade = g.createLinearGradient(0, 0, 0, 330); fade.addColorStop(0, `rgba(12,17,28,${0.85 * amount})`); fade.addColorStop(1, 'rgba(12,17,28,0)'); g.fillStyle = fade; g.fillRect(0, 0, 1920, 330) }
  const picture = (g) => { g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1; g.drawImage(canvas, 0, 0) }

  function city(g, t) {
    const k = smooth(t, -1.1, 3.6), d = ramp(t, 0, 4)
    render({ pos: V(lerp(13, 2, k), lerp(2.2, 47, k), lerp(9, 78, k)), aim: V(lerp(9, 34, k) + d * 2, lerp(3, 4, k), lerp(0, -4, k)), fov: 48, fog: [70, 290], reveal: -5, hub: 0, glow: 0.75 + 0.25 * Math.sin(t * Math.PI * 2 - 1), wide: 80, focus: V(30, 0, 0) })
    picture(g); veil(g, 1)
    say(g, t, 'This project has 88 Python files.', 160, 84, 0.35, 1.75)
    say(g, t, 'Which parts use that line?', 160, 84, 2, 99, '#ffc02e')
  }
  function find(g, t) {
    const k = smooth(t, -0.6, 1.6), d = ramp(t, 1, 4), land = FIND.land, fallen = clamp(t / land), bounce = t > land ? Math.exp(-(t - land) * 7) * Math.abs(Math.sin((t - land) * 11)) * 2.2 : 0
    const shake = t > land ? Math.exp(-(t - land) * 9) * 0.5 : 0
    render({ pos: V(lerp(40, -9 + d * 3, k), lerp(74, 13 - d, k) + shake * Math.sin(t * 90), lerp(50, 24 - d * 2, k)), aim: V(8, lerp(0, 2.6, k), 0), fov: 44, fog: [60, 230], reveal: -5, hub: 1, hubY: 42 * (1 - fallen * fallen) + bounce, glow: (1 - smooth(t, 0.85, 1.3)) * 0.8, ringTime: t, wide: 50, focus: V(8, 0, 0) })
    picture(g); veil(g, 1)
    say(g, t, 'First, it finds what changed.', 160, 84, 0.3, 99)
    const on = out(t, 1.5, 2); if (on > 0) {
      const [x, y] = place(V(8, 0.5, 0)); g.globalAlpha = on; g.textAlign = 'center'; g.textBaseline = 'alphabetic'
      g.strokeStyle = '#ffc02e'; g.lineWidth = 4; g.beginPath(); g.moveTo(x, y - 40); g.lineTo(x, y - 40 - 150 * on); g.stroke()
      const top = y - 330; g.fillStyle = '#ffc02e'; g.beginPath(); g.roundRect(x - 290, top, 580, 140, 16); g.fill()
      g.fillStyle = '#15171c'; g.font = '700 62px Consolas'; g.fillText('generate_jwt', x, top + 68); g.font = `600 32px ${FONT}`; g.fillText('fastapi_users/jwt.py', x, top + 114); g.globalAlpha = 1
    }
  }
  const order = stations.filter((stop) => stop.far > 0).sort((a, b) => a.far - b.far)
  function check(g, t) {
    let reveal = -5
    if (t > 0.2) { const i = CHECKS.findIndex((c) => c - 0.12 > t); const [t0, f0] = i === 0 ? [0.2, 0] : [CHECKS[(i < 0 ? order.length : i) - 1] - 0.12, order[(i < 0 ? order.length : i) - 1].far + 4]; const [t1, f1] = i < 0 ? [CHECKS.at(-1) + 0.3, 150] : [CHECKS[i] - 0.12, order[i].far + 4]; reveal = lerp(f0, f1, ramp(t, t0, t1)) }
    const [pos, aim] = above(-1 + ramp(t, 0, 6)); const fall = t - FAKE.fall
    render({ pos, aim, reveal, fake: { grow: ramp(t, FAKE.grow, FAKE.cross - 0.1), fall: Math.max(0, fall) }, time: t })
    picture(g); veil(g, 1); names(g, 1)
    order.forEach((stop, i) => {
      const at = CHECKS[i], k = out(t, at, at + 0.3); if (t < at) return
      const [x, y] = place(stop.pos.clone().setY(0.7)), size = (stop.end ? 25 : 20) * (1 + 0.9 * (1 - k))
      g.fillStyle = '#12a765'; g.beginPath(); g.arc(x, y, size, 0, 7); g.fill()
      g.strokeStyle = '#fff'; g.lineWidth = size * 0.24; g.lineCap = g.lineJoin = 'round'; g.beginPath(); g.moveTo(x - size * 0.42, y + size * 0.04); g.lineTo(x - size * 0.1, y + size * 0.36); g.lineTo(x + size * 0.46, y - size * 0.32); g.stroke()
    })
    const last = CHECKS.findLastIndex((at) => t >= at)
    if (last >= 0 && t < FAKE.grow + 0.2) {
      const [where, code] = EVIDENCE[order[last].name]
      g.globalAlpha = 1 - ramp(t, FAKE.grow, FAKE.grow + 0.2); g.fillStyle = 'rgba(12,16,26,.92)'; g.fillRect(0, 1004, 1920, 76)
      g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillStyle = '#5ee0a0'; g.font = `600 30px ${FONT}`; g.fillText(where, 96, 1043)
      g.fillStyle = '#fff'; g.font = '32px Consolas'; g.fillText(code, 800, 1043); g.globalAlpha = 1
    }
    if (t > FAKE.grow + 0.3 && fall < 0.9) {
      const [x, y] = place(fakeStop), k = out(t, FAKE.cross, FAKE.cross + 0.3); g.globalAlpha = ramp(t, FAKE.grow + 0.3, FAKE.grow + 0.5) * (1 - ramp(fall, 0.3, 0.8))
      g.font = `600 33px ${FONT}`; g.textAlign = 'left'; g.textBaseline = 'middle'; g.lineWidth = 9; g.strokeStyle = 'rgba(14,19,31,.9)'; g.strokeText('Made-up example', x + 46, y + 8); g.fillStyle = '#c9d2e4'; g.fillText('Made-up example', x + 46, y + 8)
      if (t >= FAKE.cross) { const r = 30 * (1 + 1.1 * (1 - k)); g.fillStyle = COLORS.red; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); g.strokeStyle = '#fff'; g.lineCap = 'round'; g.lineWidth = r * 0.24; g.beginPath(); for (const s of [-1, 1]) { g.moveTo(x - r * 0.36, y - r * 0.36 * s); g.lineTo(x + r * 0.36, y + r * 0.36 * s) } g.stroke() }
      g.globalAlpha = 1
    }
    say(g, t, 'Then it looks up every connection in the code.', 160, 72, 0.25, 3.5)
    say(g, t, 'Not in the code? It comes off the map.', 160, 72, 3.95, 99)
    fade(g, 1 - ramp(t, 0, 0.3), '#0b0d12')
  }
  function journey(g, t, heal = 0) {
    const s = travel(t), up = smooth(t, RIDE.rise, 7), nose = ride.at(s)
    const side = nose.pos.clone().add(V(9 - t * 3, 1.9 + t * 0.7, 5.3)), sideLook = nose.pos.clone().add(V(-5, 1.9, 0))
    const chase = ride.at(s - 45).pos.setY(5.35), chaseLook = ride.at(s + 6).pos.setY(3.9), swing = smooth(t, 0.55, 2.05)
    const pos = side.lerp(chase, swing), aim = sideLook.lerp(chaseLook, swing)
    pos.z += Math.sin(swing * Math.PI) * 10; pos.y += Math.sin(swing * Math.PI) * 3
    const [high, down] = above(ramp(t, 7, 12)); pos.lerp(high, up); aim.lerp(down, up)
    const wave = t < RIDE.wave ? -12 : lerp(-6, 150, ramp(t, RIDE.wave, RIDE.waveEnd)) - heal * 170
    render({ pos, aim, fov: lerp(lerp(40, 50, swing), 46, up), fog: [lerp(40, 160, up), lerp(165, 420, up)], wave, fold: 1 - smooth(t, 5.7, 6.4), focus: nose.pos.clone().lerp(V(62, 0, 0), up), wide: 48 + up * 50, train: s, time: t })
    picture(g); if (up > 0) veil(g, up); names(g, smooth(t, 6.1, 6.8), wave)
    say(g, t, 'Follow a line to something people do.', 160, 72, 2.15, 4.15)
    if (heal > 0) return
    say(g, t, 'What if that one line breaks?', 160, 92, 6, 8.7)
    say(g, t, 'All of this could be affected.', 160, 92, RIDE.say, 11.7)
    say(g, t, 'Run tests/test_jwt.py first.', 232, 50, RIDE.say + 0.5, 11.7, '#ffc02e')
  }
  return { city, find, check, journey, hub: () => place(V(0, 0.5, 0)) }
}
export function fade(g, amount, color) { if (amount <= 0) return; g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = clamp(amount); g.fillStyle = color; g.fillRect(0, 0, 1920, 1080); g.globalAlpha = 1 }
export function say(g, t, text, y, size, start, end, color = '#fff', x = 96) {
  const on = out(t, start, start + 0.5) * (1 - smooth(t, end, end + 0.25)); if (on <= 0) return
  g.save(); g.beginPath(); g.rect(0, y - size, 1920, size * 1.34); g.clip()
  g.globalAlpha = on; g.font = `700 ${size}px ${FONT}`; g.textAlign = 'left'; g.textBaseline = 'alphabetic'; g.fillStyle = color
  g.fillText(text, x, y + (1 - out(t, start, start + 0.5)) * size); g.restore()
}
