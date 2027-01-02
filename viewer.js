// Small Gaussian splat viewer.
// Steps, in order:
//   1. Load a splat file
//   2. Build an orbit camera
//   3. Project each 3D Gaussian to a 2D ellipse
//   4. Sort the ellipses by depth
//   5. Alpha-blend them
//
// The math follows the published 3D Gaussian Splatting projection:
// world covariance from scale and rotation, then EWA projection with the
// Jacobian of the camera, then a screen-space Gaussian falloff.
//
// A hardware WebGL2 GPU keeps the original instanced draw. A software
// rasterizer such as SwiftShader or llvmpipe uses the CPU tile path in
// raster-worker.js, which runs the same projection and Gaussian blend.

const SCENE_URL = "./scenes/knock/scene.splat";

const canvas = document.getElementById("view");
const statusEl = document.getElementById("status");

function probeRenderer() {
  const probe = document.createElement("canvas").getContext("webgl2", { antialias: false, alpha: false });
  if (!probe) return { gl: false, software: true, name: "none" };
  const ext = probe.getExtension("WEBGL_debug_renderer_info");
  const name = ext ? probe.getParameter(ext.UNMASKED_RENDERER_WEBGL) : "";
  const software = !name || /swiftshader|llvmpipe|softpipe|software/i.test(name);
  return { gl: true, software, name };
}

const rendererInfo = probeRenderer();
const useCpu = rendererInfo.software;
let gl = null;
let ctx2d = null;

// ---------------------------------------------------------------------------
// 1. Load a splat file
// ---------------------------------------------------------------------------
// scene.splat layout, little endian:
//   bytes 0..7   magic "SPLATV1\0"
//   bytes 8..11  uint32 count
//   then count records of 32 bytes:
//     float32 x, y, z
//     float32 scaleX, scaleY, scaleZ     (linear size, not log)
//     uint8 r, g, b, opacity
//     uint8 qw, qx, qy, qz               (q * 128 + 128)
//
// A binary little-endian Gaussian PLY can be opened instead by changing
// SCENE_URL. PLY stores log-scale and logit opacity; those are converted here.

async function loadSplat(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error("Could not load " + url);
  const buffer = await response.arrayBuffer();
  if (url.endsWith(".ply")) return parsePly(buffer);
  return parseCompactSplat(buffer);
}

function parseCompactSplat(buffer) {
  const bytes = new Uint8Array(buffer);
  const magic = String.fromCharCode(...bytes.subarray(0, 7));
  if (magic !== "SPLATV1") throw new Error("Not a SPLATV1 file");
  const view = new DataView(buffer);
  const count = view.getUint32(8, true);
  const splats = makeSplatArrays(count);
  let offset = 12;
  for (let i = 0; i < count; i++) {
    splats.positions[i * 3] = view.getFloat32(offset, true);
    splats.positions[i * 3 + 1] = view.getFloat32(offset + 4, true);
    splats.positions[i * 3 + 2] = view.getFloat32(offset + 8, true);
    splats.scales[i * 3] = view.getFloat32(offset + 12, true);
    splats.scales[i * 3 + 1] = view.getFloat32(offset + 16, true);
    splats.scales[i * 3 + 2] = view.getFloat32(offset + 20, true);
    splats.colors[i * 4] = bytes[offset + 24] / 255;
    splats.colors[i * 4 + 1] = bytes[offset + 25] / 255;
    splats.colors[i * 4 + 2] = bytes[offset + 26] / 255;
    splats.colors[i * 4 + 3] = bytes[offset + 27] / 255;
    let qw = (bytes[offset + 28] - 128) / 128;
    let qx = (bytes[offset + 29] - 128) / 128;
    let qy = (bytes[offset + 30] - 128) / 128;
    let qz = (bytes[offset + 31] - 128) / 128;
    const n = Math.hypot(qw, qx, qy, qz) || 1;
    splats.rotations[i * 4] = qw / n;
    splats.rotations[i * 4 + 1] = qx / n;
    splats.rotations[i * 4 + 2] = qy / n;
    splats.rotations[i * 4 + 3] = qz / n;
    offset += 32;
  }
  return splats;
}

