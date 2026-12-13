// 智宠擂台 — FurPet: a fluffy, cinematic, fully procedural 3D pet. Drop-in replacement for `Pet` in pets.js.
//
// Model: one star-shaped SDF body (belly + head + cheeks + muzzle, smooth-unioned) sampled on a cube-sphere,
// plus small SDF parts (arms, feet, ears, tail) merged into ONE geometry with a part/bone id per vertex.
// Fur: instanced shells (one draw call) extruded along the normal and combed along a flow field, with a tiling
// strand texture (per-strand height / radius / id) + a clump field, tapering strands, root occlusion, light tips,
// Kajiya-Kay dual-lobe sheen and backlit translucency evaluated against the scene's own three.js lights, plus a
// few long tuft cards to break the silhouette. Face: 3D eyes (procedural iris with parallax, dilating pupil,
// wet analytic reflections), eyelids that blink and shape expressions, painted furry brows, an SDF mouth that
// morphs between expressions, blush, a glossy nose. Everything shares geometry, textures and shader programs.
import * as THREE from 'three';
import { PET_COLORS, makeLook, colorOf, Egg } from './pets.js';

export { PET_COLORS, makeLook, colorOf, Egg };

/* =====================================================================================================
   palettes
   ===================================================================================================== */
// fur tones per colour id (sRGB). main / tip / root / pattern (muzzle, belly) / iris
const FUR = {
  lime: { main: 0xd2ee5a, tip: 0xf1ffb8, root: 0x6f9a26, pat: 0xfbffe6, iris: 0x7a4317, iris2: 0xe0a53c },
  sky: { main: 0x8a9bff, tip: 0xdfe5ff, root: 0x2f3fb5, pat: 0xeef1ff, iris: 0x7b3f12, iris2: 0xf0b545 },
  blue: { main: 0x3f55ff, tip: 0x7d90ff, root: 0x0c1478, pat: 0xb9c4ff, iris: 0x8a4a0e, iris2: 0xffc54a },
  coral: { main: 0xff8ca4, tip: 0xffe0e7, root: 0xa53e57, pat: 0xfff2f5, iris: 0x4b2a6e, iris2: 0x9d73d8 },
  mint: { main: 0x80dca6, tip: 0xdcfbe8, root: 0x2f8257, pat: 0xf2fff7, iris: 0x6b3a14, iris2: 0xd09a3b },
  snow: { main: 0xefefe8, tip: 0xffffff, root: 0x9a9a92, pat: 0xffffff, iris: 0x2e4fa8, iris2: 0x7fb2ff },
  grey: { main: 0xa9a9a6, tip: 0xeeeeea, root: 0x3e3e3c, pat: 0xf1f1ee, iris: 0x4a2d16, iris2: 0xa77840 },
};
const IRIS_ALT = [[0x7a4317, 0xe0a53c], [0x1d6f78, 0x6fe0d2], [0x2c3fa8, 0x86a8ff], [0x3c7a2a, 0xb6e05a], [0x5a3290, 0xc49bff], [0x6b3a14, 0xd8a24a]];

function lcg(seed) { let s = (seed >>> 0) || 1; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }
function hashStr(str) { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }

/* =====================================================================================================
   shared procedural textures
   ===================================================================================================== */
const STRAND_N = 512, STRAND_CELLS = 44;      // texels / strand cells per tile
const CLUMP_N = 128, CLUMP_CELLS = 7;         // clump cells per clump tile
const CLUMP_TILE = 2.0;                       // clump tile = 2 strand tiles
const TILE = 0.56;                            // world (pet) units per strand tile
let TEX = null;
function textures() {
  if (TEX) return TEX;
  // strand map: R height, G distance to strand centre (cell units * 2, 1 = half a cell), B per-strand id, A 1
  const r = lcg(1234567);
  const C = STRAND_CELLS, N = STRAND_N;
  const cx = new Float32Array(C * C), cy = new Float32Array(C * C), ch = new Float32Array(C * C), cr = new Float32Array(C * C), cid = new Float32Array(C * C);
  for (let i = 0; i < C * C; i++) {
    cx[i] = 0.18 + r() * 0.64; cy[i] = 0.18 + r() * 0.64;
    const under = r() < 0.22;
    ch[i] = under ? 0.25 + r() * 0.3 : 0.55 + Math.pow(r(), 0.7) * 0.45;
    cr[i] = under ? 0.75 + r() * 0.2 : 0.85 + r() * 0.3;
    cid[i] = r();
  }
  const sd = new Uint8Array(N * N * 4);
  const cell = N / C;
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const fx = (x + 0.5) / cell, fy = (y + 0.5) / cell;
    const ix = Math.floor(fx), iy = Math.floor(fy);
    let best = 9, bh = 0, bid = 0;
    for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
      const jx = ix + ox, jy = iy + oy;
      const k = ((jy + C) % C) * C + ((jx + C) % C);
      const dx = fx - (jx + cx[k]), dy = fy - (jy + cy[k]);
      const d = Math.sqrt(dx * dx + dy * dy) / (0.5 * cr[k]);
      if (d < best) { best = d; bh = ch[k]; bid = cid[k]; }
    }
    const o = (y * N + x) * 4;
    sd[o] = best < 1 ? Math.round(bh * 255) : 0;
    sd[o + 1] = Math.round(Math.min(1, best) * 255);
    sd[o + 2] = Math.round(bid * 255);
    sd[o + 3] = 255;
  }
  const strand = new THREE.DataTexture(sd, N, N, THREE.RGBAFormat);
  strand.wrapS = strand.wrapT = THREE.RepeatWrapping; strand.magFilter = THREE.LinearFilter; strand.minFilter = THREE.LinearFilter;
  strand.generateMipmaps = false; strand.needsUpdate = true;
  // clump map: RG vector to clump centre (in clump-tile uv * CLUMP_CELLS, packed), B clump random
  const K = CLUMP_CELLS, M = CLUMP_N;
  const kx = [], ky = [], kr = [];
  for (let i = 0; i < K * K; i++) { kx.push(0.2 + r() * 0.6); ky.push(0.2 + r() * 0.6); kr.push(r()); }
  const cd = new Uint8Array(M * M * 4);
  const kc = M / K;
  for (let y = 0; y < M; y++) for (let x = 0; x < M; x++) {
    const fx = (x + 0.5) / kc, fy = (y + 0.5) / kc;
    const ix = Math.floor(fx), iy = Math.floor(fy);
    let best = 9, bx = 0, by = 0, br = 0;
    for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
      const jx = ix + ox, jy = iy + oy, k = ((jy + K) % K) * K + ((jx + K) % K);
      const dx = (jx + kx[k]) - fx, dy = (jy + ky[k]) - fy, d = dx * dx + dy * dy;
      if (d < best) { best = d; bx = dx; by = dy; br = kr[k]; }
    }
    const o = (y * M + x) * 4;
    cd[o] = Math.round((0.5 + bx * 0.5) * 255); cd[o + 1] = Math.round((0.5 + by * 0.5) * 255); cd[o + 2] = Math.round(br * 255); cd[o + 3] = 255;
  }
  const clump = new THREE.DataTexture(cd, M, M, THREE.RGBAFormat);
  clump.wrapS = clump.wrapT = THREE.RepeatWrapping; clump.magFilter = THREE.NearestFilter; clump.minFilter = THREE.NearestFilter;
  clump.generateMipmaps = false; clump.needsUpdate = true;
  // contact shadow: tight dark core + wide soft falloff
  const sc = document.createElement('canvas'); sc.width = sc.height = 128;
  const g = sc.getContext('2d');
  const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  gr.addColorStop(0, 'rgba(0,0,0,0.82)'); gr.addColorStop(0.32, 'rgba(0,0,0,0.6)'); gr.addColorStop(0.62, 'rgba(0,0,0,0.22)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  const shadow = new THREE.CanvasTexture(sc);
  // eyelid gradient: white skin, dark lash line at the lid edge (v = 1 at the edge)
  const lc = document.createElement('canvas'); lc.width = 4; lc.height = 64;
  const lg = lc.getContext('2d');
  const lgr = lg.createLinearGradient(0, 0, 0, 64);
  lgr.addColorStop(0, '#ffffff'); lgr.addColorStop(0.78, '#f0f0f0'); lgr.addColorStop(0.86, '#555'); lgr.addColorStop(0.93, '#121212'); lgr.addColorStop(1, '#0a0a0a');
  lg.fillStyle = lgr; lg.fillRect(0, 0, 4, 64);
  const lid = new THREE.CanvasTexture(lc); lid.colorSpace = THREE.SRGBColorSpace;
  const lc2 = document.createElement('canvas'); lc2.width = 4; lc2.height = 64;
  const lg2 = lc2.getContext('2d'); const lgr2 = lg2.createLinearGradient(0, 0, 0, 64);
  lgr2.addColorStop(0, '#ffffff'); lgr2.addColorStop(0.85, '#f4f4f4'); lgr2.addColorStop(1, '#b8b8b8');
  lg2.fillStyle = lgr2; lg2.fillRect(0, 0, 4, 64);
  const lidL = new THREE.CanvasTexture(lc2); lidL.colorSpace = THREE.SRGBColorSpace;
  TEX = { strand, clump, shadow, lid, lidL };
  return TEX;
}

/* =====================================================================================================
   SDF helpers + geometry
   ===================================================================================================== */
function sdEll(x, y, z, rx, ry, rz) {
  const k0 = Math.sqrt((x / rx) ** 2 + (y / ry) ** 2 + (z / rz) ** 2);
  const k1 = Math.sqrt((x / (rx * rx)) ** 2 + (y / (ry * ry)) ** 2 + (z / (rz * rz)) ** 2);
  return k1 < 1e-9 ? -Math.min(rx, ry, rz) : k0 * (k0 - 1) / k1;
}
function smin(a, b, k) { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; }
function smax(a, b, k) { return -smin(-a, -b, k); }
function sdRoundCone(x, y, z, r1, r2, h) { // IQ, axis +y from origin
  const qx = Math.hypot(x, z), b = (r1 - r2) / h, a = Math.sqrt(Math.max(0, 1 - b * b));
  const k = qx * -b + y * a; // dot(q, vec2(-b, a))
  if (k < 0) return Math.hypot(qx, y) - r1;
  if (k > a * h) return Math.hypot(qx, y - h) - r2;
  return qx * a + y * b - r1;
}

// layout constants (pet units, ground y=0, face +z). Shared by geometry, shaders and JS animation.
const L = {
  eyeX: 0.305, eyeY: 0.9, eyeR: 0.235, eyeSY: 1.12, eyeSZ: 0.78, eyeEmbed: 0.115,
  mouthY: 0.585, noseY: 0.675, cheekX: 0.6, cheekY: 0.63,
  headPivotY: 0.55, shoulderX: 0.86, shoulderY: 0.78,
};

function bodySDF(x, y, z) {
  let d = sdEll(x, y - 0.64, z, 1.0, 0.66, 0.9);
  d = smin(d, sdEll(x, y - 1.06, z - 0.03, 0.85, 0.72, 0.8), 0.38);
  d = smin(d, sdEll(Math.abs(x) - 0.52, y - 0.72, z - 0.4, 0.36, 0.28, 0.32), 0.14);
  d = smin(d, sdEll(x, y - 0.64, z - 0.66, 0.27, 0.17, 0.2), 0.12);
  d = smax(d, 0.02 - y, 0.18);
  return d;
}

function partSDF(kind, x, y, z) {
  switch (kind) {
    case 'arm': return sdEll(x, y, z, 0.2, 0.25, 0.21);
    case 'foot': return smax(sdEll(x, y, z, 0.25, 0.15, 0.33), -y - 0.07, 0.06);
    case 'earCat': return sdRoundCone(x, y + 0.04, z * 2.1, 0.19, 0.035, 0.34) / 1.6;
    case 'earBunny': return sdRoundCone(x, y + 0.02, z * 2.0, 0.12, 0.095, 0.52) / 1.5;
    case 'earBear': return sdEll(x, y, z, 0.19, 0.18, 0.1);
    case 'earNub': return sdEll(x, y, z, 0.17, 0.16, 0.09);
    case 'tailBall': return sdEll(x, y, z, 0.2, 0.2, 0.2);
    case 'tailCurl': return sdRoundCone(x, y, z, 0.12, 0.17, 0.3);
    default: return 1;
  }
}

function gradient(f, x, y, z, out) {
  const e = 0.0025;
  out[0] = f(x + e, y, z) - f(x - e, y, z); out[1] = f(x, y + e, z) - f(x, y - e, z); out[2] = f(x, y, z + e) - f(x, y, z - e);
  const l = Math.hypot(out[0], out[1], out[2]) || 1; out[0] /= l; out[1] /= l; out[2] /= l;
}
function marchOut(f, cx, cy, cz, dx, dy, dz, maxT) {
  let a = 0, b = maxT;
  // coarse
  const steps = 40;
  let prev = 0;
  for (let i = 1; i <= steps; i++) {
    const t = maxT * i / steps;
    if (f(cx + dx * t, cy + dy * t, cz + dz * t) > 0) { a = prev; b = t; break; }
    prev = t;
  }
  for (let i = 0; i < 26; i++) { const m = (a + b) / 2; if (f(cx + dx * m, cy + dy * m, cz + dz * m) > 0) b = m; else a = m; }
  return (a + b) / 2;
}

