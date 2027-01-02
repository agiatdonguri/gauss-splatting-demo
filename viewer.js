// Small Gaussian splat viewer.
// Steps, in order:
//   1. Load a splat file
//   2. Build an orbit camera
//   3. Project each 3D Gaussian to a 2D ellipse
//   4. Sort the ellipses by depth
//   5. Alpha-blend them from back to front
//
// The math follows the published 3D Gaussian Splatting projection:
// world covariance from scale and rotation, then EWA projection with the
// Jacobian of the camera, then a screen-space Gaussian falloff.

const SCENE_URL = "./scenes/knock/scene.splat";

const canvas = document.getElementById("view");
const statusEl = document.getElementById("status");
const gl = canvas.getContext("webgl2", { antialias: false, alpha: false });

if (!gl) {
  statusEl.textContent = "This demo needs WebGL2.";
  throw new Error("WebGL2 is required");
}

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

const program = gl.createProgram();
gl.attachShader(program, compile(gl.VERTEX_SHADER, VERT));
gl.attachShader(program, compile(gl.FRAGMENT_SHADER, FRAG));
gl.linkProgram(program);
if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
  throw new Error(gl.getProgramInfoLog(program));
}

const uniforms = {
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

const vao = gl.createVertexArray();
gl.bindVertexArray(vao);
gl.disable(gl.DEPTH_TEST);
gl.enable(gl.BLEND);
gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
gl.clearColor(0.07, 0.08, 0.09, 1);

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
// 4. Sort by depth, back to front
// ---------------------------------------------------------------------------

function sortByDepth(splats, view, order, depths) {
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
  // 16-bit counting sort. Larger depth is drawn first.
  const buckets = new Uint32Array(65536);
  const keys = new Uint16Array(count);
  const range = maxD - minD || 1;
  for (let i = 0; i < count; i++) {
    const key = 65535 - Math.min(65535, Math.floor(((depths[i] - minD) / range) * 65535));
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
  }
  if (!packed || !dirty) {
    requestAnimationFrame(frame);
    return;
  }

  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.clear(gl.COLOR_BUFFER_BIT);

  const view = viewMatrix();
  if (needsSort) {
    sortByDepth(scene, view, order, depths);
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

  packed = packScene(scene);
  order = new Uint32Array(scene.count);
  depths = new Float32Array(scene.count);
  for (let i = 0; i < scene.count; i++) order[i] = i;
  needsSort = true;
  dirty = true;
  statusEl.textContent = scene.count.toLocaleString() + " Gaussians. Drag to orbit.";
  document.title = "Gaussian splatting demo ready";
  window.__splatReady = true;
}

requestAnimationFrame(frame);
main().catch((err) => {
  console.error(err);
  statusEl.textContent = String(err.message || err);
});