function parsePly(buffer) {
  const bytes = new Uint8Array(buffer);
  const headerEnd = findHeaderEnd(bytes);
  const header = new TextDecoder().decode(bytes.subarray(0, headerEnd));
  if (!header.includes("binary_little_endian")) {
    throw new Error("Only binary little-endian PLY is supported");
  }
  const lines = header.split(/\r?\n/);
  let count = 0;
  const props = [];
  for (const line of lines) {
    const parts = line.trim().split(/\s+/);
    if (parts[0] === "element" && parts[1] === "vertex") count = Number(parts[2]);
    if (parts[0] === "property") props.push({ type: parts[1], name: parts[2] });
  }
  const stride = props.reduce((sum, p) => sum + plyTypeSize(p.type), 0);
  const offsets = {};
  let cursor = 0;
  for (const p of props) {
    offsets[p.name] = { offset: cursor, type: p.type };
    cursor += plyTypeSize(p.type);
  }
  for (const name of ["x", "y", "z", "f_dc_0", "f_dc_1", "f_dc_2", "opacity", "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3"]) {
    if (!offsets[name]) throw new Error("PLY is missing " + name);
  }
  const SH_C0 = 0.28209479177387814;
  const splats = makeSplatArrays(count);
  const view = new DataView(buffer, headerEnd);
  for (let i = 0; i < count; i++) {
    const base = i * stride;
    const read = (name) => readPlyValue(view, base + offsets[name].offset, offsets[name].type);
    splats.positions[i * 3] = read("x");
    splats.positions[i * 3 + 1] = read("y");
    splats.positions[i * 3 + 2] = read("z");
    splats.scales[i * 3] = Math.exp(read("scale_0"));
    splats.scales[i * 3 + 1] = Math.exp(read("scale_1"));
    splats.scales[i * 3 + 2] = Math.exp(read("scale_2"));
    splats.colors[i * 4] = clamp01(0.5 + SH_C0 * read("f_dc_0"));
    splats.colors[i * 4 + 1] = clamp01(0.5 + SH_C0 * read("f_dc_1"));
    splats.colors[i * 4 + 2] = clamp01(0.5 + SH_C0 * read("f_dc_2"));
    splats.colors[i * 4 + 3] = 1 / (1 + Math.exp(-read("opacity")));
    let qw = read("rot_0");
    let qx = read("rot_1");
    let qy = read("rot_2");
    let qz = read("rot_3");
    const n = Math.hypot(qw, qx, qy, qz) || 1;
    splats.rotations[i * 4] = qw / n;
    splats.rotations[i * 4 + 1] = qx / n;
    splats.rotations[i * 4 + 2] = qy / n;
    splats.rotations[i * 4 + 3] = qz / n;
  }
  return splats;
}

function makeSplatArrays(count) {
  return {
    count,
    positions: new Float32Array(count * 3),
    scales: new Float32Array(count * 3),
    rotations: new Float32Array(count * 4),
    colors: new Float32Array(count * 4),
  };
}

function findHeaderEnd(bytes) {
  const text = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.length, 1 << 20)));
  const marker = "end_header";
  const at = text.indexOf(marker);
  if (at < 0) throw new Error("PLY header is missing end_header");
  let end = at + marker.length;
  if (text[end] === "\r") end++;
  if (text[end] === "\n") end++;
  return end;
}

function plyTypeSize(type) {
  if (type === "float" || type === "float32" || type === "int" || type === "uint") return 4;
  if (type === "double" || type === "float64") return 8;
  if (type === "uchar" || type === "uint8" || type === "char" || type === "int8") return 1;
  if (type === "ushort" || type === "short") return 2;
  throw new Error("Unsupported PLY type " + type);
}

function readPlyValue(view, offset, type) {
  if (type === "float" || type === "float32") return view.getFloat32(offset, true);
  if (type === "double" || type === "float64") return view.getFloat64(offset, true);
  if (type === "uchar" || type === "uint8") return view.getUint8(offset);
  if (type === "char" || type === "int8") return view.getInt8(offset);
  if (type === "int") return view.getInt32(offset, true);
  if (type === "uint") return view.getUint32(offset, true);
  throw new Error("Unsupported PLY type " + type);
}

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

