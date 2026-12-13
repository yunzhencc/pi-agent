// Nodes and their links share one geometry buffer so moving a node also moves its links.
const shader = /* wgsl */ `
struct Camera {
  viewport: vec2f,
  pan: vec2f,
  zoom: f32,
  columns: u32,
}
@group(0) @binding(0) var<uniform> camera: Camera;
@group(0) @binding(1) var<storage, read> nodes: array<vec4f>;

const corners = array<vec2f, 6>(
  vec2f(0, 0), vec2f(1, 0), vec2f(0, 1),
  vec2f(0, 1), vec2f(1, 0), vec2f(1, 1)
);
fn clip(screen: vec2f) -> vec4f {
  let p = screen / camera.viewport;
  return vec4f(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0, 0, 1);
}
struct Card {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
  @location(1) @interpolate(flat) id: u32,
}
@vertex fn cardVertex(@builtin(vertex_index) vi: u32, @builtin(instance_index) id: u32) -> Card {
  let rect = nodes[id];
  let uv = corners[vi];
  return Card(clip((rect.xy + uv * rect.zw) * camera.zoom + camera.pan), uv, id);
}
@fragment fn cardFragment(card: Card) -> @location(0) vec4f {
  let uv = card.uv;
  let palette = array<vec3f, 4>(vec3f(.31,.68,.64), vec3f(.55,.59,.83), vec3f(.74,.56,.36), vec3f(.44,.64,.79));
  let accent = palette[card.id % 4u];
  var color = vec3f(.15,.18,.22);
  if (uv.y < .28) { color = mix(color, accent, .32); }
  if (uv.x < .034) { color = accent; }
  if (uv.x > .10 && uv.x < .62 && uv.y > .105 && uv.y < .16) { color = vec3f(.76,.82,.84); }
  if (uv.x > .10 && uv.x < .77 && uv.y > .45 && uv.y < .49) { color = vec3f(.36,.41,.45); }
  if (uv.x > .10 && uv.x < .49 && uv.y > .64 && uv.y < .68) { color = vec3f(.31,.36,.4); }
  return vec4f(color, 1);
}
@vertex fn edgeVertex(@builtin(vertex_index) vi: u32, @builtin(instance_index) edge: u32) -> @builtin(position) vec4f {
  // Row starts have no inbound edge. Skip them in the packed instance sequence.
  let right = edge + edge / (camera.columns - 1u) + 1u;
  let src = nodes[right - 1u];
  let dst = nodes[right];
  let a = (src.xy + src.zw * vec2f(1,.5)) * camera.zoom + camera.pan;
  let b = (dst.xy + dst.zw * vec2f(0,.5)) * camera.zoom + camera.pan;
  let delta = b - a;
  let normal = vec2f(-delta.y, delta.x) / max(length(delta), .0001);
  let uv = corners[vi];
  return clip(mix(a, b, uv.x) + normal * (uv.y - .5) * clamp(2.0 * camera.zoom, .75, 4.0));
}
@fragment fn edgeFragment() -> @location(0) vec4f { return vec4f(.36,.46,.55,1); }
`

