// The liquid on a canvas. The program in `liquid.wasm` moves the drops; the graphics card melts them
// together and lights them. Places are CSS pixels on the page, and the canvas covers the window.

const DROP = 32 // bytes; the first five numbers are x, y, vx, vy and size
const WILL = 18

const SPLAT = [
  `#version 300 es
  layout(location=0) in vec2 corner;
  layout(location=1) in vec4 drop;
  layout(location=2) in float size;
  uniform vec2 window, scroll;
  uniform float radius, ahead;
  out vec2 at;
  out float mass;
  void main() {
    float speed = length(drop.zw);
    vec2 along = speed > 0.01 ? drop.zw / speed : vec2(1, 0);
    // A fast drop is a long one.
    float stretch = 1.0 + min(speed / radius * 0.55, 1.3);
    float r = radius * sqrt(max(size, 0.0));
    vec2 p = drop.xy + drop.zw * ahead - scroll;
    p += along * corner.x * r * stretch + vec2(-along.y, along.x) * corner.y * r / sqrt(stretch);
    at = corner;
    mass = size;
    gl_Position = size < 0.02 ? vec4(2, 2, 2, 1) : vec4(p.x / window.x * 2.0 - 1.0, 1.0 - p.y / window.y * 2.0, 0, 1);
  }`,
  `#version 300 es
  precision highp float;
  in vec2 at;
  in float mass;
  out vec4 color;
  void main() {
    float d = 1.0 - dot(at, at);
    if (d <= 0.0) discard;
    color = vec4(d * d * min(1.0, mass) * max(1.0, mass), 0, 0, 1);
  }`,
]

const FULL = `#version 300 es
  layout(location=0) in vec2 corner;
  void main() { gl_Position = vec4(corner, 0, 1); }`

/** Where the liquid ends: the field has to be at least this strong. */
const SKIN = "0.85"

// Softens the outline, across and then down. How far a point is from the edge says how high it stands.
const SOFTEN = [
  FULL,
  `#version 300 es
  precision highp float;
  uniform sampler2D field;
  uniform vec2 toUv, stride;
  uniform float first;
  out vec4 color;
  void main() {
    vec2 uv = gl_FragCoord.xy * toUv;
    float sum = 0.0, weight = 0.0;
    for (int i = -8; i <= 8; i++) {
      float g = exp(-float(i * i) / 24.0);
      float m = texture(field, uv + stride * float(i)).r;
      sum += g * (first > 0.5 ? smoothstep(${SKIN} - 0.25, ${SKIN} + 0.25, m) : m);
      weight += g;
    }
    color = vec4(sum / weight, 0, 0, 1);
  }`,
]

