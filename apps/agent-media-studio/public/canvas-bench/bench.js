import { createRenderer } from './renderer.js'

const byId = id => document.getElementById(id)
const canvas = byId('scene')
const status = byId('status')
const count = byId('count')
const levels = [
  1000,
  5000,
  10000,
  25000,
  50000,
  100000,
  200000,
  500000,
  1000000,
  2000000,
  4000000,
  8000000,
]
const maxNodes = levels.at(-1)
const strideX = 176
const strideY = 112
const width = 144
const height = 80
const budget = 20
const modes = ['平移', '缩放', '单节点拖动']

let renderer
let nodes
let columns
let camera
let pointer
let movedId = -1
let running = false
let cancelled = false
let scheduled = false
let samples = []

function invalidate() {
  if (running || scheduled || !renderer)
    return
  scheduled = true
  requestAnimationFrame(() => {
    scheduled = false
    if (!running)
      renderer.draw(camera)
  })
}

function fit() {
  const rows = Math.ceil(nodes.length / 4 / columns)
  const zoom = Math.min(canvas.clientWidth / (columns * strideX), canvas.clientHeight / (rows * strideY)) * 0.9
  camera = {
    zoom,
    x: (canvas.clientWidth - columns * strideX * zoom) / 2,
    y: (canvas.clientHeight - rows * strideY * zoom) / 2,
  }
  invalidate()
}

function setScene(n) {
  if (!Number.isInteger(n) || n < 1 || n > maxNodes)
    throw new Error('节点数须为 1 至 8000000 的整数')
  const cols = Math.ceil(Math.sqrt(n))
  const data = new Float32Array(n * 4)
  for (let i = 0; i < n; i++) {
    const at = i * 4
    data[at] = (i % cols) * strideX
    data[at + 1] = Math.floor(i / cols) * strideY
    data[at + 2] = width
    data[at + 3] = height
  }
  renderer.setScene(data, cols)
  nodes = data
  columns = cols
  movedId = -1
  count.value = n
  fit()
  byId('metrics').textContent = `${n.toLocaleString()} 个节点 · ${
    (n - Math.ceil(n / cols)).toLocaleString()} 条连线 · ${
    canvas.clientWidth} × ${canvas.clientHeight} CSS px · DPR ${devicePixelRatio}`
}

function move(id, x, y) {
  nodes[id * 4] = x
  nodes[id * 4 + 1] = y
  renderer.moveNode(id, x, y)
}

// Use the grid for stationary cards and check displaced cards separately.
const displaced = new Set()
function hit(x, y) {
  const inside = id => id >= 0 && id < nodes.length / 4
    && x >= nodes[id * 4] && x < nodes[id * 4] + width
    && y >= nodes[id * 4 + 1] && y < nodes[id * 4 + 1] + height
  for (const id of displaced) {
    if (inside(id))
      return id
  }
  const col = Math.floor(x / strideX)
  const id = Math.floor(y / strideY) * columns + col
  return col >= 0 && col < columns && inside(id)
    ? id
    : -1
}

function reset(n) {
  setScene(n)
  displaced.clear()
}

canvas.addEventListener('pointerdown', (event) => {
  if (running || !renderer || pointer || event.button !== 0)
    return
  const x = (event.offsetX - camera.x) / camera.zoom
  const y = (event.offsetY - camera.y) / camera.zoom
  movedId = hit(x, y)
  pointer = { id: event.pointerId, x: event.clientX, y: event.clientY }
  canvas.setPointerCapture(event.pointerId)
})
canvas.addEventListener('pointermove', (event) => {
  if (pointer?.id !== event.pointerId)
    return
  const dx = event.clientX - pointer.x
  const dy = event.clientY - pointer.y
  if (movedId >= 0) {
    move(movedId, nodes[movedId * 4] + dx / camera.zoom, nodes[movedId * 4 + 1] + dy / camera.zoom)
    displaced.add(movedId)
  }
  else {
    camera.x += dx
    camera.y += dy
  }
  Object.assign(pointer, { x: event.clientX, y: event.clientY })
  invalidate()
})
canvas.addEventListener('lostpointercapture', () => {
  pointer = null
})
canvas.addEventListener('wheel', (event) => {
  event.preventDefault()
  if (running || !renderer)
    return
  const zoom = Math.max(0.001, Math.min(6, camera.zoom * Math.exp(-event.deltaY * 0.001)))
  const ratio = zoom / camera.zoom
  camera = { zoom, x: event.offsetX + (camera.x - event.offsetX) * ratio, y: event.offsetY + (camera.y - event.offsetY) * ratio }
  invalidate()
}, { passive: false })