export async function createRenderer(canvas) {
  if (!navigator.gpu)
    throw new Error('当前浏览器无法使用 WebGPU。')
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
  if (!adapter)
    throw new Error('未找到 WebGPU 适配器。')
  const context = canvas.getContext('webgpu')
  if (!context)
    throw new Error('无法创建 WebGPU 画布。')
  const device = await adapter.requestDevice()
  const format = navigator.gpu.getPreferredCanvasFormat()
  const bindLayout = device.createBindGroupLayout({
    entries: [
      {
        binding: 0,
        visibility: GPUShaderStage.VERTEX,
        buffer: { type: 'uniform' },
      },
      {
        binding: 1,
        visibility: GPUShaderStage.VERTEX,
        buffer: { type: 'read-only-storage' },
      },
    ],
  })
  const layout = device.createPipelineLayout({
    bindGroupLayouts: [bindLayout],
  })
  const module = device.createShaderModule({ code: shader })
  const makePipeline = name => device.createRenderPipelineAsync({
    layout,
    vertex: { module, entryPoint: `${name}Vertex` },
    fragment: {
      module,
      entryPoint: `${name}Fragment`,
      targets: [
        { format },
      ],
    },
    primitive: { topology: 'triangle-list' },
  })
  let cards, edges
  try {
    [cards, edges] = await Promise.all([
      makePipeline('card'),
      makePipeline('edge'),
    ])
    context.configure({ device, format, alphaMode: 'opaque' })
  }
  catch (error) {
    device.destroy()
    throw error
  }
  const cameraData = new Float32Array(8)
  const cameraInts = new Uint32Array(cameraData.buffer)
  const uniform = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
  const position = new Float32Array(2)
  let geometry
  let bindings
  let count = 0
  let edgeCount = 0
  let failure
  device.lost.then((info) => {
    failure = new Error(`WebGPU 设备已断开。${info.message}`)
  })
  device.addEventListener('uncapturederror', (event) => {
    failure = event.error
  })
  return {
    gpuName: adapter.info?.description || adapter.info?.device || adapter.info?.vendor || 'WebGPU',
    setScene(nodes, columns) {
      if (failure)
        throw failure
      if (!(nodes instanceof Float32Array) || nodes.length % 4 || !Number.isSafeInteger(columns) || columns < 1 || columns > 0xFFFFFFFF) {
        throw new TypeError('无效的节点数据或列数。')
      }
      const size = Math.max(16, nodes.byteLength)
      if (size > Math.min(device.limits.maxStorageBufferBindingSize, device.limits.maxBufferSize)) {
        throw new RangeError('节点数据超过设备缓冲区限制。')
      }
      const buffer = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST })
      if (nodes.length)
        device.queue.writeBuffer(buffer, 0, nodes)
      bindings = device.createBindGroup({
        layout: bindLayout,
        entries: [
          {
            binding: 0,
            resource: { buffer: uniform },
          },
          {
            binding: 1,
            resource: { buffer },
          },
        ],
      })
      geometry?.destroy()
      geometry = buffer
      count = nodes.length / 4
      edgeCount = count - Math.ceil(count / columns)
      cameraInts[5] = columns
    },
    moveNode(id, x, y) {
      if (!Number.isInteger(id) || id < 0 || id >= count)
        return
      position[0] = x
      position[1] = y
      device.queue.writeBuffer(geometry, id * 16, position)
    },
    draw(camera) {
      if (failure)
        throw failure
      if (!bindings)
        return
      const w = Math.max(1, canvas.clientWidth)
      const h = Math.max(1, canvas.clientHeight)
      const dpr = Math.min(window.devicePixelRatio || 1, device.limits.maxTextureDimension2D / Math.max(w, h))
      const width = Math.max(1, Math.round(w * dpr))
      const height = Math.max(1, Math.round(h * dpr))
      if (canvas.width !== width)
        canvas.width = width
      if (canvas.height !== height)
        canvas.height = height
      cameraData[0] = w
      cameraData[1] = h
      cameraData[2] = camera.x
      cameraData[3] = camera.y
      cameraData[4] = camera.zoom
      device.queue.writeBuffer(uniform, 0, cameraData)
      const encoder = device.createCommandEncoder()
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: context.getCurrentTexture().createView(),
            loadOp: 'clear',
            storeOp: 'store',
            clearValue: { r: 0.065, g: 0.081, b: 0.095, a: 1 },
          },
        ],
      })
      pass.setBindGroup(0, bindings)
      if (edgeCount) {
        pass.setPipeline(edges)
        pass.draw(6, edgeCount)
      }
      pass.setPipeline(cards)
      pass.draw(6, count)
      pass.end()
      device.queue.submit([
        encoder.finish(),
      ])
    },
    async waitForIdle() {
      await device.queue.onSubmittedWorkDone()
      if (failure)
        throw failure
    },
    dispose() {
      geometry?.destroy()
      uniform.destroy()
      context.unconfigure()
      device.destroy()
    },
  }
}