const LIGHT = [
  FULL,
  `#version 300 es
  precision highp float;
  uniform sampler2D field, soft;
  uniform vec2 pixels, part, texel, scroll, window, lamp;
  uniform float time, tall;
  out vec4 color;

  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float patch_(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
  }
  // Three sizes of patch, each turned against the last so that no grid shows.
  float noise(vec2 p) {
    mat2 turn = mat2(0.80, 0.60, -0.60, 0.80);
    float sum = patch_(p) * 0.55;
    p = turn * p * 1.9;
    sum += patch_(p) * 0.29;
    return sum + patch_(turn * p * 2.1) * 0.16;
  }
  // The liquid stands up steeply at its edge and is nearly flat in the middle, like a drop on wax.
  float height(vec2 uv) {
    float t = clamp((texture(soft, uv).r - 0.36) / 0.64, 0.0, 1.0);
    return sqrt(1.0 - (1.0 - t) * (1.0 - t));
  }
  // The room it reflects: a tall window up to the left, a strip light, and a dull red floor.
  vec3 room(vec3 r) {
    float window = smoothstep(0.13, 0.08, abs(r.x + 0.50)) * smoothstep(0.08, 0.14, r.y) * smoothstep(0.86, 0.78, r.y);
    window *= smoothstep(0.006, 0.016, abs(r.y - 0.42)); // its glazing bar
    float strip = smoothstep(0.045, 0.02, abs(r.y - 0.90 + r.x * 0.15)) * smoothstep(0.50, 0.34, abs(r.x - 0.12));
    float ground = smoothstep(-0.30, -0.95, r.y);
    return vec3(1.0, 0.94, 0.88) * (window + strip * 0.8) + vec3(0.62, 0.03, 0.05) * ground * 0.5;
  }

  void main() {
    vec2 uv = gl_FragCoord.xy / pixels * part;
    float m = texture(field, uv).r;
    float edge = fwidth(m) * 0.8 + 0.01;
    float body = smoothstep(${SKIN} - edge, ${SKIN} + edge, m);
    if (body <= 0.0) { color = vec4(0); return; }

    vec2 page = vec2(gl_FragCoord.x, pixels.y - gl_FragCoord.y) / pixels * window;
    vec2 s = texel * 2.0;
    float thick = height(uv);
    vec2 slope = vec2(height(uv - vec2(s.x, 0)) - height(uv + vec2(s.x, 0)), height(uv - vec2(0, s.y)) - height(uv + vec2(0, s.y))) * tall;
    // A trace of the drops it's made of, and slow swells, so that even still blood might move.
    slope += vec2(texture(field, uv - vec2(s.x, 0)).r - texture(field, uv + vec2(s.x, 0)).r, texture(field, uv - vec2(0, s.y)).r - texture(field, uv + vec2(0, s.y)).r) * 0.05 * thick;
    vec2 q = (page + scroll) * 0.0075;
    vec2 drift = vec2(time * 0.13, -time * 0.23);
    float a = noise(q + drift), e = 0.05;
    vec2 swell = vec2(noise(q + vec2(e, 0) + drift) - a, noise(q + vec2(0, e) + drift) - a) / e;
    vec3 n = normalize(vec3(slope + vec2(-swell.x, swell.y) * 0.13, 1.0));

    vec3 bounced = reflect(vec3(0, 0, -1), n);
    float key = max(0.0, dot(n, normalize(vec3(-0.42, 0.60, 0.68))));
    float graze = pow(1.0 - n.z, 1.5);
    vec3 deep = vec3(0.17, 0.0, 0.018), fresh = vec3(0.76, 0.0, 0.062);
    vec3 c = mix(deep, fresh, clamp(pow(key, 1.6) * 1.35 - 0.10 + (a - 0.5) * 0.30, 0.0, 1.0));
    // Light gets through where it's thin, on the side away from the window.
    c += vec3(0.85, 0.05, 0.04) * smoothstep(0.95, 0.2, thick) * max(0.0, dot(n.xy, normalize(vec2(0.5, -0.7)))) * 0.75;
    c += room(bounced) * (0.62 + 0.38 * graze);
    // The visitor's hand holds a lamp.
    vec3 to = normalize(vec3((lamp.x - page.x) / 200.0, (page.y - lamp.y) / 200.0, 0.8));
    float near = exp(-dot(lamp - page, lamp - page) / 60000.0);
    c += vec3(1.0, 0.86, 0.78) * pow(max(0.0, dot(n, normalize(to + vec3(0, 0, 1)))), 260.0) * near * 0.8 + vec3(0.22, 0.0, 0.01) * near;
    color = vec4(min(c, 1.0), 1) * body;
  }`,
]

function program(gl, [vertex, fragment]) {
  const p = gl.createProgram()
  for (const [kind, text] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(kind)
    gl.shaderSource(shader, text)
    gl.compileShader(shader)
    gl.attachShader(p, shader)
  }
  gl.linkProgram(p)
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error([gl.getProgramInfoLog(p), ...gl.getAttachedShaders(p).map((s) => gl.getShaderInfoLog(s))].join("\n"))
  return { p, at: (name) => gl.getUniformLocation(p, name) }
}