// Builds a cube-sphere sampled star-shaped part. cb(p, n, out) fills per-vertex data.
function samplePart(f, center, n, maxT, uvScale, uvOff, part, data, perVertex) {
  const faces = [[0, 1, 2, 1], [0, 1, 2, -1], [1, 2, 0, 1], [1, 2, 0, -1], [2, 0, 1, 1], [2, 0, 1, -1]];
  const g = [0, 0, 0];
  const base = data.pos.length / 3;
  let vi = base;
  for (let fi = 0; fi < 6; fi++) {
    const [ia, ib, ic, s] = faces[fi];
    const start = vi;
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
      // equal-angle cube map for even density
      const ua = Math.tan((i / n * 2 - 1) * Math.PI / 4), ub = Math.tan((j / n * 2 - 1) * Math.PI / 4);
      const d = [0, 0, 0]; d[ia] = ua * s; d[ib] = ub; d[ic] = s;
      const l = Math.hypot(d[0], d[1], d[2]); d[0] /= l; d[1] /= l; d[2] /= l;
      const t = marchOut(f, center[0], center[1], center[2], d[0], d[1], d[2], maxT);
      const px = center[0] + d[0] * t, py = center[1] + d[1] * t, pz = center[2] + d[2] * t;
      gradient(f, px, py, pz, g);
      data.pos.push(px, py, pz); data.nor.push(g[0], g[1], g[2]);
      const arc = Math.PI / 4 * t * uvScale;
      data.uv.push(uvOff[0] + fi * 7.31 + (i / n * 2 - 1) * arc / TILE, uvOff[1] + fi * 3.17 + (j / n * 2 - 1) * arc / TILE);
      data.bone.push(part);
      perVertex(px, py, pz, g, data);
      vi++;
    }
    // pick the winding that faces outward (test the middle quad)
    const P = data.pos, m0 = start + (n >> 1) * (n + 1) + (n >> 1);
    const ax = P[(m0 + 1) * 3] - P[m0 * 3], ay = P[(m0 + 1) * 3 + 1] - P[m0 * 3 + 1], az = P[(m0 + 1) * 3 + 2] - P[m0 * 3 + 2];
    const bx = P[(m0 + n + 1) * 3] - P[m0 * 3], by = P[(m0 + n + 1) * 3 + 1] - P[m0 * 3 + 1], bz = P[(m0 + n + 1) * 3 + 2] - P[m0 * 3 + 2];
    const cxx = ay * bz - az * by, cyy = az * bx - ax * bz, czz = ax * by - ay * bx;
    const N0 = data.nor;
    const ccw = cxx * N0[m0 * 3] + cyy * N0[m0 * 3 + 1] + czz * N0[m0 * 3 + 2] > 0;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const a = start + j * (n + 1) + i, b = a + 1, c = a + n + 1, dd = c + 1;
      if (ccw) data.idx.push(a, b, dd, a, dd, c); else data.idx.push(a, dd, b, a, c, dd);
    }
  }
  void base;
}

function tangentize(fx, fy, fz, n) {
  const d = fx * n[0] + fy * n[1] + fz * n[2];
  let tx = fx - n[0] * d, ty = fy - n[1] * d, tz = fz - n[2] * d;
  const l = Math.hypot(tx, ty, tz);
  if (l < 1e-4) { tx = 0; ty = 0; tz = 0; return [0, 0, 0]; }
  return [tx / l, ty / l, tz / l];
}
function sstep(a, b, x) { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); }

// eye centres on the head surface (computed once)
let EYES = null;
function eyeFrames() {
  if (EYES) return EYES;
  EYES = [-1, 1].map((s) => {
    const x = L.eyeX * s, y = L.eyeY;
    const t = marchOut(bodySDF, x, y, 0, 0, 0, 1, 2);
    const g = [0, 0, 0]; gradient(bodySDF, x, y, t, g);
    const c = new THREE.Vector3(x - g[0] * L.eyeEmbed, y - g[1] * L.eyeEmbed, t - g[2] * L.eyeEmbed);
    return { c, n: new THREE.Vector3(g[0], g[1], g[2]), surf: new THREE.Vector3(x, y, t) };
  });
  return EYES;
}
function surfacePoint(x, y) { const t = marchOut(bodySDF, x, y, 0, 0, 0, 1, 2); const g = [0, 0, 0]; gradient(bodySDF, x, y, t, g); return { p: new THREE.Vector3(x, y, t), n: new THREE.Vector3(g[0], g[1], g[2]) }; }

const PARTS = { body: 0, armL: 1, armR: 2, footL: 3, footR: 4, earL: 5, earR: 6, tail: 7 };
const SHOULDER = [new THREE.Vector3(-L.shoulderX, L.shoulderY, 0.12), new THREE.Vector3(L.shoulderX, L.shoulderY, 0.12)];
const ARM_C = [new THREE.Vector3(-0.93, 0.62, 0.2), new THREE.Vector3(0.93, 0.62, 0.2)];
const FOOT_C = [new THREE.Vector3(-0.42, 0.12, 0.2), new THREE.Vector3(0.42, 0.12, 0.2)];

function earSpec(ears) {
  switch (ears) {
    case 'cat': return { kind: 'earCat', x: 0.5, y: 1.52, z: -0.02, rz: 0.42, len: 0.6 };
    case 'bunny': return { kind: 'earBunny', x: 0.3, y: 1.62, z: -0.08, rz: 0.2, len: 0.55 };
    case 'bear': return { kind: 'earBear', x: 0.6, y: 1.48, z: -0.02, rz: 0.5, len: 0.75 };
    case 'sprout': case 'antenna': return { kind: 'earNub', x: 0.6, y: 1.5, z: -0.04, rz: 0.62, len: 0.8 };
    default: return null;
  }
}

const GEO = new Map();
function shapeKey(look) { return (look.ears || 'none') + '|' + (look.tail || 'none') + '|' + (look.kind === 'referee' ? 'ref' : 'pet'); }

function buildShape(look) {
  const key = shapeKey(look);
  if (GEO.has(key)) return GEO.get(key);
  const ref = look.kind === 'referee';
  const data = { pos: [], nor: [], uv: [], bone: [], len: [], flow: [], pat: [], idx: [] };
  const eyes = eyeFrames();
  const nose = new THREE.Vector3(0, L.noseY, 0.9);
  const tmp = new THREE.Vector3();
  // body
  samplePart(bodySDF, [0, 0.86, 0.04], 30, 2.5, 1, [0.13, 0.71], 0, data, (x, y, z, n, d) => {
    let len = 1;
    // around the eyes: no fur on the eyeball, short fur on the rim
    for (const e of eyes) {
      const ex = (x - e.c.x) / (L.eyeR * 1.0), ey = (y - e.c.y) / (L.eyeR * L.eyeSY), ez = (z - e.c.z) / (L.eyeR * L.eyeSZ);
      const de = Math.sqrt(ex * ex + ey * ey + ez * ez);
      len = Math.min(len, sstep(1.0, 1.3, de));
    }
    const front = sstep(0.35, 0.75, n[2]);
    // muzzle + mouth: short velvet
    const dm = Math.hypot(x / 0.3, (y - (L.mouthY + 0.05)) / 0.19);
    len *= 1 - front * (1 - sstep(0.55, 1.25, dm)) * 0.82;
    // cheeks: fluffy
    const dc = Math.hypot((Math.abs(x) - 0.72) / 0.3, (y - 0.7) / 0.28);
    len *= 1 + (1 - sstep(0.4, 1.2, dc)) * 0.55;
    // crown tuft
    const dt = Math.hypot(x / 0.4, (z - 0.1) / 0.45) + Math.max(0, 1.6 - y) * 2.5;
    len *= 1 + (1 - sstep(0.3, 1.2, dt)) * 0.6;
    // belly slightly shorter, bottom fades to the floor
    len *= 0.88 + 0.12 * sstep(0.2, 0.6, y);
    len *= sstep(0.03, 0.26, y);
    if (ref) {
      // the striped vest covers the lower body (fur spills over the collar)
      const vestTop = 0.5 + 0.06 * (1 - front);
      len *= sstep(vestTop - 0.02, vestTop + 0.07, y);
      len *= 1 + (1 - sstep(0.0, 0.16, Math.abs(y - vestTop - 0.1))) * 0.35;
      // short under the cap
      if (y > 1.56) len *= 0.15; else if (y > 1.5) len *= 0.6;
    }
    d.len.push(Math.max(0, len));
    // flow: down, away from the nose on the face, backwards on the crown, a small whorl on top
    tmp.set(x - nose.x, y - nose.y, z - nose.z).normalize();
    let fx = 0, fy = -1, fz = -0.25;
    const fw = front * sstep(0.35, 1.25, y);
    fx += tmp.x * 1.4 * fw; fy += tmp.y * 0.6 * fw; fz += tmp.z * 0.3 * fw;
    const top = sstep(1.45, 1.78, y);
    fz -= 1.2 * top;
    fx += -z * 0.25 * top; fz += x * 0.25 * top;
    const t = tangentize(fx, fy, fz, n);
    d.flow.push(t[0], t[1], t[2]);
    d.pat.push(0, 0);
  });
  // arms
  for (let s = 0; s < 2; s++) {
    const c = ARM_C[s];
    samplePart((x, y, z) => partSDF('arm', x - c.x, y - c.y, z - c.z), [c.x, c.y, c.z], 8, 0.6, 1, [0.5 + s, 0.3], PARTS.armL + s, data, (x, y, z, n, d) => {
      d.len.push(0.7 * (ref ? 1.0 : 1));
      const t = tangentize((s ? 1 : -1) * 0.4, -1, 0.1, n); d.flow.push(t[0], t[1], t[2]);
      d.pat.push(sstep(c.y, c.y - 0.25, y), 0);
    });
  }
  // feet
  for (let s = 0; s < 2; s++) {
    const c = FOOT_C[s];
    samplePart((x, y, z) => partSDF('foot', x - c.x, y - c.y, z - c.z), [c.x, c.y + 0.02, c.z], 8, 0.6, 1, [0.9 + s, 0.4], PARTS.footL + s, data, (x, y, z, n, d) => {
      d.len.push(0.42 * sstep(-0.3, 0.2, n[1]));
      const t = tangentize(0, -0.3, 1, n); d.flow.push(t[0], t[1], t[2]);
      // pads on the sole front
      d.pat.push(0, sstep(-0.2, -0.75, n[1]));
    });
  }
  // ears
  const es = earSpec(look.ears);
  if (es) for (let s = 0; s < 2; s++) {
    const sg = s ? 1 : -1;
    const ex = es.x * sg, ey = es.y, ez = es.z;
    const rot = -es.rz * sg;
    const cr = Math.cos(rot), sr = Math.sin(rot);
    const f = (x, y, z) => { const lx = x - ex, ly = y - ey, lz = z - ez; const rx = lx * cr + ly * sr, ry = -lx * sr + ly * cr; return partSDF(es.kind, rx, ry, lz); };
    const cy = es.kind === 'earBunny' ? 0.22 : es.kind === 'earCat' ? 0.1 : 0;
    const ccx = ex - sr * cy, ccy = ey + cr * cy;
    samplePart(f, [ccx, ccy, ez], 9, 0.9, 1, [1.3 + s, 0.9], PARTS.earL + s, data, (x, y, z, n, d) => {
      const lx = x - ex, ly = y - ey; const ry = -lx * sr + ly * cr;
      const inner = sstep(0.2, 0.75, n[2]) * sstep(0.02, 0.1, ry + 0.05);
      d.len.push(es.len * (1 - inner * 0.8));
      const t = tangentize(-sr, cr, 0, n); d.flow.push(t[0], t[1], t[2]);
      const tipH = es.kind === 'earBunny' ? 0.55 : es.kind === 'earCat' ? 0.3 : 0.2;
      d.pat.push(sstep(tipH * 0.55, tipH, ry), inner);
    });
  }
  // tail
  if (look.tail === 'ball' || look.tail === 'curl') {
    const ball = look.tail === 'ball';
    const c = ball ? new THREE.Vector3(0, 0.46, -0.9) : new THREE.Vector3(0, 0.5, -0.82);
    const tilt = ball ? 0 : -0.75; const ct = Math.cos(tilt), st = Math.sin(tilt);
    const f = (x, y, z) => { const lx = x - c.x, ly = y - c.y, lz = z - c.z; const ry = ly * ct - lz * st, rz = ly * st + lz * ct; return partSDF(ball ? 'tailBall' : 'tailCurl', lx, ry, rz); };
    const cc = ball ? [c.x, c.y, c.z] : [c.x, c.y + 0.15 * ct, c.z - 0.15 * st];
    samplePart(f, cc, 9, 0.9, 1, [2.2, 1.7], PARTS.tail, data, (x, y, z, n, d) => {
      d.len.push(ball ? 1.75 : 1.5);
      const t = tangentize(0, ball ? -0.2 : 0.6, -1, n); d.flow.push(t[0], t[1], t[2]);
      const along = ball ? sstep(-0.2, 0.25, c.z - z) : sstep(0, 0.45, (y - c.y) * ct - (z - c.z) * st);
      d.pat.push(along, 0);
    });
  }
  const base = new THREE.BufferGeometry();
  base.setAttribute('position', new THREE.Float32BufferAttribute(data.pos, 3));
  base.setAttribute('normal', new THREE.Float32BufferAttribute(data.nor, 3));
  base.setAttribute('uv', new THREE.Float32BufferAttribute(data.uv, 2));
  base.setAttribute('aBone', new THREE.Float32BufferAttribute(data.bone, 1));
  base.setAttribute('aLen', new THREE.Float32BufferAttribute(data.len, 1));
  base.setAttribute('aFlow', new THREE.Float32BufferAttribute(data.flow, 3));
  base.setAttribute('aPat', new THREE.Float32BufferAttribute(data.pat, 2));
  base.setIndex(data.idx);
  const layers = new Float32Array(MAX_SHELLS + 1); for (let i = 0; i <= MAX_SHELLS; i++) layers[i] = i;
  const layerAttr = new THREE.InstancedBufferAttribute(layers, 1);
  const shape = { key, base, layerAttr, tiers: new Map(), cards: buildCards(look, data), vest: ref ? buildVest() : null, proxy: null };
  GEO.set(key, shape);
  return shape;
}
const MAX_SHELLS = 48;
function shellGeometry(shape, shells) {
  let g = shape.tiers.get(shells);
  if (g) return g;
  g = new THREE.InstancedBufferGeometry();
  for (const k in shape.base.attributes) g.setAttribute(k, shape.base.attributes[k]);
  g.setIndex(shape.base.index);
  g.setAttribute('aLayer', shape.layerAttr);
  g.instanceCount = shells + 1;
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.9, 0), 1.9);
  g.boundingBox = new THREE.Box3(new THREE.Vector3(-1.6, -0.2, -1.6), new THREE.Vector3(1.6, 2.4, 1.6));
  shape.tiers.set(shells, g);
  return g;
}