function sceneBounds(positions, count) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  // A sparse sample is enough to frame the camera.
  const step = Math.max(1, Math.floor(count / 20000));
  for (let i = 0; i < count; i += step) {
    for (let k = 0; k < 3; k++) {
      const v = positions[i * 3 + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  return { min, max };
}

// ---------------------------------------------------------------------------
// 2. Orbit camera
// ---------------------------------------------------------------------------

const camera = {
  target: [0, 0, 0],
  yaw: -0.35,
  pitch: 0.32,
  distance: 20,
  fov: (60 * Math.PI) / 180,
};

function cameraEye() {
  const cp = Math.cos(camera.pitch);
  return [
    camera.target[0] + camera.distance * cp * Math.sin(camera.yaw),
    camera.target[1] + camera.distance * Math.sin(camera.pitch),
    camera.target[2] + camera.distance * cp * Math.cos(camera.yaw),
  ];
}

// World-to-camera matrix. Camera looks down +Z, +Y is up, +X is right.
function viewMatrix() {
  const eye = cameraEye();
  const z = normalize(sub(camera.target, eye));
  const x = normalize(cross([0, 1, 0], z));
  const y = cross(z, x);
  return new Float32Array([
    x[0], y[0], z[0], 0,
    x[1], y[1], z[1], 0,
    x[2], y[2], z[2], 0,
    -dot(x, eye), -dot(y, eye), -dot(z, eye), 1,
  ]);
}

function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function normalize(v) {
  const n = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / n, v[1] / n, v[2] / n];
}

let dragging = false;
let lastX = 0;
let lastY = 0;
canvas.addEventListener("pointerdown", (e) => {
  dragging = true;
  lastX = e.clientX;
  lastY = e.clientY;
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener("pointerup", () => { dragging = false; });
canvas.addEventListener("pointermove", (e) => {
  if (!dragging) return;
  camera.yaw += (e.clientX - lastX) * 0.005;
  camera.pitch += (e.clientY - lastY) * 0.005;
  camera.pitch = Math.max(-1.4, Math.min(1.4, camera.pitch));
  lastX = e.clientX;
  lastY = e.clientY;
  needsSort = true;
  dirty = true;
});
canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  camera.distance *= e.deltaY > 0 ? 1.08 : 0.92;
  camera.distance = Math.max(0.5, Math.min(200, camera.distance));
  needsSort = true;
  dirty = true;
}, { passive: false });

// ---------------------------------------------------------------------------
// GPU resources. Projection happens in the vertex shader so the steps stay
// visible, and the CPU only sorts depth.
// ---------------------------------------------------------------------------

const VERT = `#version 300 es
precision highp float;
precision highp int;

// Step 3: project one 3D Gaussian to a screen-space ellipse.
uniform sampler2D uPositionOpacity;
uniform sampler2D uScale;
uniform sampler2D uRotation;
uniform sampler2D uColor;
uniform sampler2D uOrder;
uniform mat4 uView;
uniform vec2 uFocal;
uniform vec2 uViewport;
uniform int uTexWidth;

out vec2 vPixel;
out vec3 vConic;
out vec4 vColor;
out vec2 vCenter;

ivec2 texCoord(int index) {
  return ivec2(index % uTexWidth, index / uTexWidth);
}

mat3 quaternionMatrix(vec4 q) {
  float w = q.x, x = q.y, y = q.z, z = q.w;
  return mat3(
    1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y + w * z), 2.0 * (x * z - w * y),
    2.0 * (x * y - w * z), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z + w * x),
    2.0 * (x * z + w * y), 2.0 * (y * z - w * x), 1.0 - 2.0 * (x * x + y * y)
  );
}

void main() {
  int orderIndex = gl_InstanceID;
  int id = int(texelFetch(uOrder, texCoord(orderIndex), 0).r + 0.5);
  ivec2 uv = texCoord(id);

  vec4 posOpacity = texelFetch(uPositionOpacity, uv, 0);
  vec3 scale = texelFetch(uScale, uv, 0).xyz;
  vec4 rotation = texelFetch(uRotation, uv, 0);
  vec3 color = texelFetch(uColor, uv, 0).rgb;

  // Camera space: +Z forward.
  vec3 cam = (uView * vec4(posOpacity.xyz, 1.0)).xyz;
  if (cam.z < 0.2) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }

  // World covariance: Sigma = R * S * S^T * R^T.
  mat3 R = quaternionMatrix(rotation);
  mat3 S = mat3(scale.x, 0.0, 0.0, 0.0, scale.y, 0.0, 0.0, 0.0, scale.z);
  mat3 M = R * S;
  mat3 cov3 = M * transpose(M);

  // Rotate covariance into camera space.
  mat3 W = mat3(uView);
  mat3 covCam = W * cov3 * transpose(W);

  // Jacobian of the perspective divide, in pixels.
  float z = cam.z;
  float fx = uFocal.x;
  float fy = uFocal.y;
  mat3 J = mat3(
    fx / z, 0.0, 0.0,
    0.0, -fy / z, 0.0,
    -(fx * cam.x) / (z * z), (fy * cam.y) / (z * z), 0.0
  );

  // EWA: project the 3D covariance to 2D.
  mat3 cov2full = J * covCam * transpose(J);
  float a = cov2full[0][0] + 0.3;
  float b = cov2full[0][1];
  float c = cov2full[1][1] + 0.3;

  float det = a * c - b * b;
  if (det <= 1e-8) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  // Inverse covariance, used as the Gaussian conic in the fragment shader.
  vec3 conic = vec3(c / det, -b / det, a / det);

  float mid = 0.5 * (a + c);
  float disc = sqrt(max(0.1, mid * mid - det));
  float radius = 3.0 * sqrt(max(mid + disc, mid - disc));
  radius = min(radius, 512.0);

  vec2 center = vec2(
    uViewport.x * 0.5 + fx * cam.x / z,
    uViewport.y * 0.5 - fy * cam.y / z
  );

  // A screen quad that covers the 3-sigma ellipse.
  vec2 corner = vec2((gl_VertexID == 0 || gl_VertexID == 3) ? -1.0 : 1.0,
                     (gl_VertexID < 2) ? -1.0 : 1.0);
  vec2 pixel = center + corner * radius;
  vec2 ndc = vec2(pixel.x / uViewport.x * 2.0 - 1.0, 1.0 - pixel.y / uViewport.y * 2.0);

  vPixel = pixel;
  vCenter = center;
  vConic = conic;
  vColor = vec4(color, posOpacity.w);
  gl_Position = vec4(ndc, 0.0, 1.0);
}
`;

const FRAG = `#version 300 es
precision highp float;

// Step 5: evaluate the 2D Gaussian and alpha-blend.
in vec2 vPixel;
in vec3 vConic;
in vec4 vColor;
in vec2 vCenter;
out vec4 outColor;

void main() {
  vec2 d = vPixel - vCenter;
  float power = -0.5 * (vConic.x * d.x * d.x + vConic.z * d.y * d.y) - vConic.y * d.x * d.y;
  if (power > 0.0) discard;
  float alpha = min(0.99, vColor.a * exp(power));
  if (alpha < 1.0 / 255.0) discard;
  outColor = vec4(vColor.rgb * alpha, alpha);
}
`;

function compile(type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(shader));
  }
  return shader;
}