/** The liquid, or an error if this browser can't draw it. `count` is how many drops to have. */
export async function openVein(canvas, count) {
  const gl = canvas.getContext("webgl2", { alpha: true, antialias: false, powerPreference: "high-performance" })
  if (!gl || !gl.getExtension("EXT_color_buffer_float") && !gl.getExtension("EXT_color_buffer_half_float")) throw new Error("no WebGL2 with half-float targets")
  const response = await fetch("/app/liquid.wasm")
  if (!response.ok) throw new Error(`liquid.wasm: ${response.status}`)
  const bytes = await response.arrayBuffer()
  const { instance } = await WebAssembly.instantiate(bytes, {})
  const wasm = instance.exports
  wasm.__wasm_call_ctors?.()
  if (wasm.liquid_drop_size() !== DROP) throw new Error("liquid.wasm doesn't match liquid.js")

  const alloc = (n) => wasm.blood_alloc(n, 16) >>> 0
  // The memory can move when it grows, so nothing keeps a view on it.
  const floats = (at, n) => new Float32Array(wasm.memory.buffer, at, n)
  const drops = alloc(count * DROP)
  const scratch = alloc(count * 8)
  const will = alloc(WILL * 4)
  const boxes = alloc(64)

  const splat = program(gl, SPLAT)
  const soften = program(gl, SOFTEN)
  const light = program(gl, LIGHT)
  const quad = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, quad)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
  const live = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, live)
  gl.bufferData(gl.ARRAY_BUFFER, count * DROP, gl.DYNAMIC_DRAW)
  for (const [at, n, offset] of [[1, 4, 0], [2, 1, 16]]) {
    gl.vertexAttribPointer(at, n, gl.FLOAT, false, DROP, offset)
    gl.vertexAttribDivisor(at, 1)
  }
  // The field, and two smaller ones to soften it in.
  const [field, across, soft] = [1, 2, 2].map((shrink) => ({ shrink, texture: gl.createTexture(), frame: gl.createFramebuffer() }))
  for (const { texture } of [field, across, soft]) {
    gl.bindTexture(gl.TEXTURE_2D, texture)
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v)
  }
  let ratio = 1

  const resize = () => {
    ratio = Math.min(devicePixelRatio || 1, 2)
    canvas.width = Math.round(innerWidth * ratio)
    canvas.height = Math.round(innerHeight * ratio)
    for (const to of [field, across, soft]) {
      to.w = Math.ceil(canvas.width / to.shrink)
      to.h = Math.ceil(canvas.height / to.shrink)
      gl.bindTexture(gl.TEXTURE_2D, to.texture)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, to.w, to.h, 0, gl.RGBA, gl.HALF_FLOAT, null)
      gl.bindFramebuffer(gl.FRAMEBUFFER, to.frame)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, to.texture, 0)
    }
  }
  resize()

  const soak = (from, to, w, h, stride, first) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, to.frame)
    gl.viewport(0, 0, w, h)
    gl.bindTexture(gl.TEXTURE_2D, from.texture)
    gl.uniform2f(soften.at("toUv"), 1 / to.w, 1 / to.h)
    gl.uniform2f(soften.at("stride"), ...stride)
    gl.uniform1f(soften.at("first"), first)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
  }

  return {
    count,
    size: bytes.byteLength,
    resize,
    /** Every drop's numbers, eight each, for as long as nothing else is called. */
    drops: () => floats(drops, count * 8),
    prick: (x, y) => wasm.liquid_prick(drops, count, x, y),
    /** Moves the whole body of liquid, when the page jumps under it. */
    carry(dx, dy) {
      const d = floats(drops, count * 8)
      for (let i = 0; i < d.length; i += 8) {
        d[i] += dx; d[i + 1] += dy; d[i + 5] += dx; d[i + 6] += dy
      }
    },
    /** `places` is x and y in turn; with `from`, the places nearest to it fill up first. */
    shape(places, spread, from = [NaN, NaN]) {
      const at = alloc(places.length * 4)
      floats(at, places.length).set(places)
      wasm.liquid_shape(drops, count, at, places.length, spread, ...from)
      wasm.blood_free(at, places.length * 4)
    },
    step(w, inside, steps) {
      floats(will, WILL).set([w.gap, w.hold, w.gravity, w.wander, w.drip, w.shiver, w.handX, w.handY, w.handVx, w.handVy, w.hand, w.tugX, w.tugY, w.sinkX, w.sinkY, w.sink, w.time, w.level])
      const flat = inside.flat().slice(0, 16)
      floats(boxes, 16).set(flat)
      wasm.liquid_step(drops, count, scratch, count * 2, will, WILL, boxes, flat.length, steps)
    },
    /** Bills one line with the app's own code: the total, the total as money, and in words. */
    bill(...numbers) {
      const text = numbers.map((n) => new TextEncoder().encode(n))
      const out = alloc(512)
      const held = text.map((t) => alloc(Math.max(t.length, 1)))
      text.forEach((t, i) => new Uint8Array(wasm.memory.buffer, held[i], t.length).set(t))
      const n = wasm.liquid_bill(...text.flatMap((t, i) => [held[i], t.length]), out, 512)
      const said = new TextDecoder().decode(new Uint8Array(wasm.memory.buffer, out, n))
      held.forEach((at, i) => wasm.blood_free(at, Math.max(text[i].length, 1)))
      wasm.blood_free(out, 512)
      return n ? said.split("\n") : null
    },
    draw({ gap, swell, ahead, time, lampX, lampY }) {
      const radius = gap * 1.7 * swell
      // Big drops don't need a fine field.
      const fine = Math.min(ratio, Math.max(0.5, 12 / radius * ratio))
      const w = Math.floor(innerWidth * fine), h = Math.floor(innerHeight * fine)
      gl.bindBuffer(gl.ARRAY_BUFFER, live)
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, new Uint8Array(wasm.memory.buffer, drops, count * DROP))
      gl.bindFramebuffer(gl.FRAMEBUFFER, field.frame)
      gl.viewport(0, 0, w, h)
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.useProgram(splat.p)
      gl.uniform2f(splat.at("window"), innerWidth, innerHeight)
      gl.uniform2f(splat.at("scroll"), scrollX, scrollY)
      gl.uniform1f(splat.at("radius"), radius)
      gl.uniform1f(splat.at("ahead"), ahead)
      gl.enable(gl.BLEND)
      gl.blendFunc(gl.ONE, gl.ONE)
      gl.enableVertexAttribArray(1)
      gl.enableVertexAttribArray(2)
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count)
      gl.disable(gl.BLEND)
      gl.disableVertexAttribArray(1)
      gl.disableVertexAttribArray(2)
      // Softened by about as much as a letter's stroke is wide, so that the whole stroke is round.
      const reach = Math.min(gap * 0.52, 5) * fine
      gl.useProgram(soften.p)
      soak(field, across, Math.ceil(w / 2), Math.ceil(h / 2), [reach / canvas.width, 0], 1)
      soak(across, soft, Math.ceil(w / 2), Math.ceil(h / 2), [0, reach / canvas.height], 0)
      gl.activeTexture(gl.TEXTURE1)
      gl.bindTexture(gl.TEXTURE_2D, soft.texture)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, field.texture)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.viewport(0, 0, canvas.width, canvas.height)
      gl.useProgram(light.p)
      gl.uniform2f(light.at("pixels"), canvas.width, canvas.height)
      gl.uniform2f(light.at("part"), w / canvas.width, h / canvas.height)
      gl.uniform2f(light.at("texel"), 1 / canvas.width, 1 / canvas.height)
      gl.uniform2f(light.at("window"), innerWidth, innerHeight)
      gl.uniform2f(light.at("scroll"), scrollX, scrollY)
      gl.uniform2f(light.at("lamp"), lampX, lampY)
      gl.uniform1f(light.at("time"), time)
      gl.uniform1f(light.at("tall"), Math.min(gap, 9) * fine * 0.62)
      gl.uniform1i(light.at("soft"), 1)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    },
    close: () => gl.getExtension("WEBGL_lose_context")?.loseContext(),
  }
}