// tuft cards: little ribbons of long hair on the crown, cheeks and tail
function buildCards(look, data) {
  const r = lcg(hashStr(shapeKey(look)) + 77);
  const pos = [], nor = [], flow = [], uvs = [], tt = [], bone = [], idx = [];
  const g = [0, 0, 0];
  function card(px, py, pz, part, f, length, width, lift, droop) {
    gradient(f, px, py, pz, g);
    const n = new THREE.Vector3(g[0], g[1], g[2]);
    const fl = new THREE.Vector3(0, -1, -0.3);
    if (part === 7) fl.set(0, 0.3, -1);
    fl.addScaledVector(n, -fl.dot(n)).normalize();
    const side = new THREE.Vector3().crossVectors(n, fl).normalize();
    const seed = r();
    const base = pos.length / 3;
    const SEG = 5;
    const p = new THREE.Vector3(px, py, pz).addScaledVector(n, -0.01);
    const dir = new THREE.Vector3().copy(n).multiplyScalar(lift).addScaledVector(fl, 1 - lift).normalize();
    for (let i = 0; i <= SEG; i++) {
      const t = i / SEG;
      for (let k = 0; k < 2; k++) {
        const w = width * (1 - 0.35 * t) * (k ? 0.5 : -0.5);
        pos.push(p.x + side.x * w, p.y + side.y * w, p.z + side.z * w);
        nor.push(n.x, n.y, n.z); flow.push(dir.x, dir.y, dir.z); uvs.push(k, seed); tt.push(t); bone.push(part);
      }
      // advance
      const step = length / SEG;
      p.addScaledVector(dir, step);
      dir.y -= droop * step * 4; dir.addScaledVector(fl, step * 2).normalize();
      if (i < SEG) { const a = base + i * 2; idx.push(a, a + 1, a + 3, a, a + 3, a + 2); }
    }
  }
  const ref = look.kind === 'referee';
  // crown cowlick (not under the referee cap)
  if (!ref) for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2 + r() * 0.4, rr = 0.06 + r() * 0.16;
    const x = Math.cos(a) * rr, z = 0.05 + Math.sin(a) * rr;
    const t = marchOut(bodySDF, 0, 0.86, 0.04, x * 0.6, 1, z * 0.6, 2.5);
    const d = new THREE.Vector3(x * 0.6, 1, z * 0.6).normalize();
    card(d.x * t, 0.86 + d.y * t, 0.04 + d.z * t, 0, bodySDF, 0.15 + r() * 0.08, 0.08 + r() * 0.03, 0.5, 0.45);
  }
  // cheek fluff
  for (let s = -1; s <= 1; s += 2) for (let i = 0; i < 4; i++) {
    const y = 0.56 + i * 0.07 + r() * 0.03;
    const d = new THREE.Vector3(s * 1, (y - 0.86) * 0.9, 0.3 + r() * 0.25).normalize();
    const t = marchOut(bodySDF, 0, 0.86, 0.04, d.x, d.y, d.z, 2.5);
    card(d.x * t, 0.86 + d.y * t, 0.04 + d.z * t, 0, bodySDF, 0.12 + r() * 0.06, 0.08, 0.55, 0.35);
  }
  // tail tip plume
  if (look.tail === 'ball' || look.tail === 'curl') {
    const ball = look.tail === 'ball';
    const c = ball ? [0, 0.46, -0.9] : [0, 0.5, -0.82];
    const f = (x, y, z) => partSDF(ball ? 'tailBall' : 'tailCurl', x - c[0], y - c[1], z - c[2]);
    for (let i = 0; i < 6; i++) {
      const a = r() * Math.PI * 2, d = new THREE.Vector3(Math.cos(a) * 0.6, Math.sin(a) * 0.6, -1).normalize();
      const t = marchOut(f, c[0], c[1], c[2], d.x, d.y, d.z, 0.8);
      card(c[0] + d.x * t, c[1] + d.y * t, c[2] + d.z * t, 7, f, 0.14 + r() * 0.06, 0.09, 0.6, 0.2);
    }
  }
  void data;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('aFlow', new THREE.Float32BufferAttribute(flow, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setAttribute('aT', new THREE.Float32BufferAttribute(tt, 1));
  geo.setAttribute('aBone', new THREE.Float32BufferAttribute(bone, 1));
  geo.setIndex(idx);
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.9, 0), 1.9);
  return geo;
}

// referee vest: the body surface below the collar, pushed out a little
function buildVest() {
  const pos = [], nor = [], uvs = [], idx = [];
  const segA = 64, segY = 14;
  const g = [0, 0, 0];
  for (let j = 0; j <= segY; j++) {
    for (let i = 0; i <= segA; i++) {
      const a = i / segA * Math.PI * 2;
      const dx = Math.sin(a), dz = Math.cos(a);
      const front = Math.max(0, dz);
      const top = 0.5 + 0.06 * (1 - front) + 0.02;
      const y = 0.035 + (top - 0.035) * (j / segY);
      // find the surface at height y in direction a
      const t = marchOut((x, yy, z) => bodySDF(x, y, z), 0, y, 0.0, dx, 0, dz, 2.0);
      const px = dx * t, pz = dz * t;
      gradient(bodySDF, px, y, pz, g);
      const off = 0.028 + 0.012 * (j / segY);
      pos.push(px + g[0] * off, y + g[1] * off, pz + g[2] * off); nor.push(g[0], g[1], g[2]);
      uvs.push(i / segA, j / segY);
    }
  }
  for (let j = 0; j < segY; j++) for (let i = 0; i < segA; i++) {
    const a = j * (segA + 1) + i, b = a + 1, c = a + segA + 1, d = c + 1;
    idx.push(a, b, d, a, d, c);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx);
  return geo;
}

/* =====================================================================================================
   shaders
   ===================================================================================================== */
const GLSL_SKIN = /* glsl */`
uniform mat4 uBones[8];
uniform mat4 uHead;
mat4 skinMatrix(float bone, vec3 p) {
  int bi = int(bone + 0.5);
  if (bi == 0) { float w = smoothstep(0.42, 0.95, p.y); return uHead * w + mat4(1.0) * (1.0 - w); }
  if (bi == 1) return uBones[1];
  if (bi == 2) return uBones[2];
  if (bi == 3) return uBones[3];
  if (bi == 4) return uBones[4];
  if (bi == 5) return uBones[5];
  if (bi == 6) return uBones[6];
  return uBones[7];
}
`;

// analytic studio environment in VIEW space: big warm key softbox upper-left, cool small fill right, rim strips
const GLSL_ENV = /* glsl */`
float softbox(vec3 r, vec3 d, float c0, float c1) { return smoothstep(c0, c1, dot(r, normalize(d))); }
vec3 studioEnv(vec3 r) {
  vec3 c = mix(vec3(0.015, 0.014, 0.016), vec3(0.09, 0.1, 0.13), smoothstep(-0.3, 0.7, r.y));
  c += vec3(3.6, 3.3, 3.0) * softbox(r, vec3(-0.55, 0.62, 0.55), 0.9, 0.955);
  c += vec3(0.9, 1.1, 1.6) * softbox(r, vec3(0.75, -0.15, 0.62), 0.955, 0.985);
  c += vec3(0.6, 0.65, 0.8) * smoothstep(0.75, 0.95, abs(r.x)) * smoothstep(-0.2, 0.3, -r.z) * 0.6;
  return c;
}
`;


function lightLoop(fn) {
  return /* glsl */`
  {
    IncidentLight il_;
    #if NUM_DIR_LIGHTS > 0
    for (int i = 0; i < NUM_DIR_LIGHTS; i++) { getDirectionalLightInfo(directionalLights[i], il_); ${fn}(il_.direction, il_.color); }
    #endif
    #if NUM_POINT_LIGHTS > 0
    for (int i = 0; i < NUM_POINT_LIGHTS; i++) { getPointLightInfo(pointLights[i], vPosV, il_); ${fn}(il_.direction, il_.color); }
    #endif
    #if NUM_SPOT_LIGHTS > 0
    for (int i = 0; i < NUM_SPOT_LIGHTS; i++) { getSpotLightInfo(spotLights[i], vPosV, il_); ${fn}(il_.direction, il_.color); }
    #endif
  }`;
}
const GLSL_AMBIENT = /* glsl */`
vec3 ambientIrr(vec3 n) {
  vec3 irr = ambientLightColor;
  #if NUM_HEMI_LIGHTS > 0
  for (int i = 0; i < NUM_HEMI_LIGHTS; i++) irr += getHemisphereLightIrradiance(hemisphereLights[i], n);
  #endif
  return irr;
}
`;

const FUR_VERT = /* glsl */`
#include <common>
#include <lights_pars_begin>
#include <fog_pars_vertex>
${GLSL_SKIN}
${GLSL_AMBIENT}
attribute float aBone;
attribute vec3 aFlow;
#ifdef CARD
attribute float aT;
#else
attribute float aLayer;
attribute float aLen;
attribute vec2 aPat;
#endif
uniform float uShells, uFurLen, uComb, uTime;
uniform vec3 uForce, uWind;
uniform float uSpinLag;
uniform vec3 uCol, uPat, uDeep, uBlushCol, uInner;
uniform vec4 uPatK;         // muzzle, belly, earTip, tailRing
uniform float uBlush, uSpec1, uSpec2, uTrans;
varying vec3 vObj; varying vec4 vUvPat; varying vec3 vHLP;   // vHLP = (h, len, part)
varying vec3 vAlb, vDiff, vSpec, vSpec2, vTrans, vAmb; varying float vRim;
varying vec3 vPosV;

vec3 gN, gT, gV, gDiff, gSpec, gSpec2, gTrans; float gH;
void ACC_FUR(vec3 L, vec3 c) {
  float nl = dot(gN, L);
  float wrap = clamp((nl + 0.55) / 1.55, 0.0, 1.0);
  float self = mix(mix(0.35, 1.0, gH), 1.0, clamp(nl, 0.0, 1.0) * 0.5);
  float tl = dot(gT, L);
  float kkd = sqrt(max(0.0, 1.0 - tl * tl));
  gDiff += c * wrap * self * mix(1.0, kkd, 0.3);
  vec3 H = normalize(L + gV);
  vec3 T1 = normalize(gT + gN * 0.12), T2 = normalize(gT - gN * 0.18);
  float th1 = dot(T1, H), th2 = dot(T2, H);
  float s1 = pow(max(0.0, 1.0 - th1 * th1), 30.0);   // sin^60
  float s2 = pow(max(0.0, 1.0 - th2 * th2), 8.0);    // sin^16
  float vis = smoothstep(-0.15, 0.35, nl) * (0.25 + 0.75 * gH);
  gSpec += c * (vis * s1 * uSpec1);
  gSpec2 += c * (vis * s2 * uSpec2);
  float back = pow(clamp(dot(-L, gV), 0.0, 1.0), 2.5);
  float edge = pow(1.0 - clamp(abs(dot(gN, gV)), 0.0, 1.0), 1.4);
  gTrans += c * (back * (0.35 + 0.65 * edge) * (0.15 + 0.85 * gH)) * uTrans;
}

void main() {
  mat4 B = skinMatrix(aBone, position);
  vec3 bp = (B * vec4(position, 1.0)).xyz;
  mat3 B3 = mat3(B);
  vec3 bn = normalize(B3 * normal);
  vec3 bf = B3 * aFlow;
#ifdef CARD
  float h = aT;
  float Lw = uFurLen * 1.6;
  float len = 1.0; vec2 pat = vec2(0.0);
#else
  float h = aLayer / uShells;
  float Lw = aLen * uFurLen;
  float len = aLen; vec2 pat = aPat;
#endif
  float sway = sin(uTime * 2.1 + dot(position, vec3(5.1, 3.7, 4.3))) * 0.6 + sin(uTime * 3.3 + position.y * 9.0) * 0.4;
  vec3 force = uForce + uWind * (0.7 + 0.5 * sway) + cross(vec3(0.0, 1.0, 0.0), bp) * uSpinLag;
  force -= bn * min(dot(force, bn), 0.0) * 0.8;
#ifdef CARD
  vec3 sp = bp + force * (h * h) * Lw;
  vec3 tang = normalize(bf + force * h * 1.5);
#else
  vec3 off = bn * h + bf * (uComb * h * h) + force * (h * h);
  vec3 sp = bp + off * Lw;
  vec3 tang = normalize(bn + bf * (uComb * 2.0 * h + 0.25) + force * (2.0 * h));
#endif
  vObj = position; vUvPat = vec4(uv, pat); vHLP = vec3(h, len, aBone);
  vec4 mvPosition = modelViewMatrix * vec4(sp, 1.0);
  vPosV = mvPosition.xyz;
  gl_Position = projectionMatrix * mvPosition;

  // ---- smooth albedo patterns (per vertex) ----
  vec3 col = uCol;
  float part = aBone;
  if (part < 0.5) {
    vec2 q = position.xy;
    float frontK = smoothstep(0.35, 0.6, position.z);
    float muzzle = (1.0 - smoothstep(0.7, 1.05, length((q - vec2(0.0, ${(L.mouthY + 0.06).toFixed(3)})) / vec2(0.34, 0.19)))) * frontK;
    float belly = (1.0 - smoothstep(0.75, 1.0, length((q - vec2(0.0, 0.34)) / vec2(0.56, 0.3)))) * smoothstep(0.2, 0.55, position.z);
    col = mix(col, uPat, max(muzzle * uPatK.x, belly * uPatK.y));
    vec2 cq = vec2(abs(q.x) - ${L.cheekX.toFixed(3)}, q.y - ${L.cheekY.toFixed(3)});
    float blush = (1.0 - smoothstep(0.2, 1.0, length(cq / vec2(0.15, 0.085)))) * smoothstep(0.15, 0.45, position.z);
    col = mix(col, uBlushCol, blush * uBlush * 0.75);
  } else if (part < 2.5) {
    col = mix(col, uDeep, pat.x * uPatK.z * 0.35);
  } else if (part < 4.5) {
    col = mix(col, uInner, pat.y * 0.85);
  } else if (part < 6.5) {
    col = mix(col, uDeep, pat.x * uPatK.z);
    col = mix(col, uInner, pat.y);
  } else {
    col = mix(col, uPat, smoothstep(0.6, 0.9, pat.x) * 0.6);
    col = mix(col, uDeep, (smoothstep(0.25, 0.35, pat.x) - smoothstep(0.5, 0.6, pat.x)) * uPatK.w);
  }
  vAlb = col;

  // ---- lighting (per vertex: fur shading is low frequency; per-strand detail is applied in the fragment) ----
  gN = normalize(normalMatrix * bn); gT = normalize(normalMatrix * tang); gV = normalize(-vPosV); gH = h;
  gDiff = vec3(0.0); gSpec = vec3(0.0); gSpec2 = vec3(0.0); gTrans = vec3(0.0);
  ${lightLoop('ACC_FUR')}
  vDiff = gDiff; vSpec = gSpec; vSpec2 = gSpec2; vTrans = gTrans;
  vAmb = ambientIrr(gN);
  vRim = pow(1.0 - clamp(dot(gN, gV), 0.0, 1.0), 2.2);
  #include <fog_vertex>
}
`;