let program = null;
let uniforms = null;
let vao = null;

function setupWebGl() {
  gl = canvas.getContext("webgl2", { antialias: false, alpha: false });
  if (!gl) throw new Error("WebGL2 is required");
  program = gl.createProgram();
  gl.attachShader(program, compile(gl.VERTEX_SHADER, VERT));
  gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAG));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(program));
  }
  uniforms = {
    view: gl.getUniformLocation(program, "uView"),
    focal: gl.getUniformLocation(program, "uFocal"),
    viewport: gl.getUniformLocation(program, "uViewport"),
    texWidth: gl.getUniformLocation(program, "uTexWidth"),
    position: gl.getUniformLocation(program, "uPositionOpacity"),
    scale: gl.getUniformLocation(program, "uScale"),
    rotation: gl.getUniformLocation(program, "uRotation"),
    color: gl.getUniformLocation(program, "uColor"),
    order: gl.getUniformLocation(program, "uOrder"),
  };
  vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.disable(gl.DEPTH_TEST);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.clearColor(0.07, 0.08, 0.09, 1);
}

function makeTexture(unit) {
  const tex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

function uploadRgba32f(tex, unit, width, height, data) {
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, data);
}

function packScene(splats) {
  const count = splats.count;
  const texWidth = 2048;
  const texHeight = Math.ceil(count / texWidth);
  const texels = texWidth * texHeight;
  const position = new Float32Array(texels * 4);
  const scale = new Float32Array(texels * 4);
  const rotation = new Float32Array(texels * 4);
  const color = new Float32Array(texels * 4);
  for (let i = 0; i < count; i++) {
    position[i * 4] = splats.positions[i * 3];
    position[i * 4 + 1] = splats.positions[i * 3 + 1];
    position[i * 4 + 2] = splats.positions[i * 3 + 2];
    position[i * 4 + 3] = splats.colors[i * 4 + 3];
    scale[i * 4] = splats.scales[i * 3];
    scale[i * 4 + 1] = splats.scales[i * 3 + 1];
    scale[i * 4 + 2] = splats.scales[i * 3 + 2];
    rotation[i * 4] = splats.rotations[i * 4];
    rotation[i * 4 + 1] = splats.rotations[i * 4 + 1];
    rotation[i * 4 + 2] = splats.rotations[i * 4 + 2];
    rotation[i * 4 + 3] = splats.rotations[i * 4 + 3];
    color[i * 4] = splats.colors[i * 4];
    color[i * 4 + 1] = splats.colors[i * 4 + 1];
    color[i * 4 + 2] = splats.colors[i * 4 + 2];
  }
  const textures = {
    position: makeTexture(0),
    scale: makeTexture(1),
    rotation: makeTexture(2),
    color: makeTexture(3),
    order: makeTexture(4),
  };
  uploadRgba32f(textures.position, 0, texWidth, texHeight, position);
  uploadRgba32f(textures.scale, 1, texWidth, texHeight, scale);
  uploadRgba32f(textures.rotation, 2, texWidth, texHeight, rotation);
  uploadRgba32f(textures.color, 3, texWidth, texHeight, color);
  return { textures, texWidth, texHeight, count };
}