const nextFrame = () => new Promise(requestAnimationFrame)
async function sample(mode) {
  fit()
  const base = { ...camera }
  const id = Math.min(nodes.length / 4 - 1, Math.floor(Math.sqrt(nodes.length / 4) / 2) * columns + Math.floor(columns / 2))
  const x = nodes[id * 4]
  const y = nodes[id * 4 + 1]
  const times = []
  const start = await nextFrame()
  let previous = start
  try {
    while (true) {
      if (cancelled || document.hidden)
        throw new Error('测试已停止')
      const now = await nextFrame()
      const elapsed = now - start
      if (elapsed > 450)
        times.push(now - previous)
      previous = now
      if (elapsed > 1850 && times.length >= 2)
        break
      const phase = Math.sin(elapsed / 340)
      if (mode === '平移')
        camera.x = base.x + phase * canvas.clientWidth * 0.04
      if (mode === '缩放') {
        const ratio = 1 + phase * 0.09
        camera = { zoom: base.zoom * ratio, x: canvas.clientWidth / 2 + (base.x - canvas.clientWidth / 2) * ratio, y: canvas.clientHeight / 2 + (base.y - canvas.clientHeight / 2) * ratio }
      }
      if (mode === '单节点拖动')
        move(id, x + 24 * phase / base.zoom, y + 12 * phase / base.zoom)
      renderer.draw(camera)
      await renderer.waitForIdle()
    }
  }
  finally {
    if (mode === '单节点拖动')
      move(id, x, y)
  }
  times.sort((a, b) => a - b)
  const p = q => times[Math.ceil(times.length * q) - 1]
  return {
    count: nodes.length / 4,
    mode,
    p50: p(0.5),
    p95: p(0.95),
    slow: times.filter(v => v > budget).length / times.length,
  }
}

async function run(testLevels) {
  if (running || !renderer)
    return
  running = true
  cancelled = false
  samples = []
  byId('results').replaceChildren()
  for (const id of [
    'apply',
    'count',
    'fit',
    'run',
    'single',
  ]) byId(id).disabled = true
  byId('stop').disabled = false
  try {
    for (const n of testLevels) {
      reset(n)
      for (const mode of modes) {
        status.textContent = `测试中 · ${n.toLocaleString()} 节点 · ${mode}`
        const result = await sample(mode)
        samples.push(result)
        const row = byId('results').insertRow()
        for (const v of [
          n.toLocaleString(),
          mode,
          result.p50.toFixed(1),
          result.p95.toFixed(1),
          `${(100 * result.slow).toFixed(1)}%`,
          result.p95 <= budget
            ? '达标'
            : '超时',
        ]) row.insertCell().textContent = v
      }
    }
    const passed = testLevels.filter(n => samples.filter(r => r.count === n).every(r => r.p95 <= budget))
    status.textContent = passed.length
      ? `已测档位中三项均达标的最高值 · ${passed.at(-1).toLocaleString()} 节点`
      : '已测档位均有项目超过 20 ms'
  }
  catch (error) { status.textContent = error.message }
  finally {
    running = false
    for (const id of [
      'apply',
      'count',
      'fit',
      'run',
      'single',
    ]) byId(id).disabled = false
    byId('stop').disabled = true
    invalidate()
  }
}
byId('apply').onclick = () => {
  try {
    reset(Number(count.value))
    status.textContent = '场景已加载'
  }
  catch (error) {
    status.textContent = error.message
  }
}
byId('run').onclick = () => run(levels)
byId('single').onclick = () => run([
  Number(count.value),
])
byId('stop').onclick = () => {
  cancelled = true
}
byId('fit').onclick = fit
new ResizeObserver(() => {
  if (renderer && nodes && !running)
    fit()
}).observe(canvas)
try {
  // This browser entry point waits for the renderer before completing initialization.
  // eslint-disable-next-line antfu/no-top-level-await
  renderer = await createRenderer(canvas)
  reset(Number(count.value) || 5000)
  status.textContent = `就绪 · ${renderer.gpuName}`
}
catch (error) {
  status.textContent = `画布初始化失败 · ${error.message}`
  for (const id of [
    'apply',
    'fit',
    'run',
    'single',
    'stop',
  ]) byId(id).disabled = true
}
