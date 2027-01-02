// Tile rasterizer for the software path.
// The main thread projects and sorts the Gaussians, then each worker blends
// a share of 16x16 tiles from front to back.

const TILE = 16;
const EXP = new Float32Array(1024);
for (let i = 0; i < 1024; i++) EXP[i] = Math.exp(-i / 64);

function fastExp(power) {
  const x = -power * 64;
  if (x >= 1023) return 0;
  const i = x | 0;
  return EXP[i] + (EXP[i + 1] - EXP[i]) * (x - i);
}

let colors = null;
let width = 0;
let height = 0;
let tilesX = 0;
let tileIds = null;

self.onmessage = (event) => {
  const msg = event.data;
  if (msg.type === "init") {
    colors = msg.colors;
    width = msg.width;
    height = msg.height;
    tilesX = msg.tilesX;
    tileIds = msg.tileIds;
    return;
  }
  if (msg.type !== "raster") return;

  const proj = msg.proj;
  const offsets = msg.offsets;
  const items = msg.items;
  const tiles = [];

  for (let t = 0; t < tileIds.length; t++) {
    const tileId = tileIds[t];
    const tx = tileId % tilesX;
    const ty = (tileId / tilesX) | 0;
    const xStart = tx * TILE;
    const yStart = ty * TILE;
    const xEnd = Math.min(width, xStart + TILE);
    const yEnd = Math.min(height, yStart + TILE);
    const tileW = xEnd - xStart;
    const tileH = yEnd - yStart;
    const trans = new Float32Array(TILE * TILE);
    const rgb = new Float32Array(TILE * TILE * 3);
    trans.fill(1);

    const begin = offsets[tileId];
    const end = offsets[tileId + 1];
    let opaque = 0;
    const tilePixels = tileW * tileH;
    for (let li = begin; li < end; li++) {
      if (opaque === tilePixels) break;
      const o = items[li] * 8;
      const cx = proj[o];
      const cy = proj[o + 1];
      const radius = proj[o + 2];
      const A = proj[o + 3];
      const B = proj[o + 4];
      const C = proj[o + 5];
      const id = proj[o + 6] | 0;
      const cr = colors[id * 4];
      const cg = colors[id * 4 + 1];
      const cb = colors[id * 4 + 2];
      const opacity = colors[id * 4 + 3];
      const y0 = Math.max(yStart, Math.ceil(cy - radius - 0.5));
      const y1 = Math.min(yEnd - 1, Math.floor(cy + radius - 0.5));
      for (let y = y0; y <= y1; y++) {
        const dy = y + 0.5 - cy;
        const maxDx = Math.sqrt(Math.max(0, radius * radius - dy * dy));
        const x0 = Math.max(xStart, Math.ceil(cx - maxDx - 0.5));
        const x1 = Math.min(xEnd - 1, Math.floor(cx + maxDx - 0.5));
        for (let x = x0; x <= x1; x++) {
          const local = (y - yStart) * TILE + (x - xStart);
          const T = trans[local];
          if (T < 1 / 255) continue;
          const dx = x + 0.5 - cx;
          // Same 2D Gaussian as the fragment shader: exp(-1/2 x^T Sigma^{-1} x).
          const power = -0.5 * (A * dx * dx + C * dy * dy) - B * dx * dy;
          if (power > 0) continue;
          const alpha = Math.min(0.99, opacity * fastExp(power));
          if (alpha < 1 / 255) continue;
          const w = T * alpha;
          const p = local * 3;
          rgb[p] += cr * w;
          rgb[p + 1] += cg * w;
          rgb[p + 2] += cb * w;
          const next = T * (1 - alpha);
          trans[local] = next;
          if (next < 1 / 255) opaque++;
        }
      }
    }

    const rgba = new Uint8ClampedArray(tileW * tileH * 4);
    let at = 0;
    for (let y = 0; y < tileH; y++) {
      for (let x = 0; x < tileW; x++) {
        const local = y * TILE + x;
        const remain = trans[local];
        rgba[at++] = Math.min(255, (rgb[local * 3] + 0.07 * remain) * 255);
        rgba[at++] = Math.min(255, (rgb[local * 3 + 1] + 0.08 * remain) * 255);
        rgba[at++] = Math.min(255, (rgb[local * 3 + 2] + 0.09 * remain) * 255);
        rgba[at++] = 255;
      }
    }
    tiles.push({ tileId, xStart, yStart, tileW, tileH, rgba });
  }

  self.postMessage({ type: "done", tiles }, tiles.map((tile) => tile.rgba.buffer));
};