// ---------------------------------------------------------------------------
// 4. Sort by depth
// ---------------------------------------------------------------------------

function sortByDepth(splats, view, order, depths, frontToBack) {
  const count = splats.count;
  let minD = Infinity;
  let maxD = -Infinity;
  for (let i = 0; i < count; i++) {
    const x = splats.positions[i * 3];
    const y = splats.positions[i * 3 + 1];
    const z = splats.positions[i * 3 + 2];
    // Camera-space Z from the view matrix. Larger Z is farther away.
    const depth = view[2] * x + view[6] * y + view[10] * z + view[14];
    depths[i] = depth;
    if (depth < minD) minD = depth;
    if (depth > maxD) maxD = depth;
  }
  // 16-bit counting sort. WebGL draws back to front. The CPU path draws
  // front to back so a finished pixel can skip later Gaussians.
  const buckets = new Uint32Array(65536);
  const keys = new Uint16Array(count);
  const range = maxD - minD || 1;
  for (let i = 0; i < count; i++) {
    const bin = Math.min(65535, Math.floor(((depths[i] - minD) / range) * 65535));
    const key = frontToBack ? bin : 65535 - bin;
    keys[i] = key;
    buckets[key]++;
  }
  let sum = 0;
  for (let k = 0; k < 65536; k++) {
    const n = buckets[k];
    buckets[k] = sum;
    sum += n;
  }
  for (let i = 0; i < count; i++) {
    const key = keys[i];
    order[buckets[key]++] = i;
  }
}

function uploadOrder(tex, texWidth, texHeight, order, count) {
  const data = new Float32Array(texWidth * texHeight);
  data.set(order.subarray(0, count));
  gl.activeTexture(gl.TEXTURE0 + 4);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, texWidth, texHeight, 0, gl.RED, gl.FLOAT, data);
}

function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const width = Math.max(1, Math.floor(canvas.clientWidth * dpr));
  const height = Math.max(1, Math.floor(canvas.clientHeight * dpr));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
}

// ---------------------------------------------------------------------------
// Software path. Same projection as the vertex shader, then workers blend
// 16x16 tiles. Used when WebGL2 is missing or the renderer is software.
// ---------------------------------------------------------------------------

const TILE = 16;
let cov = null;
let proj = null;
let workers = [];
let cpuImage = null;
let cpuBusy = false;