const FUR_FRAG = /* glsl */`
#include <common>
#include <fog_pars_fragment>
uniform sampler2D uStrand, uClump;
uniform float uClumpAmt, uAlphaCut, uDither, uTime;
uniform vec3 uTip, uRoot, uDeep, uLip;
uniform float uRootOcc, uRim;
uniform vec4 uMouth;        // half width, curve, open, wobble
uniform vec4 uMouth2;       // tongue, x offset, slant, wobble freq
uniform vec4 uBrowL, uBrowR; // cx, cy, angle, strength
uniform vec4 uEyeL, uEyeR;  // x, y, rx, ry (face plane)
varying vec3 vObj; varying vec4 vUvPat; varying vec3 vHLP;
varying vec3 vAlb, vDiff, vSpec, vSpec2, vTrans, vAmb; varying float vRim;
varying vec3 vPosV;

float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
float sdSeg(vec2 p, vec2 a, vec2 b) { vec2 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0); return length(pa - ba * h); }

// mouth in face space: returns (inside 0..1, tongue 0..1, line 0..1)
vec3 mouthMask(vec2 q, float aa) {
  q.x -= uMouth2.y;
  q.y -= ${L.mouthY.toFixed(3)} + q.x * uMouth2.z;
  float w = uMouth.x, c = uMouth.y, o = uMouth.z;
  float u = q.x / w;
  float wob = uMouth.w * sin(u * 3.14159 * uMouth2.w);
  float yTop = c * u * u + wob;
  float yBot = yTop - o * max(0.0, 1.0 - u * u) * (1.0 + 0.25 * (1.0 - u * u));
  float inX = smoothstep(1.0 + aa / w, 1.0 - aa / w, abs(u));
  float inside = inX * smoothstep(yBot - aa, yBot + aa, q.y) * smoothstep(yTop + aa, yTop - aa, q.y);
  float tongue = smoothstep(yBot + o * 0.5 * uMouth2.x + aa, yBot + o * 0.5 * uMouth2.x - aa, q.y) * step(0.001, uMouth2.x);
  float lw = 0.014 + 0.004 * smoothstep(0.0, 0.03, o);
  float line = smoothstep(1.12 + aa / w, 1.12 - aa / w, abs(u)) * smoothstep(lw + aa, lw - aa, abs(q.y - yTop));
  float tOut = 0.0;
  if (o < 0.012 && uMouth2.x > 0.01) {
    vec2 tq = vec2(q.x - w * 0.25, q.y - (yTop - 0.03 * uMouth2.x));
    tOut = smoothstep(0.034 + aa, 0.034 - aa, length(tq * vec2(1.0, 1.25))) * step(tq.y, 0.02);
  }
  return vec3(max(inside, tOut), max(tongue * inside, tOut), line);
}

void main() {
  float h = vHLP.x, vLen = vHLP.y, part = vHLP.z;
  vec2 uv0 = vUvPat.xy;
  bool face = part < 0.5 && vObj.z > 0.3 && vObj.y > 0.42 && vObj.y < 1.42 && abs(vObj.x) < 0.62;
  vec3 mouth = vec3(0.0);
  vec2 faceQ = vObj.xy;
  float frontK = 0.0;
  if (face) {
    frontK = smoothstep(0.35, 0.6, vObj.z);
    float aaF = max(fwidth(faceQ.x) + fwidth(faceQ.y), 0.002) * 0.7;
    mouth = mouthMask(faceQ, aaF) * frontK;
  }
  float strandId = 0.5;
  float alpha = 1.0;
  float lod = 0.0;
#ifdef CARD
  {
    float k = uv0.x * 5.0; float id = floor(k); float f = fract(k) - 0.5;
    float rr = fract(sin((id + uv0.y * 13.0) * 78.233) * 43758.5453);
    float len = 0.55 + 0.45 * rr;
    float w = 0.48 * pow(max(0.0, 1.0 - h / len), 0.7);
    float df = abs(f + 0.18 * sin(h * 7.0 + rr * 6.0));
    float a2 = fwidth(k) * 1.2 + 0.02;
    alpha = smoothstep(w + a2, w - a2, df) * step(h, len);
    alpha *= smoothstep(0.0, 0.08, h + 0.02);
    strandId = rr;
    if (alpha < max(uAlphaCut, uDither * ign(gl_FragCoord.xy))) discard;
  }
#else
  if (h > 0.0) {
    if (vLen < 0.03 || max(mouth.x, mouth.z) > 0.5) discard;
    vec2 uv = uv0;
    vec3 cl = texture2D(uClump, uv / ${CLUMP_TILE.toFixed(1)}).xyz;
    vec2 cv = (cl.xy - 0.5) * 2.0 * (${CLUMP_TILE.toFixed(1)} / ${CLUMP_CELLS.toFixed(1)});
    float hk = min(h * uClumpAmt * (0.6 + 0.4 * cl.z), 0.7);
    uv -= cv * (hk / (1.0 - hk));
    float ph = cl.z * 6.2832;
    uv += vec2(sin(h * 5.0 + ph), cos(h * 4.3 + ph * 1.7)) * h * (1.44 / ${STRAND_CELLS.toFixed(1)});
    vec4 S = texture2D(uStrand, uv);
    float sh = S.r * mix(0.7, 1.0, cl.z);
    float rad = pow(max(0.0, 1.0 - h / max(sh, 0.001)), 0.45) * step(h, sh);
    vec2 jx = dFdx(uv0), jy = dFdy(uv0);
    float ja = dot(jx, jx) + dot(jy, jy), jd = abs(jx.x * jy.y - jx.y * jy.x);
    float px = sqrt(max(0.0, 0.5 * (ja - sqrt(max(0.0, ja * ja - 4.0 * jd * jd))))) * ${STRAND_CELLS.toFixed(1)};   // min singular value: footprint along the least-stretched axis
    float aa = min(px * 1.2, 0.35) + 0.03;
    float sharp = smoothstep(rad + aa, rad - aa, S.g) * step(0.001, sh) * smoothstep(0.0, 0.2, rad);
    float cov = 0.8 * pow(max(0.0, 1.0 - h), 1.7);
    lod = smoothstep(0.12, 0.7, px);
    alpha = mix(sharp, cov, lod);
    if (alpha < max(uAlphaCut, uDither * ign(gl_FragCoord.xy + h * 97.0))) discard;
    strandId = S.b * 0.75 + cl.z * 0.25;
  }
#endif
  vec3 col = vAlb;
  if (face) {
    for (int s = 0; s < 2; s++) {
      vec4 b = s == 0 ? uBrowL : uBrowR;
      vec2 dir = vec2(cos(b.z), sin(b.z));
      float d = sdSeg(faceQ, b.xy - dir * 0.1, b.xy + dir * 0.1);
      col = mix(col, uDeep * 0.22, smoothstep(0.046, 0.026, d) * b.w * frontK * 0.95);
      vec4 e = s == 0 ? uEyeL : uEyeR;
      float de = length((faceQ - e.xy) / e.zw);
      col = mix(col, uDeep * 0.45, smoothstep(0.9, 1.0, de) * smoothstep(1.16, 1.04, de) * frontK);
    }
    col = mix(col, uLip, mouth.x);
    col = mix(col, vec3(0.9, 0.28, 0.33), mouth.y);
    col = mix(col, uLip * 0.6, mouth.z * (1.0 - mouth.x));
  }
  col *= 0.86 + 0.28 * strandId;
  vec3 tipC = mix(col, uTip * (0.85 + 0.3 * strandId), 0.28);
#ifdef CARD
  col = mix(col, tipC, smoothstep(0.5, 1.0, h) * 0.5);
  float occ = mix(uRootOcc, 1.0, pow(h, 0.65));
#else
  col = mix(col, tipC, smoothstep(0.35, 1.0, h));
  float occ = mix(mix(1.0, uRootOcc, clamp(vLen * 1.6, 0.0, 1.0)), 1.0, pow(h, 0.65));
  if (h == 0.0) { float skin = 1.0 - smoothstep(0.03, 0.35, vLen); col = mix(mix(uRoot, col, 0.35), col * 0.92, skin); occ = mix(0.6, 0.9, skin); }
#endif
  vec3 lit = col * (vDiff + vAmb) * RECIPROCAL_PI;
  vec3 outC = lit * occ;
  outC += (vSpec * 0.08 + vSpec2 * col * 0.12) * occ * (1.0 - 0.75 * lod);
  outC += vTrans * mix(col, uTip, 0.5) * 0.32 * (0.3 + 0.7 * h);
  outC += vAmb * mix(col, uTip, 0.6) * vRim * uRim * (0.2 + 0.8 * h) * 0.35;
  outC = mix(outC, lit * 0.8, mouth.x);
  gl_FragColor = vec4(outC, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
  gl_FragColor = vec4(gl_FragColor.rgb * alpha, alpha);
}
`;