function precomputeCovariance(splats) {
  const out = new Float32Array(splats.count * 6);
  for (let i = 0; i < splats.count; i++) {
    const sx = splats.scales[i * 3];
    const sy = splats.scales[i * 3 + 1];
    const sz = splats.scales[i * 3 + 2];
    const qw = splats.rotations[i * 4];
    const qx = splats.rotations[i * 4 + 1];
    const qy = splats.rotations[i * 4 + 2];
    const qz = splats.rotations[i * 4 + 3];
    const r00 = 1 - 2 * (qy * qy + qz * qz);
    const r01 = 2 * (qx * qy - qw * qz);
    const r02 = 2 * (qx * qz + qw * qy);
    const r10 = 2 * (qx * qy + qw * qz);
    const r11 = 1 - 2 * (qx * qx + qz * qz);
    const r12 = 2 * (qy * qz - qw * qx);
    const r20 = 2 * (qx * qz - qw * qy);
    const r21 = 2 * (qy * qz + qw * qx);
    const r22 = 1 - 2 * (qx * qx + qy * qy);
    const m00 = r00 * sx, m01 = r01 * sy, m02 = r02 * sz;
    const m10 = r10 * sx, m11 = r11 * sy, m12 = r12 * sz;
    const m20 = r20 * sx, m21 = r21 * sy, m22 = r22 * sz;
    out[i * 6] = m00 * m00 + m01 * m01 + m02 * m02;
    out[i * 6 + 1] = m00 * m10 + m01 * m11 + m02 * m12;
    out[i * 6 + 2] = m00 * m20 + m01 * m21 + m02 * m22;
    out[i * 6 + 3] = m10 * m10 + m11 * m11 + m12 * m12;
    out[i * 6 + 4] = m10 * m20 + m11 * m21 + m12 * m22;
    out[i * 6 + 5] = m20 * m20 + m21 * m21 + m22 * m22;
  }
  return out;
}

function projectSorted(splats, view, order, fx, fy, width, height) {
  const w00 = view[0], w01 = view[4], w02 = view[8];
  const w10 = view[1], w11 = view[5], w12 = view[9];
  const w20 = view[2], w21 = view[6], w22 = view[10];
  let visible = 0;
  for (let n = 0; n < splats.count; n++) {
    const i = order[n];
    const px = splats.positions[i * 3];
    const py = splats.positions[i * 3 + 1];
    const pz = splats.positions[i * 3 + 2];
    const camX = view[0] * px + view[4] * py + view[8] * pz + view[12];
    const camY = view[1] * px + view[5] * py + view[9] * pz + view[13];
    const camZ = view[2] * px + view[6] * py + view[10] * pz + view[14];
    if (camZ < 0.2) continue;
    const c00 = cov[i * 6], c01 = cov[i * 6 + 1], c02 = cov[i * 6 + 2];
    const c11 = cov[i * 6 + 3], c12 = cov[i * 6 + 4], c22 = cov[i * 6 + 5];
    const t00 = w00 * c00 + w01 * c01 + w02 * c02;
    const t01 = w00 * c01 + w01 * c11 + w02 * c12;
    const t02 = w00 * c02 + w01 * c12 + w02 * c22;
    const t10 = w10 * c00 + w11 * c01 + w12 * c02;
    const t11 = w10 * c01 + w11 * c11 + w12 * c12;
    const t12 = w10 * c02 + w11 * c12 + w12 * c22;
    const t20 = w20 * c00 + w21 * c01 + w22 * c02;
    const t21 = w20 * c01 + w21 * c11 + w22 * c12;
    const t22 = w20 * c02 + w21 * c12 + w22 * c22;
    const v00 = t00 * w00 + t01 * w01 + t02 * w02;
    const v01 = t00 * w10 + t01 * w11 + t02 * w12;
    const v02 = t00 * w20 + t01 * w21 + t02 * w22;
    const v11 = t10 * w10 + t11 * w11 + t12 * w12;
    const v12 = t10 * w20 + t11 * w21 + t12 * w22;
    const v22 = t20 * w20 + t21 * w21 + t22 * w22;
    const z = camZ;
    const z2 = z * z;
    const j00 = fx / z;
    const j02 = -(fx * camX) / z2;
    const j11 = -fy / z;
    const j12 = (fy * camY) / z2;
    const a = j00 * (j00 * v00 + j02 * v02) + j02 * (j00 * v02 + j02 * v22) + 0.3;
    const b = j00 * (j11 * v01 + j12 * v02) + j02 * (j11 * v12 + j12 * v22);
    const c = j11 * (j11 * v11 + j12 * v12) + j12 * (j11 * v12 + j12 * v22) + 0.3;
    const det = a * c - b * b;
    if (det <= 1e-8) continue;
    const mid = 0.5 * (a + c);
    const disc = Math.sqrt(Math.max(0.1, mid * mid - det));
    let radius = 3 * Math.sqrt(Math.max(mid + disc, mid - disc));
    if (radius > 512) radius = 512;
    const o = visible * 8;
    proj[o] = width * 0.5 + fx * camX / z;
    proj[o + 1] = height * 0.5 - fy * camY / z;
    proj[o + 2] = radius;
    proj[o + 3] = c / det;
    proj[o + 4] = -b / det;
    proj[o + 5] = a / det;
    proj[o + 6] = i;
    visible++;
  }
  return visible;
}

function setupCpu(splats) {
  ctx2d = canvas.getContext("2d", { alpha: false });
  cov = precomputeCovariance(splats);
  proj = new Float32Array(splats.count * 8);
  const workerCount = Math.max(1, Math.min(4, navigator.hardwareConcurrency || 2));
  workers = [];
  for (let i = 0; i < workerCount; i++) {
    workers.push(new Worker("./raster-worker.js"));
  }
}

function startWorkers(width, height) {
  const tilesX = Math.ceil(width / TILE);
  const tilesY = Math.ceil(height / TILE);
  const tileCount = tilesX * tilesY;
  for (let w = 0; w < workers.length; w++) {
    const tileIds = [];
    for (let t = w; t < tileCount; t += workers.length) tileIds.push(t);
    workers[w].postMessage({
      type: "init",
      colors: scene.colors,
      width,
      height,
      tilesX,
      tileIds,
    });
  }
}

function binTiles(visible, width, height) {
  const tilesX = Math.ceil(width / TILE);
  const tilesY = Math.ceil(height / TILE);
  const tileCount = tilesX * tilesY;
  const counts = new Uint32Array(tileCount);
  const lists = new Array(tileCount);
  for (let t = 0; t < tileCount; t++) lists[t] = [];
  for (let n = 0; n < visible; n++) {
    const o = n * 8;
    const cx = proj[o], cy = proj[o + 1], radius = proj[o + 2];
    const x0 = Math.max(0, Math.floor((cx - radius) / TILE));
    const x1 = Math.min(tilesX - 1, Math.floor((cx + radius) / TILE));
    const y0 = Math.max(0, Math.floor((cy - radius) / TILE));
    const y1 = Math.min(tilesY - 1, Math.floor((cy + radius) / TILE));
    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) lists[ty * tilesX + tx].push(n);
    }
  }
  let total = 0;
  for (let t = 0; t < tileCount; t++) {
    counts[t] = lists[t].length;
    total += lists[t].length;
  }
  const offsets = new Uint32Array(tileCount + 1);
  const items = new Uint32Array(total);
  let cursor = 0;
  for (let t = 0; t < tileCount; t++) {
    offsets[t] = cursor;
    const list = lists[t];
    for (let i = 0; i < list.length; i++) items[cursor++] = list[i];
  }
  offsets[tileCount] = cursor;
  return { offsets, items };
}

function drawCpu() {
  if (cpuBusy) return;
  cpuBusy = true;
  const view = viewMatrix();
  sortByDepth(scene, view, order, depths, true);
  needsSort = false;
  const fy = (canvas.height * 0.5) / Math.tan(camera.fov * 0.5);
  const visible = projectSorted(scene, view, order, fy, fy, canvas.width, canvas.height);
  const bins = binTiles(visible, canvas.width, canvas.height);
  if (!cpuImage || cpuImage.width !== canvas.width || cpuImage.height !== canvas.height) {
    cpuImage = ctx2d.createImageData(canvas.width, canvas.height);
    startWorkers(canvas.width, canvas.height);
  }
  const pending = workers.map((worker) => new Promise((resolve, reject) => {
    worker.onmessage = (event) => resolve(event.data.tiles);
    worker.onerror = reject;
    const projCopy = proj.slice(0, visible * 8);
    const offsetsCopy = bins.offsets.slice();
    const itemsCopy = bins.items.slice();
    worker.postMessage({
      type: "raster",
      proj: projCopy,
      offsets: offsetsCopy,
      items: itemsCopy,
    }, [projCopy.buffer, offsetsCopy.buffer, itemsCopy.buffer]);
  }));
  Promise.all(pending).then((groups) => {
    const pixels = cpuImage.data;
    for (const tiles of groups) {
      for (const tile of tiles) {
        for (let y = 0; y < tile.tileH; y++) {
          const src = y * tile.tileW * 4;
          const dst = ((tile.yStart + y) * canvas.width + tile.xStart) * 4;
          pixels.set(tile.rgba.subarray(src, src + tile.tileW * 4), dst);
        }
      }
    }
    ctx2d.putImageData(cpuImage, 0, 0);
    cpuBusy = false;
    dirty = needsSort;
    window.__lastDrawMs = performance.now() - window.__drawStart;
  }).catch((err) => {
    cpuBusy = false;
    throw err;
  });
}