// eyes: procedural iris with parallax, pupil, swirl, lid shadows; wet analytic reflections + scene light glints
const EYE_VERT = /* glsl */`
#include <common>
#include <fog_pars_vertex>
varying vec3 vP; varying vec3 vN; varying vec3 vPosV; varying vec3 vVo;
void main() {
  vP = position;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vec3 vd = normalize(cameraPosition - wp.xyz);
  vVo = normalize(transpose(mat3(modelMatrix)) * vd);
  vec4 mvPosition = viewMatrix * wp;
  vPosV = mvPosition.xyz;
  vN = normalize(normalMatrix * normal);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;
const EYE_FRAG = /* glsl */`
#include <common>
#include <lights_pars_begin>
#include <fog_pars_fragment>
${GLSL_AMBIENT}
${GLSL_ENV}
uniform vec3 uIris, uIris2, uSclera;
uniform float uPupil, uSwirl, uIrisR, uTime, uLidU, uLidL, uLidTilt, uGloss;
uniform vec2 uGaze;
varying vec3 vP; varying vec3 vN; varying vec3 vPosV; varying vec3 vVo;
float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
vec3 gN, gV, gDiff, gSpec;
void ACC_EYE(vec3 L, vec3 c) {
  float nl = dot(gN, L);
  gDiff += c * clamp((nl + 0.2) / 1.2, 0.0, 1.0);
  vec3 H = normalize(L + gV);
  gSpec += c * pow(max(dot(gN, H), 0.0), 900.0) * 6.0 * step(0.0, nl);
}
void main() {
  vec3 p = normalize(vP);
  // gaze: rotate the iris lookup instead of the mesh (keeps lids/ring aligned)
  vec2 q = p.xy - uGaze * p.z;
  vec3 vo = normalize(vVo);
  float r0 = length(q);
  float irisMask0 = smoothstep(uIrisR + 0.06, uIrisR - 0.02, r0) * step(0.0, p.z);
  vec2 qp = q - vo.xy / max(vo.z, 0.35) * 0.09 * irisMask0;
  float r = length(qp) / uIrisR;
  float a = atan(qp.y, qp.x);
  float fib = vnoise(vec2(a * 9.5493, r * 3.0)) * 0.6 + vnoise(vec2(a * 22.0, r * 7.0)) * 0.4;
  vec3 iris = mix(uIris2, uIris, smoothstep(0.3, 0.95, r));
  iris *= 0.7 + 0.55 * fib;
  iris = mix(iris, uIris2 * 1.25, smoothstep(0.62, 0.42, r) * smoothstep(uPupil, uPupil + 0.12, r) * 0.45);
  iris *= mix(1.0, 0.12, smoothstep(0.8, 1.0, r));
  if (uSwirl > 0.001) {
    float sp = sin(a + r * 16.0 - uTime * 7.0);
    iris = mix(iris, mix(uIris * 0.25, uIris2 * 1.3, smoothstep(-0.25, 0.25, sp)), uSwirl);
  }
  float pupil = smoothstep(uPupil + 0.03, uPupil - 0.03, r) * (1.0 - uSwirl);
  iris = mix(iris, vec3(0.006), pupil);
  float inIris = smoothstep(1.03, 0.97, r) * step(0.0, p.z);
  vec3 sclera = uSclera * mix(1.0, 0.72, smoothstep(0.55, 1.0, length(p.xy)));
  vec3 alb = mix(sclera, iris, inIris);
  // lid shadow + contact occlusion
  float ct = cos(uLidTilt), st = sin(uLidTilt);
  vec2 lp = vec2(ct * p.x + st * p.y, -st * p.x + ct * p.y);
  float el = atan(lp.y, max(p.z, 0.05));
  float sh = smoothstep(uLidU - 0.55, uLidU + 0.02, el) + smoothstep(uLidL + 0.35, uLidL - 0.02, el) * 0.4;
  sh = clamp(sh, 0.0, 1.0);
  float occ = 1.0 - 0.72 * sh;
  occ *= mix(0.55, 1.0, smoothstep(0.0, 0.6, p.z));
  gN = normalize(vN); gV = normalize(-vPosV); gDiff = vec3(0.0); gSpec = vec3(0.0);
  ${lightLoop('ACC_EYE')}
  vec3 amb = ambientIrr(gN);
  vec3 col = alb * (gDiff * 0.85 + amb + 0.35) * RECIPROCAL_PI * occ;
  // wet cornea: view-space studio reflection, fresnel-weighted, dimmed under the lid
  vec3 R = reflect(-gV, gN);
  float fres = 0.06 + 0.94 * pow(1.0 - max(dot(gN, gV), 0.0), 5.0);
  col += studioEnv(R) * mix(0.1, 1.0, fres) * uGloss * (1.0 - 0.85 * sh);
  col += gSpec * (1.0 - sh) * uGloss;
  // caustic glow on the far side of the iris (light entering the lens)
  col += iris * smoothstep(0.2, 0.9, r) * (1.0 - pupil) * max(dot(gN, normalize(vec3(-0.5, 0.6, 0.6))), 0.0) * 0.12 * inIris;
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}
`;

// glossy things: nose, antenna bead, sweat drop, whistle, sprout (uMode controls sheen / translucency)
const GLOSS_VERT = /* glsl */`
#include <common>
#include <fog_pars_vertex>
varying vec3 vN; varying vec3 vPosV; varying vec3 vObjN;
void main() {
  vObjN = normal;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  vPosV = mvPosition.xyz;
  vN = normalize(normalMatrix * normal);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;
const GLOSS_FRAG = /* glsl */`
#include <common>
#include <lights_pars_begin>
#include <fog_pars_fragment>
${GLSL_AMBIENT}
${GLSL_ENV}
uniform vec3 uColor, uEmissive;
uniform float uGloss, uShine, uTransl, uOpacity;
varying vec3 vN; varying vec3 vPosV; varying vec3 vObjN;
vec3 gN, gV, gDiff, gSpec, gBack;
void ACC_G(vec3 L, vec3 c) {
  float nl = dot(gN, L);
  gDiff += c * clamp((nl + uTransl) / (1.0 + uTransl), 0.0, 1.0);
  gBack += c * pow(clamp(dot(-L, gV), 0.0, 1.0), 3.0) * uTransl;
  vec3 H = normalize(L + gV);
  gSpec += c * pow(max(dot(gN, H), 0.0), uShine) * step(0.0, nl);
}
void main() {
  gN = normalize(vN); if (!gl_FrontFacing) gN = -gN;
  gV = normalize(-vPosV); gDiff = vec3(0.0); gSpec = vec3(0.0); gBack = vec3(0.0);
  ${lightLoop('ACC_G')}
  vec3 amb = ambientIrr(gN);
  vec3 col = uColor * (gDiff + amb) * RECIPROCAL_PI + uColor * gBack * 0.4;
  vec3 R = reflect(-gV, gN);
  float fres = 0.04 + 0.96 * pow(1.0 - max(dot(gN, gV), 0.0), 5.0);
  col += studioEnv(R) * mix(0.08, 1.0, fres) * uGloss;
  col += gSpec * uGloss * (uShine / 200.0);
  col += uEmissive;
  gl_FragColor = vec4(col, uOpacity);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}
`;

// fabric (referee vest, cap): soft cloth with velvet sheen, procedural stripes
const CLOTH_VERT = /* glsl */`
#include <common>
#include <fog_pars_vertex>
${GLSL_SKIN}
uniform float uSkinned;
varying vec3 vN; varying vec3 vPosV; varying vec2 vUv; varying vec3 vObj;
void main() {
  mat4 B = uSkinned > 0.5 ? skinMatrix(0.0, position) : mat4(1.0);
  vec3 bp = (B * vec4(position, 1.0)).xyz;
  vObj = position; vUv = uv;
  vec4 mvPosition = modelViewMatrix * vec4(bp, 1.0);
  vPosV = mvPosition.xyz;
  vN = normalize(normalMatrix * (mat3(B) * normal));
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;
const CLOTH_FRAG = /* glsl */`
#include <common>
#include <lights_pars_begin>
#include <fog_pars_fragment>
${GLSL_AMBIENT}
uniform vec3 uColA, uColB;
uniform float uStripes, uSheen;
varying vec3 vN; varying vec3 vPosV; varying vec2 vUv; varying vec3 vObj;
vec3 gN, gV, gDiff, gSh;
void ACC_C(vec3 L, vec3 c) {
  float nl = dot(gN, L);
  gDiff += c * clamp((nl + 0.25) / 1.25, 0.0, 1.0);
  float nv = clamp(dot(gN, gV), 0.0, 1.0);
  gSh += c * pow(1.0 - nv, 3.0) * clamp(nl + 0.4, 0.0, 1.0);
}
void main() {
  gN = normalize(vN); gV = normalize(-vPosV); gDiff = vec3(0.0); gSh = vec3(0.0);
  vec3 col = uColA;
  if (uStripes < -0.5) {
    // cap panels: thin stitched seams converging at the button
    float x = vUv.x * -uStripes;
    float seam = 1.0 - smoothstep(0.0, max(fwidth(x), 1e-4) * 1.5, abs(fract(x) - 0.5) - 0.47);
    col *= mix(1.0, 0.45, seam * smoothstep(0.98, 0.6, vUv.y));
    col *= 0.9 + 0.1 * sin(vUv.x * 700.0) * sin(vUv.y * 200.0);
  }
  if (uStripes > 0.5) {
    float x = vUv.x * uStripes;
    float m = clamp(0.5 + sin(x * 6.2832) / (max(fwidth(x), 1e-4) * 6.2832 * 1.2), 0.0, 1.0);
    col = mix(uColA, uColB, m);
    // weave + seam darkening at the hem and collar
    col *= 0.92 + 0.08 * sin(vUv.x * 900.0) * sin(vUv.y * 300.0);
    col *= mix(0.6, 1.0, smoothstep(0.0, 0.12, vUv.y)) * mix(1.0, 0.75, smoothstep(0.85, 1.0, vUv.y));
  }
  ${lightLoop('ACC_C')}
  vec3 amb = ambientIrr(gN);
  vec3 outC = col * (gDiff + amb) * RECIPROCAL_PI + gSh * uSheen * (0.3 + col) * 0.15;
  gl_FragColor = vec4(outC, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}
`;

function litMaterial(vert, frag, uniforms, extra) {
  const u = THREE.UniformsUtils.merge([THREE.UniformsLib.lights, THREE.UniformsLib.fog]);
  Object.assign(u, uniforms);
  return new THREE.ShaderMaterial(Object.assign({ vertexShader: vert, fragmentShader: frag, uniforms: u, lights: true, fog: true }, extra || {}));
}
function identityBones() { const a = []; for (let i = 0; i < 8; i++) a.push(new THREE.Matrix4()); return a; }
function lin(hex) { return new THREE.Color(hex); }

/* =====================================================================================================
   expressions
   ===================================================================================================== */
// lidU/lidL: 0 open .. 1 closed (per eye L,R); tilt: + = angry (inner corners down); pupil: 0.3..0.65 of iris
// brow: [dy, angle(+ angry), strength]; mouth: [halfW, curve, open, wobble, tongue, xOff, slant, freq]
const EXPR = {
  idle: { lidU: [0.14, 0.14], lidL: [0.05, 0.05], tilt: 0, pupil: 0.5, gaze: [0, 0, 0, 0], swirl: 0, eyeS: 1, brow: [0, -0.05, 0.25], mouth: [0.075, 0.022, 0.0, 0, 0, 0, 0, 2], blush: 0.5, head: [0, 0, 0] },
  blink: { lidU: [1, 1], lidL: [0.15, 0.15], tilt: 0, pupil: 0.5, gaze: [0, 0, 0, 0], swirl: 0, eyeS: 1, brow: [-0.01, -0.05, 0.25], mouth: [0.075, 0.022, 0.0, 0, 0, 0, 0, 2], blush: 0.5, head: [0, 0, 0] },
  happy: { lidU: [0.16, 0.16], lidL: [0.74, 0.74], tilt: -0.1, pupil: 0.52, gaze: [0, 0.05, 0, 0.05], swirl: 0, eyeS: 1, brow: [0.035, -0.18, 0.3], mouth: [0.09, 0.05, 0.055, 0, 0.6, 0, 0, 2], blush: 1, head: [0, -0.06, 0.06] },
  joy: { lidU: [0.18, 0.18], lidL: [0.82, 0.82], tilt: -0.1, pupil: 0.5, gaze: [0, 0, 0, 0], swirl: 0, eyeS: 1, brow: [0.05, -0.22, 0.3], mouth: [0.105, 0.06, 0.085, 0, 0.6, 0, 0, 2], blush: 1, head: [0, -0.1, 0] },
  determined: { lidU: [0.24, 0.24], lidL: [0.12, 0.12], tilt: 0.34, pupil: 0.44, gaze: [0, 0, 0, 0], swirl: 0, eyeS: 1, brow: [-0.04, 0.42, 1], mouth: [0.06, -0.004, 0.0, 0, 0, 0, 0, 2], blush: 0.35, head: [0.06, 0, 0] },
  scared: { lidU: [0, 0], lidL: [0, 0], tilt: -0.12, pupil: 0.3, gaze: [0, 0, 0, 0], swirl: 0, eyeS: 1.08, brow: [0.06, -0.45, 0.85], mouth: [0.07, -0.01, 0.022, 0.012, 0, 0, 0, 4.5], blush: 0.1, head: [-0.08, 0, 0] },
  surprised: { lidU: [0, 0], lidL: [0, 0], tilt: 0, pupil: 0.36, gaze: [0, 0, 0, 0], swirl: 0, eyeS: 1.06, brow: [0.07, -0.25, 0.6], mouth: [0.04, -0.03, 0.07, 0, 0.3, 0, 0, 2], blush: 0.3, head: [-0.08, 0, 0] },
  dizzy: { lidU: [0.22, 0.3], lidL: [0.1, 0.1], tilt: 0, pupil: 0.5, gaze: [0, 0, 0, 0], swirl: 1, eyeS: 1, brow: [0.03, -0.3, 0.5], mouth: [0.075, -0.005, 0.016, 0.016, 0, 0, 0.1, 3], blush: 0.4, head: [0, 0, 0.12] },
  sad: { lidU: [0.32, 0.32], lidL: [0.1, 0.1], tilt: -0.36, pupil: 0.6, gaze: [0, -0.08, 0, -0.08], swirl: 0, eyeS: 1, brow: [0.03, -0.5, 0.9], mouth: [0.06, -0.035, 0.0, 0, 0, 0, 0, 2], blush: 0.25, head: [0.12, 0, 0] },
  sleepy: { lidU: [1, 1], lidL: [0.5, 0.5], tilt: -0.05, pupil: 0.5, gaze: [0, 0, 0, 0], swirl: 0, eyeS: 1, brow: [-0.01, -0.1, 0.3], mouth: [0.03, -0.01, 0.025, 0, 0, 0, 0, 2], blush: 0.45, head: [0.16, 0, 0.1] },
  proud: { lidU: [0.5, 0.5], lidL: [0.18, 0.18], tilt: -0.12, pupil: 0.48, gaze: [0.12, 0.1, 0.12, 0.1], swirl: 0, eyeS: 1, brow: [0.045, -0.12, 0.55], mouth: [0.085, 0.045, 0.0, 0, 0, 0.02, 0.12, 2], blush: 0.6, head: [-0.14, 0, -0.06] },
  clumsy: { lidU: [0.06, 0.34], lidL: [0.04, 0.12], tilt: -0.05, pupil: 0.48, gaze: [-0.22, -0.18, 0.2, 0.2], swirl: 0, eyeS: 1, brow: [0.03, -0.2, 0.3], mouth: [0.075, 0.012, 0.0, 0.01, 0.9, 0, 0.12, 2.2], blush: 0.7, head: [0, 0, 0.12] },
};
const EXPR_ALIAS = { focus: 'determined', sleep: 'sleepy', angry: 'determined' };
function exprOf(e) { return EXPR[e] || EXPR[EXPR_ALIAS[e]] || EXPR.idle; }

function flattenExpr(x, out) {
  let i = 0;
  const put = (v) => { out[i++] = v; };
  put(x.lidU[0]); put(x.lidU[1]); put(x.lidL[0]); put(x.lidL[1]); put(x.tilt); put(x.pupil);
  for (const g of x.gaze) put(g);
  put(x.swirl); put(x.eyeS);
  for (const b of x.brow) put(b);
  for (const m of x.mouth) put(m);
  put(x.blush); for (const h of x.head) put(h);
  return out;
}
const EXPR_N = 2 + 2 + 2 + 4 + 2 + 3 + 8 + 1 + 3;
const EXPR_VEC = {};
for (const k in EXPR) EXPR_VEC[k] = flattenExpr(EXPR[k], new Float32Array(EXPR_N));

/* =====================================================================================================
   quality
   ===================================================================================================== */
export const QUALITY = { low: 12, mid: 24, high: 40 };
let defaultQuality = (() => {
  try {
    if (typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches) return 'low';
    if (typeof navigator !== 'undefined' && /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent || '')) return 'low';
  } catch (e) { /* ignore */ }
  return 'high';
})();
const ALL = new Set();
const PERF = { acc: 0, n: 0, last: -1, cooldown: 0 };

/* =====================================================================================================
   shared small geometry
   ===================================================================================================== */
let SG = null;
function smallGeos() {
  if (SG) return SG;
  const eye = new THREE.SphereGeometry(1, 40, 28);
  const lidU = new THREE.SphereGeometry(1, 36, 12, 0, Math.PI * 2, 0, Math.PI / 2);
  const lidL = new THREE.SphereGeometry(1, 36, 12, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2);
  // remap lid uvs: v = 0 at the pole, 1 at the edge
  for (const g of [lidU, lidL]) {
    const uv = g.attributes.uv, p = g.attributes.position;
    for (let i = 0; i < uv.count; i++) { const y = p.getY(i); uv.setY(i, Math.abs(y)); }
  }
  const star = (() => { const s = new THREE.Shape(); for (let i = 0; i < 10; i++) { const r = i % 2 ? 0.45 : 1, a = i / 10 * Math.PI * 2 + Math.PI / 2; if (i) s.lineTo(Math.cos(a) * r, Math.sin(a) * r); else s.moveTo(Math.cos(a) * r, Math.sin(a) * r); } return new THREE.ExtrudeGeometry(s, { depth: 0.3, bevelEnabled: true, bevelSize: 0.12, bevelThickness: 0.12, bevelSegments: 2 }); })();
  star.center();
  // sprout leaf: a cupped, pointed blade with a midrib fold
  const leaf = new THREE.PlaneGeometry(1, 1, 10, 6);
  { const p = leaf.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const u = p.getX(i) + 0.5, v = p.getY(i); // u along 0..1, v across -0.5..0.5
      const w = Math.sin(Math.PI * Math.pow(u, 0.8)) * 0.42;
      const y = v * 2 * w;
      p.setXYZ(i, u * 0.36, Math.abs(y) * 0.35 * 0.36 + u * u * 0.06, y * 0.36);
    }
    leaf.computeVertexNormals();
  }
  const stem = new THREE.TubeGeometry(new THREE.CatmullRomCurve3([new THREE.Vector3(0, -0.05, 0), new THREE.Vector3(0, 0.1, 0), new THREE.Vector3(0.02, 0.2, 0.01), new THREE.Vector3(0, 0.27, 0)]), 12, 0.025, 8, false);
  const antenna = new THREE.TubeGeometry(new THREE.CatmullRomCurve3([new THREE.Vector3(0, -0.05, 0), new THREE.Vector3(0, 0.15, 0), new THREE.Vector3(0.01, 0.32, -0.01), new THREE.Vector3(0, 0.42, 0)]), 14, 0.018, 8, false);
  const ball = new THREE.SphereGeometry(1, 24, 16);
  const drop = (() => { const pts = []; for (let i = 0; i <= 16; i++) { const t = i / 16, a = t * Math.PI; pts.push(new THREE.Vector2(Math.sin(a) * (0.5 + 0.5 * Math.cos(a * 0.5 + 0.2)) * Math.pow(t, 0.6) * 0.9, -Math.cos(a) * 1.0 + (1 - t) * 0.3)); } return new THREE.LatheGeometry(pts, 16); })();
  const capDome = new THREE.SphereGeometry(1, 40, 16, 0, Math.PI * 2, 0, Math.PI * 0.5);
  const brim = (() => { const s = new THREE.Shape(); const N = 24; for (let i = 0; i <= N; i++) { const a = i / N * Math.PI; const x = Math.cos(a) * 0.99, y = Math.sin(a) * 1.7; if (i) s.lineTo(x, y); else s.moveTo(x, y); } for (let i = N; i >= 0; i--) { const a = i / N * Math.PI; s.lineTo(Math.cos(a) * 0.97, Math.sin(a) * 0.97); } const g = new THREE.ExtrudeGeometry(s, { depth: 0.03, bevelEnabled: true, bevelSize: 0.015, bevelThickness: 0.015, bevelSegments: 2, curveSegments: 24 }); g.rotateX(Math.PI / 2); return g; })();
  const whistle = (() => { const g = new THREE.CylinderGeometry(0.05, 0.05, 0.16, 16, 1); g.rotateZ(Math.PI / 2); return g; })();
  const shadow = new THREE.PlaneGeometry(1, 1);
  const proxy = new THREE.SphereGeometry(1, 12, 8);
  SG = { eye, lidU, lidL, star, leaf, stem, antenna, ball, drop, capDome, brim, whistle, shadow, proxy };
  return SG;
}

/* =====================================================================================================
   FurPet
   ===================================================================================================== */
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _m = new THREE.Matrix4(), _m2 = new THREE.Matrix4(), _e = new THREE.Euler(), _s = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

function pal(look) {
  const base = FUR[look.color] || FUR[colorOf(look.color).id] || FUR.lime;
  return base;
}

export class FurPet {
  static preload() { textures(); smallGeos(); eyeFrames(); buildShape({ ears: 'sprout', tail: 'ball' }); }
  static setDefaultQuality(q) { if (QUALITY[q]) defaultQuality = q; }
  static setQualityAll(q) { if (!QUALITY[q]) return; defaultQuality = q; for (const p of ALL) p.setQuality(q); }
  static get quality() { return defaultQuality; }

  constructor(look, radius) {
    look = look || makeLook(1);
    const T = textures(), SGs = smallGeos(), eyes = eyeFrames();
    this.look = look; this.R = radius;
    this.kind = look.kind === 'referee' ? 'referee' : 'pet';
    const P = pal(look);
    const rnd = lcg(((look.seed != null ? look.seed : hashStr(look.name || look.color || 'pet')) >>> 0) * 2654435761 + 7);
    const pattern = {
      muzzle: rnd() < 0.75 ? 0.8 : 0.25, belly: rnd() < 0.6 ? 0.62 : 0.0, earTip: rnd() < 0.45 ? 0.6 : 0.0, tailRing: rnd() < 0.45 ? 0.75 : 0.0,
      furLen: 0.125 + rnd() * 0.035, comb: 0.95 + rnd() * 0.35, irisPick: Math.floor(rnd() * IRIS_ALT.length),
    };
    if (look.kind === 'referee') { pattern.belly = 0; pattern.muzzle = 0.6; }
    this.pattern = pattern;

    this.root = new THREE.Group();
    this.hop = new THREE.Group(); this.root.add(this.hop);
    this.spin = new THREE.Group(); this.hop.add(this.spin);
    this.squash = new THREE.Group(); this.spin.add(this.squash);
    this.root.scale.setScalar(radius);

    // ---- fur ----
    this.shape = buildShape(look);
    this.quality = defaultQuality;
    this.shells = QUALITY[this.quality];
    const bones = identityBones();
    this.bones = bones;
    this.headM = new THREE.Matrix4();
    const irisCols = look.seed == null ? [P.iris, P.iris2] : IRIS_ALT[pattern.irisPick];
    this.irisCols = irisCols;
    const eyeRect = (s) => new THREE.Vector4(eyes[s].c.x, eyes[s].c.y, L.eyeR * 0.8, L.eyeR * L.eyeSY * 0.8);
    const furU = {
      uStrand: { value: T.strand }, uClump: { value: T.clump }, uClumpAmt: { value: 0.55 },
      uBones: { value: bones }, uHead: { value: this.headM },
      uShells: { value: this.shells }, uFurLen: { value: pattern.furLen }, uComb: { value: pattern.comb }, uTime: { value: 0 },
      uForce: { value: new THREE.Vector3() }, uWind: { value: new THREE.Vector3(0.05, 0, 0.03) }, uSpinLag: { value: 0 },
      uAlphaCut: { value: 0.5 }, uDither: { value: 0 },
      uCol: { value: lin(P.main) }, uTip: { value: lin(P.tip) }, uRoot: { value: lin(P.root) }, uPat: { value: lin(P.pat) },
      uDeep: { value: lin(P.root) }, uBlushCol: { value: lin(0xff6f8e) }, uInner: { value: lin(0xf2a0ae) }, uLip: { value: lin(0x5a1520) },
      uPatK: { value: new THREE.Vector4(pattern.muzzle, pattern.belly, pattern.earTip, pattern.tailRing) },
      uBlush: { value: 0.5 }, uRootOcc: { value: 0.3 }, uSpec1: { value: 1.6 }, uSpec2: { value: 0.7 }, uTrans: { value: 1.6 }, uRim: { value: 1.0 },
      uMouth: { value: new THREE.Vector4(0.075, 0.02, 0, 0) }, uMouth2: { value: new THREE.Vector4(0, 0, 0, 2) },
      uBrowL: { value: new THREE.Vector4() }, uBrowR: { value: new THREE.Vector4() },
      uEyeL: { value: eyeRect(0) }, uEyeR: { value: eyeRect(1) }, uRef: { value: this.kind === 'referee' ? 1 : 0 },
    };
    // premultiplied 'over' blending in the transparent pass: shells draw inner -> outer (back to front)
    const furOpts = { transparent: true, depthWrite: true, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor };
    this.furMat = litMaterial(FUR_VERT, FUR_FRAG, furU, furOpts);
    this.fur = new THREE.Mesh(shellGeometry(this.shape, this.shells), this.furMat);
    this.fur.frustumCulled = false;
    this.fur.raycast = () => {};
    const alphaHook = (renderer) => {
      const rt = renderer.getRenderTarget();
      const msaa = rt ? (rt.samples || 0) > 0 : !!(renderer.getContextAttributes && renderer.getContextAttributes().antialias);
      const u = this.furMat.uniforms;
      void msaa; u.uAlphaCut.value = 0.03; u.uDither.value = 0;
    };
    this.fur.onBeforeRender = alphaHook;
    this.squash.add(this.fur);
    // tuft cards share all uniforms (same objects) with the shells
    this.cardMat = litMaterial(FUR_VERT, FUR_FRAG, furU, Object.assign({ defines: { CARD: 1 }, side: THREE.DoubleSide }, furOpts));
    this.cardMat.uniforms = this.furMat.uniforms;
    this.cards = new THREE.Mesh(this.shape.cards, this.cardMat);
    this.cards.frustumCulled = false; this.cards.raycast = () => {}; this.cards.renderOrder = 1;
    this.cards.onBeforeRender = alphaHook;
    this.squash.add(this.cards);

    // invisible proxy for raycasting (game.js pokes the pet with a ray against root)
    this.proxy = new THREE.Mesh(SGs.proxy, new THREE.MeshBasicMaterial({ visible: false }));
    this.proxy.position.y = 0.9; this.proxy.scale.set(1.05, 0.95, 1.0);
    this.squash.add(this.proxy);

    // ---- head group (face + accessories follow uHead) ----
    this.headG = new THREE.Group(); this.headG.matrixAutoUpdate = false; this.squash.add(this.headG);
    this.top = new THREE.Group(); this.top.position.y = 1.72; this.headG.add(this.top);

    // eyes
    this.eyes = [];
    this.lidMat = new THREE.MeshStandardMaterial({ color: lin(P.main).lerp(lin(P.tip), 0.25), map: T.lid, roughness: 0.9 });
    this.lidMatL = new THREE.MeshStandardMaterial({ color: lin(P.main).lerp(lin(P.tip), 0.45), map: T.lidL, roughness: 0.9 });
    for (let s = 0; s < 2; s++) {
      const e = eyes[s];
      const g = new THREE.Group(); g.position.copy(e.c);
      // orient the eye group so +z follows the surface normal (slightly), keep it upright
      _v.copy(e.n).lerp(new THREE.Vector3(0, 0, 1), 0.45).normalize();
      g.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), _v);
      const sc = new THREE.Group(); sc.scale.set(L.eyeR, L.eyeR * L.eyeSY, L.eyeR * L.eyeSZ); g.add(sc);
      const mat = litMaterial(EYE_VERT, EYE_FRAG, {
        uIris: { value: lin(irisCols[0]) }, uIris2: { value: lin(irisCols[1]) }, uSclera: { value: lin(0xf4f1ea) },
        uPupil: { value: 0.5 }, uSwirl: { value: 0 }, uIrisR: { value: 0.66 }, uTime: { value: 0 },
        uLidU: { value: 1 }, uLidL: { value: -1 }, uLidTilt: { value: 0 }, uGloss: { value: 1 }, uGaze: { value: new THREE.Vector2() },
      });
      const ball = new THREE.Mesh(SGs.eye, mat); sc.add(ball);
      const pivot = new THREE.Group(); sc.add(pivot);
      const lu = new THREE.Mesh(SGs.lidU, this.lidMat); lu.scale.setScalar(1.045); pivot.add(lu);
      const ll = new THREE.Mesh(SGs.lidL, this.lidMatL); ll.scale.setScalar(1.035); pivot.add(ll);
      this.headG.add(g);
      this.eyes.push({ g, sc, ball, mat, pivot, lu, ll, side: s ? 1 : -1 });
    }
    // nose
    const np = surfacePoint(0, L.noseY);
    this.noseMat = litMaterial(GLOSS_VERT, GLOSS_FRAG, { uColor: { value: lin(0x2a1416) }, uEmissive: { value: new THREE.Color(0) }, uGloss: { value: 0.9 }, uShine: { value: 140 }, uTransl: { value: 0.1 }, uOpacity: { value: 1 } });
    this.nose = new THREE.Mesh(SGs.ball, this.noseMat);
    this.nose.position.copy(np.p).addScaledVector(np.n, 0.012); this.nose.scale.set(0.065, 0.045, 0.045);
    this.headG.add(this.nose);

    // per-character accessories
    this.springs = [];
    const E = look.ears;
    if (E === 'sprout') this._sprout(look);
    else if (E === 'antenna') this._antenna();
    if (this.kind === 'referee') this._referee(P);
    // sweat drop (clumsy / scared)
    this.dropMat = litMaterial(GLOSS_VERT, GLOSS_FRAG, { uColor: { value: lin(0xbfe6ff) }, uEmissive: { value: new THREE.Color(0x0a1420) }, uGloss: { value: 1.2 }, uShine: { value: 300 }, uTransl: { value: 0.6 }, uOpacity: { value: 0.85 } }, { transparent: true, depthWrite: false });
    this.drop = new THREE.Mesh(SGs.drop, this.dropMat); this.drop.scale.setScalar(0.06); this.drop.visible = false; this.drop.renderOrder = 3;
    this.headG.add(this.drop);

    // dizzy stars
    this.starMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xe9f4a4).multiplyScalar(1.6), toneMapped: false });
    this.stars = new THREE.Group(); this.stars.position.y = 2.0; this.stars.visible = false; this.hop.add(this.stars);
    for (let i = 0; i < 3; i++) { const s = new THREE.Mesh(SGs.star, this.starMat); s.scale.setScalar(0.13); this.stars.add(s); }

    // contact shadow (sibling of hop so it stays on the floor)
    this.shadow = new THREE.Mesh(SGs.shadow, new THREE.MeshBasicMaterial({ map: T.shadow, transparent: true, depthWrite: false, toneMapped: false }));
    this.shadow.rotation.x = -Math.PI / 2; this.shadow.position.y = 0.012; this.shadow.scale.setScalar(2.5); this.shadow.renderOrder = -1;
    this.root.add(this.shadow);

    // ---- animation state (same fields as Pet) ----
    this.t = Math.random() * 10; this.phase = 0; this.sq = 0; this.sqv = 0; this.stretch = 0;
    this.spinA = 0; this.spinV = 0; this.blinkT = 2 + Math.random() * 2; this.tempExpr = null; this.tempT = 0;
    this.yaw = 0; this.tilt = 0; this.perk = 0; this.fly = null; this.celebrate = 0; this.sulk = 0; this.jumpY = 0; this.jumpV = 0;
    this.expr = 'idle';
    this.pose = 'idle'; this.poseT = 0;
    this.blinkK = 0; this.blinkHold = false;
    this.ex = new Float32Array(EXPR_N); this.exT = new Float32Array(EXPR_N); this.ex.set(EXPR_VEC.idle); this.exT.set(EXPR_VEC.idle);
    this.arm = [{ raise: 0, fwd: 0, tr: 0, tf: 0 }, { raise: 0, fwd: 0, tr: 0, tf: 0 }];
    this.footZ = [0, 0]; this.footX = [0, 0];
    this.headLook = new THREE.Vector3(); // nod, turn, tilt (rad), smoothed
    this.lookT = new THREE.Vector2(); this.lookTimer = 1 + Math.random() * 2; this.saccade = new THREE.Vector2();
    this.furOff = new THREE.Vector3(); this.furVel = new THREE.Vector3(); this.prevP = new THREE.Vector3(); this.prevV = new THREE.Vector3(); this.hasPrev = false;
    this.lean = 0; this.tailA = 0; this.earWig = 0; this.dropT = 0;
    this.still = false;
    ALL.add(this);
    this._applyBones();
  }

  /* ---------- accessories ---------- */
  _sprout(look) {
    const SGs = smallGeos();
    const g = new THREE.Group(); g.position.set(0, 1.74, 0.04); this.headG.add(g);
    const stemMat = litMaterial(GLOSS_VERT, GLOSS_FRAG, { uColor: { value: lin(0x4f8f3a) }, uEmissive: { value: new THREE.Color(0) }, uGloss: { value: 0.35 }, uShine: { value: 40 }, uTransl: { value: 0.5 }, uOpacity: { value: 1 } });
    const leafMat = litMaterial(GLOSS_VERT, GLOSS_FRAG, { uColor: { value: lin(0x5fb84a) }, uEmissive: { value: new THREE.Color(0x020802) }, uGloss: { value: 0.45 }, uShine: { value: 60 }, uTransl: { value: 0.9 }, uOpacity: { value: 1 } }, { side: THREE.DoubleSide });
    const stem = new THREE.Mesh(smallGeos().stem, stemMat); g.add(stem);
    const tip = new THREE.Group(); tip.position.set(0, 0.26, 0); g.add(tip);
    const n = look.leaves || 2;
    for (let i = 0; i < n; i++) {
      const s = n === 1 ? 1 : (i ? 1 : -1);
      const lf = new THREE.Mesh(SGs.leaf, leafMat);
      lf.rotation.set(0, s > 0 ? -0.25 : Math.PI + 0.25, 0.35);
      lf.scale.setScalar(n === 1 ? 1.15 : 1);
      tip.add(lf);
    }
    this.extraMats = (this.extraMats || []).concat([stemMat, leafMat]);
    this.springs.push({ obj: g, x: 0, z: 0, vx: 0, vz: 0, k: 70, c: 5, gain: 0.05 });
  }
  _antenna() {
    const SGs = smallGeos();
    const g = new THREE.Group(); g.position.set(0, 1.74, 0.02); this.headG.add(g);
    const stemMat = litMaterial(GLOSS_VERT, GLOSS_FRAG, { uColor: { value: lin(0x232a6a) }, uEmissive: { value: new THREE.Color(0) }, uGloss: { value: 0.6 }, uShine: { value: 90 }, uTransl: { value: 0.1 }, uOpacity: { value: 1 } });
    const beadMat = litMaterial(GLOSS_VERT, GLOSS_FRAG, { uColor: { value: lin(0xe9f4a4) }, uEmissive: { value: new THREE.Color(0xe9f4a4).multiplyScalar(1.1) }, uGloss: { value: 1.0 }, uShine: { value: 200 }, uTransl: { value: 0.3 }, uOpacity: { value: 1 } });
    g.add(new THREE.Mesh(SGs.antenna, stemMat));
    const bead = new THREE.Mesh(SGs.ball, beadMat); bead.position.set(0, 0.44, 0); bead.scale.setScalar(0.07); g.add(bead);
    const halo = new THREE.Mesh(SGs.ball, new THREE.MeshBasicMaterial({ color: new THREE.Color(0xe9f4a4).multiplyScalar(0.35), transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
    halo.scale.setScalar(1.9); bead.add(halo);
    this.bulb = bead; this.beadMat = beadMat; this.halo = halo;
    this.extraMats = (this.extraMats || []).concat([stemMat, beadMat, halo.material]);
    this.springs.push({ obj: g, x: 0, z: 0, vx: 0, vz: 0, k: 55, c: 4, gain: 0.07 });
  }
  _referee(P) {
    const SGs = smallGeos();
    const vestMat = litMaterial(CLOTH_VERT, CLOTH_FRAG, { uBones: { value: this.bones }, uHead: { value: this.headM }, uSkinned: { value: 1 }, uColA: { value: lin(0xf2f2ee) }, uColB: { value: lin(0x101012) }, uStripes: { value: 14 }, uSheen: { value: 1 } });
    this.vest = new THREE.Mesh(this.shape.vest, vestMat); this.vest.raycast = () => {};
    this.squash.add(this.vest);
    const capMat = litMaterial(CLOTH_VERT, CLOTH_FRAG, { uBones: { value: this.bones }, uHead: { value: this.headM }, uSkinned: { value: 0 }, uColA: { value: lin(0x1a1a1d) }, uColB: { value: lin(0x1a1a1d) }, uStripes: { value: -6 }, uSheen: { value: 0.7 } });
    const cap = new THREE.Group(); cap.position.set(0.05, 1.58, 0.02); cap.rotation.set(0.05, 1.25, -0.14); this.headG.add(cap);
    const dome = new THREE.Mesh(SGs.capDome, capMat); dome.scale.set(0.54, 0.34, 0.54); cap.add(dome);
    const brim = new THREE.Mesh(SGs.brim, capMat); brim.scale.set(0.54, 1.2, 0.54); brim.position.set(0, 0.012, 0); brim.rotation.set(0.12, 0, 0); cap.add(brim);
    const btn = new THREE.Mesh(SGs.ball, capMat); btn.position.set(0, 0.34, 0); btn.scale.setScalar(0.04); cap.add(btn);
    // whistle at the mouth corner
    const wMat = litMaterial(GLOSS_VERT, GLOSS_FRAG, { uColor: { value: lin(0xe9f4a4) }, uEmissive: { value: new THREE.Color(0x0b0d02) }, uGloss: { value: 0.9 }, uShine: { value: 160 }, uTransl: { value: 0.1 }, uOpacity: { value: 1 } });
    const sp = surfacePoint(0.13, L.mouthY);
    const wh = new THREE.Group(); wh.position.copy(sp.p).addScaledVector(sp.n, 0.05); wh.rotation.set(0.1, -0.75, -0.25); this.headG.add(wh);
    const mp = new THREE.Mesh(SGs.whistle, wMat); mp.scale.set(0.9, 0.75, 1.3); mp.position.set(-0.03, 0, 0); wh.add(mp);
    const chamber = new THREE.Mesh(SGs.ball, wMat); chamber.position.set(0.075, -0.025, 0); chamber.scale.set(0.085, 0.08, 0.075); wh.add(chamber);
    const ring = new THREE.Mesh(SGs.ball, this.noseMat); ring.position.set(0.135, -0.03, 0); ring.scale.set(0.012, 0.03, 0.03); wh.add(ring);
    this.whistle = wh;
    this.extraMats = (this.extraMats || []).concat([vestMat, capMat, wMat]);
  }

  /* ---------- Pet API ---------- */
  setExpr(e) { if (e !== this.expr) { this.expr = e; this.exT.set(EXPR_VEC[e] || EXPR_VEC[EXPR_ALIAS[e]] || EXPR_VEC.idle); } }
  flash(expr, sec) { this.tempExpr = expr; this.tempT = sec; }
  kick(a) { this.sqv += a; }
  poke() { this.kick(-6); this.jumpV = Math.max(this.jumpV, 4.5); this.flash(Math.random() < 0.5 ? 'joy' : 'happy', 1.2); this.spinV += (Math.random() < 0.3 ? 14 : 0); }
  feint() { this.spinV = 22; }
  jump(v) { if (this.jumpY <= 0.001) this.jumpV = v; }
  launch(dx, dz) { const l = Math.hypot(dx, dz) || 1; this.fly = { vx: dx / l * 2.2, vz: dz / l * 2.2, vy: 4.2, t: 0, rot: (Math.random() < 0.5 ? -1 : 1) * 9 }; this.setExpr('surprised'); }
  resetFly() { this.fly = null; this.root.visible = true; this.hop.position.set(0, 0, 0); this.hop.rotation.set(0, 0, 0); this.shadow.visible = true; this.hasPrev = false; }
  setYaw(y) { this.yaw = y; }

  /* ---------- extras ---------- */
  setQuality(q) {
    if (!QUALITY[q]) return;
    this.quality = q; this.shells = QUALITY[q];
    this.fur.geometry = shellGeometry(this.shape, this.shells);
    this.furMat.uniforms.uShells.value = this.shells;
  }
  setPose(p) { if (p !== this.pose) { this.pose = p || 'idle'; this.poseT = 0; } }
  /** Freeze blinking/saccades for a clean still frame. */
  setStill(on) { this.still = !!on; }

  _applyBones() {
    // head
    const hl = this.headLook;
    _e.set(hl.x, hl.y, hl.z, 'YXZ'); _q.setFromEuler(_e);
    _m.makeTranslation(0, L.headPivotY, 0); _m2.makeRotationFromQuaternion(_q); _m.multiply(_m2); _m2.makeTranslation(0, -L.headPivotY, 0); _m.multiply(_m2);
    this.headM.copy(_m);
    this.headG.matrix.copy(_m); this.headG.matrixWorldNeedsUpdate = true;
    // arms (shoulder pivots)
    for (let s = 0; s < 2; s++) {
      const a = this.arm[s], sg = s ? 1 : -1, sh = SHOULDER[s];
      _e.set(-a.fwd, 0, a.raise * sg, 'XYZ'); _q.setFromEuler(_e);
      _m.makeTranslation(sh.x, sh.y, sh.z); _m2.makeRotationFromQuaternion(_q); _m.multiply(_m2); _m2.makeTranslation(-sh.x, -sh.y, -sh.z); _m.multiply(_m2);
      this.bones[1 + s].copy(_m);
    }
    // feet: planted (counter the squash) and stepping
    this.squash.updateMatrix(); _m2.copy(this.squash.matrix).invert();
    for (let s = 0; s < 2; s++) {
      _m.makeTranslation(this.footX[s], 0, this.footZ[s]);
      this.bones[3 + s].multiplyMatrices(_m2, _m);
    }
    // ears follow the head, perk and wiggle
    const ey = 1 + Math.max(0, this.perk) * 0.35;
    for (let s = 0; s < 2; s++) {
      const sg = s ? 1 : -1;
      const es = earSpec(this.look.ears);
      const ex = es ? es.x * sg : 0, eyy = es ? es.y - 0.1 : 1.5;
      _e.set(this.earWig * 0.5, 0, this.earWig * sg * 0.6, 'XYZ'); _q.setFromEuler(_e);
      _m.makeTranslation(ex, eyy, 0); _m2.makeRotationFromQuaternion(_q); _m.multiply(_m2);
      _m2.makeScale(1, ey, 1); _m.multiply(_m2); _m2.makeTranslation(-ex, -eyy, 0); _m.multiply(_m2);
      this.bones[5 + s].multiplyMatrices(this.headM, _m);
    }
    // tail wag
    _e.set(0.15 * Math.sin(this.tailA * 0.5), 0, Math.sin(this.tailA) * 0.35, 'XYZ'); _q.setFromEuler(_e);
    _m.makeTranslation(0, 0.5, -0.75); _m2.makeRotationFromQuaternion(_q); _m.multiply(_m2); _m2.makeTranslation(0, -0.5, 0.75); _m.multiply(_m2);
    this.bones[7].copy(_m);
  }

  _poseDrive(dt, s) {
    // viewer poses: procedural motion loops layered on the normal update
    const p = this.pose; this.poseT += dt; const t = this.poseT;
    const o = { act: s.act || 'idle', speed: s.speed || 0, lean: 0, armR: null, armL: null, roll: 0, slide: 0 };
    if (p === 'hop') { if (this.jumpY <= 0.001 && (t % 1.1) < dt * 1.5) { this.jump(4.6); this.kick(-3); } }
    else if (p === 'push') { o.lean = 0.12 + Math.sin(t * 5) * 0.04; o.armL = [0.35, 1.25]; o.armR = [0.35, 1.25]; o.brace = true; o.slide = Math.sin(t * 5) * 0.03; }
    else if (p === 'pushed') { o.lean = -0.22 + Math.sin(t * 7) * 0.04; o.armL = [1.2 + Math.sin(t * 13) * 0.4, 0.3]; o.armR = [1.2 + Math.sin(t * 13 + 1.7) * 0.4, 0.3]; o.slide = -0.06 - Math.sin(t * 7) * 0.03; }
    else if (p === 'wave') { o.armR = [2.3 + Math.sin(t * 9) * 0.35, 0.2]; o.roll = Math.sin(t * 4.5) * 0.04; }
    else if (p === 'wobble') { o.roll = Math.sin(t * 3.2) * 0.2 * (0.7 + 0.3 * Math.sin(t * 0.7)); o.armL = [0.9 + Math.sin(t * 3.2) * 0.6, 0.1]; o.armR = [0.9 - Math.sin(t * 3.2) * 0.6, 0.1]; }
    else if (p === 'train') { const k = Math.sin(t * 6.5); if (this.jumpY <= 0.001 && (t % 0.97) < dt * 1.5) { this.jump(3); } o.armL = [0.3, 0.6 + k * 0.7]; o.armR = [0.3, 0.6 - k * 0.7]; o.lean = 0.08; }
    else if (p === 'cheer') { if (this.celebrate < 0.5) this.celebrate = 1; }
    return o;
  }

  /** s: {speed 0..1, act, stun, edge 0..1, mood expr or null} (same contract as Pet.update) */
  update(dt, s) {
    s = s || {};
    dt = Math.min(dt, 0.1);
    this.t += dt;
    const fu = this.furMat.uniforms;
    fu.uTime.value = this.t;
    const po = this._poseDrive(dt, s);
    const act = po.act;
    if (this.fly) {
      const f = this.fly; f.t += dt; f.vy -= 9.8 * dt;
      this.root.position.x += f.vx * dt * this.R * 1.6; this.root.position.z += f.vz * dt * this.R * 1.6;
      this.hop.position.y += f.vy * dt; this.hop.rotation.x += f.rot * dt * 0.6; this.hop.rotation.z += f.rot * dt * 0.3;
      this.shadow.visible = false;
      this.squash.scale.set(0.9, 1.15, 0.9);
      this.setExpr('surprised');
      this._face(dt, 'surprised');
      this._fur(dt);
      this._applyBones();
      return;
    }
    // expression
    let expr = s.mood || 'idle';
    if (this.tempT > 0) { this.tempT -= dt; expr = this.tempExpr; }
    this.setExpr(expr);
    this._face(dt, expr);

    // squash spring
    const target = act === 'brace' ? -0.2 : po.brace ? -0.07 : (this.sulk > 0 ? -0.12 : 0);
    this.sqv += ((target - this.sq) * 140 - this.sqv * 11) * dt;
    this.sq += this.sqv * dt;
    const breathe = Math.sin(this.t * (expr === 'sleepy' || expr === 'sleep' ? 1.4 : 2.6)) * 0.022;
    const sp = Math.min(1, po.speed || 0);
    this.stretch += ((act === 'dash' ? 0.32 : sp * 0.08) - this.stretch) * Math.min(1, dt * 14);
    const y = 1 + this.sq + breathe, xz = 1 - (this.sq + breathe) * 0.55;
    this.squash.scale.set(xz * (1 - this.stretch * 0.25), y * (1 - this.stretch * 0.2), xz * (1 + this.stretch));

    // hop while moving
    let hopY = 0;
    const fz0 = 0, fx0 = act === 'brace' || po.brace ? 0.12 : 0;
    if (sp > 0.05 && act !== 'brace' && act !== 'stun') {
      const prev = this.phase; this.phase += dt * (9 + sp * 9);
      if (Math.floor(prev / Math.PI) !== Math.floor(this.phase / Math.PI)) this.kick(-1.8 * sp);
      hopY = Math.abs(Math.sin(this.phase)) * 0.22 * sp;
      this.footZ[0] = fz0 + Math.sin(this.phase) * 0.2; this.footZ[1] = fz0 - Math.sin(this.phase) * 0.2;
    } else {
      this.footZ[0] += (fz0 - this.footZ[0]) * Math.min(1, dt * 12); this.footZ[1] += (fz0 - this.footZ[1]) * Math.min(1, dt * 12);
    }
    this.footX[0] += (-fx0 - this.footX[0]) * Math.min(1, dt * 18); this.footX[1] += (fx0 - this.footX[1]) * Math.min(1, dt * 18);

    // celebrate / sulk / jump
    if (this.celebrate > 0) { this.celebrate -= dt; if (this.jumpY <= 0.001) { this.jumpV = 5.2; this.kick(-4); } }
    if (this.sulk > 0) this.sulk -= dt;
    if (this.jumpV !== 0 || this.jumpY > 0) {
      this.jumpV -= 18 * dt; this.jumpY += this.jumpV * dt;
      if (this.jumpY <= 0) { this.jumpY = 0; if (this.jumpV < -2) this.kick(this.jumpV * 0.8); this.jumpV = 0; }
    }
    this.hop.position.y = hopY + this.jumpY;
    this.spin.position.z = po.slide || 0;
    const shadowK = 1 / (1 + this.hop.position.y * 0.8);
    this.shadow.scale.setScalar(2.5 * shadowK); this.shadow.material.opacity = shadowK;

    // arms
    const up = this.celebrate > 0 ? 1 : 0;
    for (let i = 0; i < 2; i++) {
      const a = this.arm[i];
      let tr, tf;
      if (up) { tr = 2.2 + Math.sin(this.t * 18 + i) * 0.3; tf = 0.2; }
      else if (sp > 0.05) { tr = 0.25; tf = Math.sin(this.phase + i * Math.PI) * 0.5; }
      else { tr = 0.08 + Math.sin(this.t * 2 + i) * 0.04; tf = 0.05; }
      if (act === 'brace') { tr = 0.55; tf = 0.5; }
      if (act === 'dash') { tr = 0.35; tf = 1.3; }
      if (this.sulk > 0) { tr = 0.02; tf = -0.1; }
      const ov = i ? po.armR : po.armL;
      if (ov && !up) { tr = ov[0]; tf = ov[1]; }
      a.raise += (tr - a.raise) * Math.min(1, dt * 14); a.fwd += (tf - a.fwd) * Math.min(1, dt * 14);
    }
    this.tailA += dt * (sp > 0.05 || up ? 16 : 4);
    if (this.bulb) { const k = 1 + Math.sin(this.t * 6) * 0.12; this.bulb.scale.setScalar(0.07 * k); this.halo.material.opacity = 0.25 + Math.sin(this.t * 6) * 0.1; }

    // spin (feint, poke)
    if (act === 'feint' && this.spinV < 1) this.spinV = 22;
    this.spinA += this.spinV * dt; this.spinV *= Math.pow(0.02, dt);
    if (this.spinV < 0.6) { const n = Math.round(this.spinA / (Math.PI * 2)) * Math.PI * 2; this.spinA += (n - this.spinA) * Math.min(1, dt * 10); this.spinV = 0; }
    this.spin.rotation.y = this.spinA;
    // stun wobble + stars
    const stun = act === 'stun';
    this.stars.visible = stun || expr === 'dizzy';
    if (this.stars.visible) {
      this.spin.rotation.z = Math.sin(this.t * 9) * 0.1;
      for (let i = 0; i < 3; i++) { const a = this.t * 4 + i * 2.094; this.stars.children[i].position.set(Math.cos(a) * 0.72, Math.sin(this.t * 7 + i) * 0.07, Math.sin(a) * 0.72); this.stars.children[i].rotation.set(0.3, a * 2, 0); }
    } else this.spin.rotation.z *= Math.pow(0.0001, dt);
    // head tilt (confused) + pose roll
    let rollT = po.roll || 0;
    if (this.tilt > 0) { this.tilt -= dt; rollT += 0.3 * Math.min(1, this.tilt * 3); }
    this.squash.rotation.z += (rollT - this.squash.rotation.z) * Math.min(1, dt * 10);
    if (this.perk > 0) this.perk -= dt;
    this.earWig = Math.max(0, this.perk) * Math.sin(this.t * 30) * 0.3 + Math.sin(this.t * 1.3) * 0.02;
    this.top.scale.set(1, 1 + Math.max(0, this.perk) * 0.3, 1);
    // lean toward motion, lean back when scared at edge
    const leanT = sp * 0.18 - (s.edge || 0) * 0.15 + (act === 'dash' ? 0.2 : 0) + (po.lean || 0);
    this.squash.rotation.x += (leanT - this.squash.rotation.x) * Math.min(1, dt * 12);
    // yaw (smooth)
    let dy = this.yaw - this.root.rotation.y; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.root.rotation.y += dy * Math.min(1, dt * 12);

    this._fur(dt);
    this._springs(dt);
    this._applyBones();
  }

  _face(dt, expr) {
    const ex = this.ex, et = this.exT;
    const k = 1 - Math.exp(-dt * 14);
    for (let i = 0; i < EXPR_N; i++) ex[i] += (et[i] - ex[i]) * k;
    // blink (only from open-eyed expressions)
    if (!this.still) {
      this.blinkT -= dt;
      if (this.blinkT < 0) { this.blinkK = 1; if (this.blinkT < -0.13) { this.blinkT = 2.2 + Math.random() * 3; if (Math.random() < 0.15) this.blinkT = 0.25; } } else this.blinkK = 0;
      // saccades / idle looking around
      this.lookTimer -= dt;
      if (this.lookTimer < 0) { this.lookTimer = 0.8 + Math.random() * 2.2; this.lookT.set((Math.random() - 0.5) * 0.16, (Math.random() - 0.5) * 0.08); }
    } else { this.blinkK = 0; this.lookT.set(0, 0); }
    if (expr === 'blink') this.blinkK = 1;
    this.saccade.x += (this.lookT.x - this.saccade.x) * Math.min(1, dt * 25);
    this.saccade.y += (this.lookT.y - this.saccade.y) * Math.min(1, dt * 25);
    let o = 0;
    const lidU = [ex[o++], ex[o++]], lidL = [ex[o++], ex[o++]], tilt = ex[o++], pupil = ex[o++];
    const gaze = [ex[o++], ex[o++], ex[o++], ex[o++]], swirl = ex[o++], eyeS = ex[o++];
    const bdy = ex[o++], bang = ex[o++], bk = ex[o++];
    const mW = ex[o++], mC = ex[o++], mO = ex[o++], mWob = ex[o++], mT = ex[o++], mX = ex[o++], mSl = ex[o++], mF = ex[o++];
    const blush = ex[o++], hN = ex[o++], hT = ex[o++], hR = ex[o++];
    const OPEN = 1.05, CLOSE_L = -1.15;
    for (let s = 0; s < 2; s++) {
      const e = this.eyes[s];
      const elL = CLOSE_L + (0.02 - CLOSE_L) * Math.min(1, lidL[s]);
      const u = Math.max(lidU[s], this.blinkK);
      const elU = OPEN + (elL + 0.04 - OPEN) * Math.min(1, u);
      e.lu.rotation.x = -elU; e.ll.rotation.x = -elL;
      const tl = tilt * e.side;
      e.pivot.rotation.z = tl;
      e.sc.scale.set(L.eyeR * eyeS, L.eyeR * L.eyeSY * eyeS, L.eyeR * L.eyeSZ);
      const m = e.mat.uniforms;
      m.uLidU.value = elU; m.uLidL.value = elL; m.uLidTilt.value = tl;
      m.uPupil.value = pupil; m.uSwirl.value = swirl; m.uTime.value = this.t;
      m.uGaze.value.set(gaze[s * 2] + this.saccade.x, gaze[s * 2 + 1] + this.saccade.y);
    }
    const fu = this.furMat.uniforms;
    for (let s = 0; s < 2; s++) {
      const sg = s ? 1 : -1;
      const b = s ? fu.uBrowR.value : fu.uBrowL.value;
      // brow sits above the eye; angle + = angry: inner end down
      b.set(sg * (L.eyeX + 0.01), L.eyeY + L.eyeR * L.eyeSY + 0.075 + bdy, bang * sg, bk);
    }
    fu.uMouth.value.set(mW * 1.35, mC * 1.35, mO * 1.35, mWob * 1.35); fu.uMouth2.value.set(mT, mX, mSl, mF);
    fu.uBlush.value = blush;
    // head pose from expression + idle drift
    const idleN = this.still ? 0 : Math.sin(this.t * 0.9) * 0.025, idleT = this.still ? 0 : Math.sin(this.t * 0.53) * 0.05;
    const hl = this.headLook, kk = Math.min(1, dt * 6);
    hl.x += (hN + idleN - hl.x) * kk; hl.y += (hT + idleT + this.saccade.x * 0.6 - hl.y) * kk; hl.z += (hR - hl.z) * kk;
    // sweat drop
    const sweat = expr === 'clumsy' || expr === 'scared', tear = expr === 'sad';
    this.drop.visible = sweat || tear;
    if (sweat || tear) {
      this.dropT += dt;
      const per = tear ? 2.6 : 1.8, ph = this.still ? 0.45 : (this.dropT % per) / per;
      if (tear) this.drop.position.set(-L.eyeX - 0.1, L.eyeY - 0.2 - ph * 0.2, 0.86);
      else this.drop.position.set(0.72, 1.42 - ph * 0.22, 0.42);
      this.drop.scale.setScalar((tear ? 0.045 : 0.06) * Math.min(1, ph * 5) * (1 - Math.max(0, ph - 0.8) * 5));
    }
  }

  _fur(dt) {
    // world-space motion of the body -> spring-damped fur lag, in the squash frame
    const R = this.R;
    _v.set(this.root.position.x, this.root.position.y + this.hop.position.y * R, this.root.position.z);
    if (!this.hasPrev || dt <= 0) { this.prevP.copy(_v); this.prevV.set(0, 0, 0); this.hasPrev = true; }
    const vel = _v2.copy(_v).sub(this.prevP).divideScalar(Math.max(dt, 1e-3) * R);
    this.prevP.copy(_v);
    const acc = _s.copy(vel).sub(this.prevV).divideScalar(Math.max(dt, 1e-3));
    this.prevV.copy(vel);
    acc.y += this.sqv * 0.6; // squash bounces flick the fur
    acc.clampLength(0, 60);
    // off'' = -k off - c off' - acc * gain
    const K = 90, C = 9, G = 0.012;
    this.furVel.x += (-K * this.furOff.x - C * this.furVel.x - acc.x * G * K) * dt;
    this.furVel.y += (-K * this.furOff.y - C * this.furVel.y - acc.y * G * K) * dt;
    this.furVel.z += (-K * this.furOff.z - C * this.furVel.z - acc.z * G * K) * dt;
    this.furOff.addScaledVector(this.furVel, dt);
    this.furOff.clampLength(0, 1.2);
    // drag from velocity (fur streams back when moving)
    const f = this.furMat.uniforms.uForce.value;
    f.copy(this.furOff).addScaledVector(vel, -0.06);
    f.y -= 0.38; // gravity droop
    // to squash-local space
    _q.copy(this.root.quaternion).multiply(this.hop.quaternion).multiply(this.spin.quaternion).multiply(this.squash.quaternion).invert();
    f.applyQuaternion(_q);
    f.clampLength(0, 1.4);
    this.furMat.uniforms.uSpinLag.value = THREE.MathUtils.clamp(-this.spinV * 0.025, -0.6, 0.6);
    // breeze (world x/z, slowly turning)
    const w = this.furMat.uniforms.uWind.value;
    w.set(Math.sin(this.t * 0.31) * 0.08, 0, Math.cos(this.t * 0.23) * 0.06).applyQuaternion(_q);
    this._accVec = acc;
  }

  _springs(dt) {
    const f = this.furMat.uniforms.uForce.value;
    for (const sp of this.springs) {
      const tx = -f.x * sp.gain * 6 - this.headLook.z * 0.3, tz = f.z * sp.gain * 6 + this.headLook.x * 0.2;
      sp.vx += ((tx - sp.x) * sp.k - sp.vx * sp.c) * dt; sp.vz += ((tz - sp.z) * sp.k - sp.vz * sp.c) * dt;
      sp.x += sp.vx * dt; sp.z += sp.vz * dt;
      sp.obj.rotation.z = sp.x + Math.sin(this.t * 1.7) * 0.03; sp.obj.rotation.x = sp.z;
    }
  }

  dispose() {
    this.root.removeFromParent();
    ALL.delete(this);
    this.furMat.dispose(); this.cardMat.dispose(); this.lidMat.dispose(); this.lidMatL.dispose(); this.noseMat.dispose(); this.dropMat.dispose(); this.starMat.dispose();
    for (const e of this.eyes) e.mat.dispose();
    if (this.extraMats) for (const m of this.extraMats) m.dispose();
    this.proxy.material.dispose(); this.shadow.material.dispose();
  }

  /** Call once per frame from the host loop (optional): adapts all pets' shell count to frame time. */
  static perfSample(dt) {
    if (!FurPet.autoQuality || !(dt > 0.004 && dt < 0.25)) return;
    PERF.acc += dt; PERF.n++;
    if (PERF.cooldown > 0) { PERF.cooldown -= dt; PERF.acc = 0; PERF.n = 0; return; }
    if (PERF.acc > 2.5) {
      const avg = PERF.acc / PERF.n; PERF.acc = 0; PERF.n = 0;
      if (avg > 1 / 42) {
        const next = defaultQuality === 'high' ? 'mid' : defaultQuality === 'mid' ? 'low' : null;
        if (next) { FurPet.setQualityAll(next); PERF.cooldown = 3; }
      }
    }
  }
}
FurPet.autoQuality = true;
// One-line swap: `import { Pet, Egg, makeLook, colorOf, PET_COLORS } from './furpet.js'`
export { FurPet as Pet };

// auto perf sampling: the first live pet's update drives it (no host changes needed)
const _origUpdate = FurPet.prototype.update;
let _perfOwner = null;
FurPet.prototype.update = function (dt, s) {
  if (_perfOwner === null || !ALL.has(_perfOwner)) _perfOwner = this;
  if (_perfOwner === this) FurPet.perfSample(dt);
  return _origUpdate.call(this, dt, s);
};

/* =====================================================================================================
   lighting rig for viewers / look-dev
   ===================================================================================================== */
export function createPetLighting(scene, opts = {}) {
  const k = opts.intensity || 1;
  const g = new THREE.Group(); g.name = 'petLighting';
  const key = new THREE.DirectionalLight(0xffeedd, 3.4 * k); key.position.set(-4.2, 4.4, 2.6);
  const fill = new THREE.DirectionalLight(0x8fa6ff, 0.55 * k); fill.position.set(4.5, 0.8, 3.0);
  const rimA = new THREE.DirectionalLight(0xf2ffb0, 4.5 * k); rimA.position.set(-3.0, 2.8, -4.5);
  const rimB = new THREE.DirectionalLight(0x7d8fff, 5.0 * k); rimB.position.set(4.0, 2.0, -3.6);
  const hemi = new THREE.HemisphereLight(0xb9c4ff, 0x1c1714, 0.6 * k);
  for (const l of [key, fill, rimA, rimB]) { l.target.position.set(0, 0.9, 0); g.add(l.target); }
  g.add(key, fill, rimA, rimB, hemi);
  scene.add(g);
  return { group: g, key, fill, rimA, rimB, hemi, dispose() { g.removeFromParent(); } };
}

// look presets used by the deck / viewer
export const LOOKS = {
  lime: { name: '糯糯', color: 'lime', ears: 'sprout', tail: 'ball', leaves: 2 },
  blue: { name: '蓝豆', color: 'blue', ears: 'antenna', tail: 'curl' },
  grey: { name: '裁判', color: 'grey', ears: 'bear', tail: 'none', kind: 'referee' },
};
export function lookFor(key, kind) {
  let look;
  if (LOOKS[key]) look = Object.assign({}, LOOKS[key]);
  else if (FUR[key]) look = { name: key, color: key, ears: 'bear', tail: 'ball' };
  else { const n = parseInt(key, 10); look = makeLook(Number.isFinite(n) ? n : hashStr(String(key || 'pet'))); }
  if (kind === 'referee') { look.kind = 'referee'; if (!LOOKS[key]) look.color = look.color || 'grey'; }
  return look;
}