// ---------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------

let scene = null;
let packed = null;
let order = null;
let depths = null;
let needsSort = true;
let dirty = true;
let lastWidth = 0;
let lastHeight = 0;

function frame() {
  resize();
  if (canvas.width !== lastWidth || canvas.height !== lastHeight) {
    lastWidth = canvas.width;
    lastHeight = canvas.height;
    dirty = true;
    cpuImage = null;
  }
  if (!scene || !dirty || cpuBusy) {
    requestAnimationFrame(frame);
    return;
  }

  window.__drawStart = performance.now();
  if (useCpu) {
    drawCpu();
    requestAnimationFrame(frame);
    return;
  }

  if (!packed) {
    requestAnimationFrame(frame);
    return;
  }

  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.clear(gl.COLOR_BUFFER_BIT);

  const view = viewMatrix();
  if (needsSort) {
    sortByDepth(scene, view, order, depths, false);
    uploadOrder(packed.textures.order, packed.texWidth, packed.texHeight, order, packed.count);
    needsSort = false;
  }

  const fy = (canvas.height * 0.5) / Math.tan(camera.fov * 0.5);
  const fx = fy;

  gl.useProgram(program);
  gl.uniformMatrix4fv(uniforms.view, false, view);
  gl.uniform2f(uniforms.focal, fx, fy);
  gl.uniform2f(uniforms.viewport, canvas.width, canvas.height);
  gl.uniform1i(uniforms.texWidth, packed.texWidth);
  gl.uniform1i(uniforms.position, 0);
  gl.uniform1i(uniforms.scale, 1);
  gl.uniform1i(uniforms.rotation, 2);
  gl.uniform1i(uniforms.color, 3);
  gl.uniform1i(uniforms.order, 4);

  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, packed.textures.position);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, packed.textures.scale);
  gl.activeTexture(gl.TEXTURE2);
  gl.bindTexture(gl.TEXTURE_2D, packed.textures.rotation);
  gl.activeTexture(gl.TEXTURE3);
  gl.bindTexture(gl.TEXTURE_2D, packed.textures.color);
  gl.activeTexture(gl.TEXTURE4);
  gl.bindTexture(gl.TEXTURE_2D, packed.textures.order);

  gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, packed.count);
  dirty = false;
  window.__lastDrawMs = performance.now() - window.__drawStart;
  requestAnimationFrame(frame);
}

async function main() {
  statusEl.textContent = "Loading " + SCENE_URL + "…";
  scene = await loadSplat(SCENE_URL);
  const bounds = sceneBounds(scene.positions, scene.count);
  camera.target = [
    (bounds.min[0] + bounds.max[0]) * 0.5,
    (bounds.min[1] + bounds.max[1]) * 0.5,
    (bounds.min[2] + bounds.max[2]) * 0.5,
  ];
  const extent = Math.max(
    bounds.max[0] - bounds.min[0],
    bounds.max[1] - bounds.min[1],
    bounds.max[2] - bounds.min[2]
  );
  camera.distance = extent * 0.9;

  order = new Uint32Array(scene.count);
  depths = new Float32Array(scene.count);
  for (let i = 0; i < scene.count; i++) order[i] = i;
  if (useCpu) setupCpu(scene);
  else {
    setupWebGl();
    packed = packScene(scene);
  }
  needsSort = true;
  dirty = true;
  statusEl.textContent = scene.count.toLocaleString() + " Gaussians. Drag to orbit.";
  document.title = "Gaussian splatting demo ready";
  window.__splatReady = true;
  window.__renderer = useCpu ? "cpu" : rendererInfo.name;
}

requestAnimationFrame(frame);
main().catch((err) => {
  console.error(err);
  statusEl.textContent = String(err.message || err);
});
