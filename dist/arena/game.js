// 破壁 Breaker: gameplay core. Owns scene, characters, combat, flow. HUD/audio via the INTERFACE.md contract.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { createAudio } from './audio.js';
import { createHUD } from './hud.js';
import { BOSSES, makeBossTask, castRune } from './tasks.js';

const AUTOTEST = /[?&]autotest=1/.test(location.search);
const TAU = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const ease = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const easeOut = (t) => 1 - Math.pow(1 - clamp(t, 0, 1), 3);
const angDiff = (a, b) => { let d = (b - a) % TAU; if (d > Math.PI) d -= TAU; if (d < -Math.PI) d += TAU; return d; };
const COL = { jade: 0x2fe6a8, vermilion: 0xff3b1f, brass: 0xe8b04a, indigo: 0x0b0a1e };

if (window.__noGL) throw new Error('no webgl');

// ---------------------------------------------------------------- renderer / scene
const canvas = document.getElementById('game');
let renderer;
try { renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' }); }
catch (e) { document.getElementById('nogl').style.display = 'flex'; canvas.style.display = 'none'; throw e; }
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x05040c);
scene.fog = new THREE.FogExp2(0x07061a, 0.022);
const camera = new THREE.PerspectiveCamera(60, innerWidth / innerHeight, 0.1, 200);
camera.position.set(0, 6, 30);

const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth / 2, innerHeight / 2), 0.75, 0.55, 0.82);
composer.addPass(bloom);
composer.addPass(new OutputPass());
const BLOOM_BASE = 0.75;

// ---------------------------------------------------------------- hall
function floorTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 1024; const g = c.getContext('2d');
  g.fillStyle = '#121128'; g.fillRect(0, 0, 1024, 1024);
  for (let i = 0; i < 400; i++) { g.fillStyle = `rgba(${20 + Math.random() * 20},${18 + Math.random() * 16},${44 + Math.random() * 30},0.5)`; g.fillRect(Math.random() * 1024, Math.random() * 1024, 30 + Math.random() * 80, 30 + Math.random() * 80); }
  g.strokeStyle = 'rgba(120,110,190,0.22)'; g.lineWidth = 3;
  for (let i = 0; i <= 8; i++) { g.beginPath(); g.moveTo(i * 128, 0); g.lineTo(i * 128, 1024); g.stroke(); g.beginPath(); g.moveTo(0, i * 128); g.lineTo(1024, i * 128); g.stroke(); }
  g.strokeStyle = 'rgba(232,176,74,0.10)'; g.lineWidth = 2;
  for (let i = 0; i < 40; i++) { const x = Math.floor(Math.random() * 8) * 128 + 64, y = Math.floor(Math.random() * 8) * 128 + 64; g.beginPath(); g.arc(x, y, 30, 0, TAU); g.moveTo(x - 30, y); g.lineTo(x + 30, y); g.moveTo(x, y - 30); g.lineTo(x, y + 30); g.stroke(); }
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(6, 6); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; return t;
}
const floor = new THREE.Mesh(new THREE.CircleGeometry(48, 64), new THREE.MeshStandardMaterial({ map: floorTexture(), color: 0x8a86b0, roughness: 0.42, metalness: 0.35 }));
floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);

function glowMat(hex, k = 1, opacity = 1) {
  const c = new THREE.Color(hex).multiplyScalar(k);
  return new THREE.MeshBasicMaterial({ color: c, transparent: opacity < 1, opacity, blending: opacity < 1 ? THREE.AdditiveBlending : THREE.NormalBlending, depthWrite: opacity >= 1, toneMapped: true });
}
const ARENA_R = 21;
{ // floor rings
  const ring = (r, w, hex, k, op) => { const m = new THREE.Mesh(new THREE.RingGeometry(r - w, r, 96), glowMat(hex, k, op)); m.rotation.x = -Math.PI / 2; m.position.y = 0.02; scene.add(m); return m; };
  ring(ARENA_R + 0.4, 0.12, COL.vermilion, 1.6, 0.8);
  ring(14, 0.06, COL.brass, 1.2, 0.5);
  ring(7, 0.08, COL.brass, 1.4, 0.6);
  ring(6.6, 0.03, COL.brass, 1.2, 0.5);
  for (let i = 0; i < 24; i++) { const a = (i / 24) * TAU; const m = new THREE.Mesh(new THREE.PlaneGeometry(0.06, 6.6), glowMat(COL.brass, 0.9, 0.35)); m.rotation.x = -Math.PI / 2; m.rotation.z = a; m.position.set(Math.sin(a) * 10.6, 0.021, Math.cos(a) * 10.6); scene.add(m); }
}
const pillarMat = new THREE.MeshStandardMaterial({ color: 0x1b1a33, roughness: 0.7, metalness: 0.2 });
const glyphPillars = [];
for (let i = 0; i < 14; i++) {
  const a = (i / 14) * TAU + 0.11; const r = 27;
  const g = new THREE.Group(); g.position.set(Math.sin(a) * r, 0, Math.cos(a) * r); g.rotation.y = a + Math.PI; scene.add(g);
  const p = new THREE.Mesh(new THREE.BoxGeometry(2.4, 26, 2.4), pillarMat); p.position.y = 13; p.castShadow = true; p.receiveShadow = true; g.add(p);
  const cap = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.8, 3.2), pillarMat); cap.position.y = 1.2; g.add(cap);
  const hex = i % 3 === 0 ? COL.vermilion : i % 2 ? COL.jade : COL.brass;
  const strip = new THREE.Mesh(new THREE.BoxGeometry(0.22, 14, 0.06), glowMat(hex, 2.2)); strip.position.set(0, 9, 1.22); g.add(strip);
  for (let k = 0; k < 4; k++) { const gl = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.12, 0.06), glowMat(hex, 2.6)); gl.position.set(0, 4 + k * 3.5, 1.23); g.add(gl); glyphPillars.push(gl); }
}
const wall = new THREE.Mesh(new THREE.CylinderGeometry(36, 36, 60, 32, 1, true), new THREE.MeshStandardMaterial({ color: 0x0a0918, roughness: 1, side: THREE.BackSide }));
wall.position.y = 30; scene.add(wall);
// vault core
const core = new THREE.Group(); core.position.set(0, 10, -33); scene.add(core);
const coreMesh = new THREE.Mesh(new THREE.IcosahedronGeometry(3.2, 1), new THREE.MeshStandardMaterial({ color: 0x2a1a08, emissive: new THREE.Color(COL.brass), emissiveIntensity: 2.4, flatShading: true, roughness: 0.3, metalness: 0.8 }));
core.add(coreMesh);
const coreRings = [];
for (let i = 0; i < 3; i++) { const t = new THREE.Mesh(new THREE.TorusGeometry(5 + i * 1.4, 0.08, 6, 96), glowMat(i === 1 ? COL.vermilion : COL.brass, 2.2)); t.rotation.x = Math.PI / 2 + i * 0.5; core.add(t); coreRings.push(t); }
const beam = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 3.4, 60, 24, 1, true), glowMat(COL.brass, 0.6, 0.16)); beam.position.set(0, 30, -33); scene.add(beam);

// lights
scene.add(new THREE.HemisphereLight(0x4a4a9a, 0x0a0812, 0.55));
const key = new THREE.DirectionalLight(0xc4c8ff, 1.7);
key.position.set(12, 28, 16); key.castShadow = true; key.shadow.mapSize.set(1024, 1024);
Object.assign(key.shadow.camera, { left: -24, right: 24, top: 24, bottom: -24, near: 5, far: 70 }); key.shadow.bias = -0.0008; key.shadow.normalBias = 0.03;
scene.add(key); scene.add(key.target);
const rimV = new THREE.PointLight(COL.vermilion, 420, 70, 2); rimV.position.set(-15, 7, -12); scene.add(rimV);
const rimJ = new THREE.PointLight(COL.jade, 260, 60, 2); rimJ.position.set(16, 6, 10); scene.add(rimJ);
const coreLight = new THREE.PointLight(COL.brass, 900, 80, 2); coreLight.position.set(0, 9, -27); scene.add(coreLight);

// ---------------------------------------------------------------- particles (one pooled Points system)
const PMAX = 1400;
const pPos = new Float32Array(PMAX * 3), pCol = new Float32Array(PMAX * 3), pAlpha = new Float32Array(PMAX), pSize = new Float32Array(PMAX);
const pVel = new Float32Array(PMAX * 3), pLife = new Float32Array(PMAX), pMax = new Float32Array(PMAX), pGrav = new Float32Array(PMAX), pDrag = new Float32Array(PMAX), pSize0 = new Float32Array(PMAX);
for (let i = 0; i < PMAX; i++) pPos[i * 3 + 1] = -999;
const pGeo = new THREE.BufferGeometry();
pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3).setUsage(THREE.DynamicDrawUsage));
pGeo.setAttribute('pcolor', new THREE.BufferAttribute(pCol, 3).setUsage(THREE.DynamicDrawUsage));
pGeo.setAttribute('palpha', new THREE.BufferAttribute(pAlpha, 1).setUsage(THREE.DynamicDrawUsage));
pGeo.setAttribute('psize', new THREE.BufferAttribute(pSize, 1).setUsage(THREE.DynamicDrawUsage));
const pMat = new THREE.ShaderMaterial({
  uniforms: { uScale: { value: 400 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  vertexShader: `attribute vec3 pcolor; attribute float palpha; attribute float psize; uniform float uScale; varying vec3 vC; varying float vA;
    void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); gl_PointSize = psize * uScale / max(0.1, -mv.z); gl_Position = projectionMatrix * mv; vC = pcolor; vA = palpha; }`,
  fragmentShader: `varying vec3 vC; varying float vA; void main(){ vec2 d = gl_PointCoord - 0.5; float r = length(d); if (r > 0.5) discard; float a = 1.0 - r * 2.0; a *= a; gl_FragColor = vec4(vC * vA * a, 1.0); }`,
});
const points = new THREE.Points(pGeo, pMat); points.frustumCulled = false; scene.add(points);
let pHead = 0;
const tmpC = new THREE.Color();
function emit(x, y, z, vx, vy, vz, life, size, hex, k = 1, grav = 0, drag = 0) {
  const i = pHead; pHead = (pHead + 1) % PMAX; const j = i * 3;
  pPos[j] = x; pPos[j + 1] = y; pPos[j + 2] = z; pVel[j] = vx; pVel[j + 1] = vy; pVel[j + 2] = vz;
  tmpC.setHex(hex); pCol[j] = tmpC.r * k; pCol[j + 1] = tmpC.g * k; pCol[j + 2] = tmpC.b * k;
  pLife[i] = life; pMax[i] = life; pSize0[i] = size; pGrav[i] = grav; pDrag[i] = drag; pAlpha[i] = 1; pSize[i] = size;
}
function burst(x, y, z, n, speed, hex, life = 0.5, size = 0.18, k = 2, grav = -6, up = 0.3) {
  for (let i = 0; i < n; i++) {
    const a = Math.random() * TAU, b = (Math.random() * 2 - 1); const s = speed * (0.4 + Math.random() * 0.8); const h = Math.sqrt(1 - b * b);
    emit(x, y, z, Math.cos(a) * h * s, (b + up) * s, Math.sin(a) * h * s, life * (0.6 + Math.random() * 0.7), size * (0.6 + Math.random() * 0.8), hex, k, grav, 2);
  }
}
function dust(x, z, n = 4, k = 0.5) { for (let i = 0; i < n; i++) { const a = Math.random() * TAU; emit(x, 0.1, z, Math.cos(a) * 1.4, 0.4 + Math.random() * 0.6, Math.sin(a) * 1.4, 0.6, 0.35, 0x8a80b8, k, 0.3, 3); } }
function updateParticles(dt) {
  for (let i = 0; i < PMAX; i++) {
    if (pLife[i] <= 0) continue; const j = i * 3;
    pLife[i] -= dt; if (pLife[i] <= 0) { pAlpha[i] = 0; pPos[j + 1] = -999; continue; }
    const dr = Math.max(0, 1 - pDrag[i] * dt);
    pVel[j] *= dr; pVel[j + 1] = pVel[j + 1] * dr + pGrav[i] * dt; pVel[j + 2] *= dr;
    pPos[j] += pVel[j] * dt; pPos[j + 1] += pVel[j + 1] * dt; pPos[j + 2] += pVel[j + 2] * dt;
    if (pPos[j + 1] < 0.03 && pVel[j + 1] < 0) { pPos[j + 1] = 0.03; pVel[j + 1] *= -0.3; }
    const f = pLife[i] / pMax[i]; pAlpha[i] = f; pSize[i] = pSize0[i] * (0.4 + 0.6 * f);
  }
  pGeo.attributes.position.needsUpdate = true; pGeo.attributes.palpha.needsUpdate = true; pGeo.attributes.psize.needsUpdate = true; pGeo.attributes.pcolor.needsUpdate = true;
}

// ---------------------------------------------------------------- characters (procedural humanoids)
const capGeoCache = new Map();
const capGeo = (r, l) => { const k = r + ':' + l; if (!capGeoCache.has(k)) capGeoCache.set(k, new THREE.CapsuleGeometry(r, l, 4, 10)); return capGeoCache.get(k); };
function makeHumanoid(o) {
  const bodyMat = new THREE.MeshStandardMaterial({ color: o.body, roughness: o.rough ?? 0.45, metalness: o.metal ?? 0.55, emissive: new THREE.Color(0), emissiveIntensity: 1 });
  const accentMat = new THREE.MeshStandardMaterial({ color: 0x050505, emissive: new THREE.Color(o.accent), emissiveIntensity: o.accentK ?? 2.2, roughness: 0.3 });
  const b = o.bulk || 1;
  const mesh = (geo, mat, x, y, z, parent) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; parent.add(m); return m; };
  const root = new THREE.Group(); const body = new THREE.Group(); root.add(body);
  const hips = new THREE.Group(); hips.position.y = 0.95; body.add(hips);
  const spine = new THREE.Group(); hips.add(spine);
  mesh(capGeo(0.24 * b, 0.4), bodyMat, 0, 0.4, 0, spine).scale.set(1, 1, 0.75);
  mesh(new THREE.BoxGeometry(0.42 * b, 0.2, 0.28 * b), bodyMat, 0, 0.02, 0, hips);
  mesh(new THREE.BoxGeometry(0.12 * b, 0.12, 0.04), accentMat, 0, 0.5, 0.19 * b, spine);
  const head = new THREE.Group(); head.position.y = 0.88 + (b - 1) * 0.1; spine.add(head);
  if (o.boxHead) mesh(new THREE.BoxGeometry(0.3, 0.3, 0.3), bodyMat, 0, 0.06, 0, head); else mesh(new THREE.SphereGeometry(0.17, 14, 10), bodyMat, 0, 0.06, 0, head);
  mesh(new THREE.BoxGeometry(o.boxHead ? 0.22 : 0.24, 0.045, 0.05), accentMat, 0, 0.08, o.boxHead ? 0.15 : 0.145, head);
  if (o.horns) { for (const s of [-1, 1]) { const h = mesh(new THREE.ConeGeometry(0.06, 0.4, 6), accentMat, s * 0.14, 0.28, -0.02, head); h.rotation.z = -s * 0.5; } }
  const limb = (x, y, parent, r, l, off) => { const g = new THREE.Group(); g.position.set(x, y, 0); parent.add(g); mesh(capGeo(r, l), bodyMat, 0, off, 0, g); return g; };
  const armL = limb(0.36 * b, 0.68, spine, 0.075 * b, 0.42, -0.3), armR = limb(-0.36 * b, 0.68, spine, 0.075 * b, 0.42, -0.3);
  if (b > 1.15) for (const a of [armL, armR]) { const p = mesh(new THREE.BoxGeometry(0.34 * b, 0.16 * b, 0.34 * b), bodyMat, 0, 0.04, 0, a); p.rotation.z = 0.2; mesh(new THREE.BoxGeometry(0.08, 0.06, 0.36 * b), accentMat, 0, 0.13 * b, 0, a); }
  const legL = limb(0.13 * b, 0, hips, 0.09 * b, 0.52, -0.42), legR = limb(-0.13 * b, 0, hips, 0.09 * b, 0.52, -0.42);
  for (const l of [legL, legR]) mesh(new THREE.BoxGeometry(0.14 * b, 0.08, 0.26 * b), bodyMat, 0, -0.9, 0.05, l);
  const hand = new THREE.Group(); hand.position.y = -0.62; armR.add(hand);
  const tip = new THREE.Object3D(), base = new THREE.Object3D(); hand.add(tip); hand.add(base);
  if (o.weapon === 'blade' || o.weapon === 'spear') {
    const len = o.weapon === 'blade' ? 1.15 : 1.5;
    const bladeMat = new THREE.MeshStandardMaterial({ color: 0x0a0a0a, emissive: new THREE.Color(o.weaponColor), emissiveIntensity: o.weaponK ?? 2.4, roughness: 0.2, metalness: 0.9 });
    mesh(new THREE.BoxGeometry(0.06, 0.08, 0.3), bodyMat, 0, -0.02, 0, hand);
    const bl = mesh(new THREE.BoxGeometry(0.035, len, o.weapon === 'blade' ? 0.11 : 0.05), bladeMat, 0, -0.05 - len / 2, 0, hand);
    if (o.weapon === 'spear') mesh(new THREE.ConeGeometry(0.08, 0.32, 4), bladeMat, 0, -0.05 - len - 0.14, 0, hand).rotation.x = Math.PI;
    tip.position.y = -0.05 - len; base.position.y = -0.2; bl.castShadow = true;
  } else { tip.position.y = -0.1; base.position.y = 0; mesh(new THREE.SphereGeometry(0.12 * b, 10, 8), bodyMat, 0, 0, 0, hand); const h2 = new THREE.Group(); h2.position.y = -0.62; armL.add(h2); mesh(new THREE.SphereGeometry(0.12 * b, 10, 8), bodyMat, 0, 0, 0, h2); }
  root.scale.setScalar(o.scale || 1);
  root.traverse((m) => { if (m.isMesh) m.castShadow = true; });
  return { root, body, hips, spine, head, armL, armR, legL, legR, tip, base, bodyMat, accentMat, flash: 0 };
}
function poseLoco(h, ph, amt, t) {
  const s = Math.sin(ph);
  h.legL.rotation.set(s * 0.95 * amt, 0, 0); h.legR.rotation.set(-s * 0.95 * amt, 0, 0);
  h.armL.rotation.set(-s * 0.7 * amt, 0, 0.12); h.armR.rotation.set(s * 0.7 * amt - 0.25, 0, -0.12);
  h.body.position.y = Math.abs(Math.cos(ph)) * 0.07 * amt + Math.sin(t * 2.2) * 0.012 * (1 - amt);
  h.spine.rotation.set(0.22 * amt + Math.sin(t * 2.2) * 0.02, -s * 0.15 * amt, 0);
  h.hips.rotation.set(0, s * 0.12 * amt, 0); h.head.rotation.set(-0.15 * amt, 0, 0);
  h.body.rotation.set(0, 0, 0); h.body.scale.z = 1;
}
function setFlash(h, k) { h.flash = Math.max(h.flash, k); }
function updateFlash(h, dt) {
  if (h.flash <= 0) return; h.flash = Math.max(0, h.flash - dt * 6);
  h.bodyMat.emissive.setRGB(h.flash * 1.6, h.flash * 1.3, h.flash * 1.1);
}

// ---------------------------------------------------------------- weapon trail (ribbon)
const TRN = 18;
const trTip = new Float32Array(TRN * 3), trBase = new Float32Array(TRN * 3);
const trGeo = new THREE.BufferGeometry();
const trPos = new Float32Array(TRN * 2 * 3), trCol = new Float32Array(TRN * 2 * 3);
trGeo.setAttribute('position', new THREE.BufferAttribute(trPos, 3).setUsage(THREE.DynamicDrawUsage));
trGeo.setAttribute('color', new THREE.BufferAttribute(trCol, 3).setUsage(THREE.DynamicDrawUsage));
{ const idx = []; for (let i = 0; i < TRN - 1; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); } trGeo.setIndex(idx); }
const trail = new THREE.Mesh(trGeo, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
trail.frustumCulled = false; scene.add(trail);
let trailK = 0, trailOn = false, trailHex = COL.jade;
const vA = new THREE.Vector3(), vB = new THREE.Vector3(), vC = new THREE.Vector3(), vD = new THREE.Vector3();
function updateTrail(h, dt) {
  h.tip.getWorldPosition(vA); h.base.getWorldPosition(vB);
  if (trailOn && trailK <= 0.01) for (let i = 0; i < TRN; i++) { trTip.set([vA.x, vA.y, vA.z], i * 3); trBase.set([vB.x, vB.y, vB.z], i * 3); }
  trailK = trailOn ? Math.min(1, trailK + dt * 20) : Math.max(0, trailK - dt * 5);
  trail.visible = trailK > 0.01; if (!trail.visible) return;
  trTip.copyWithin(3, 0, (TRN - 1) * 3); trBase.copyWithin(3, 0, (TRN - 1) * 3);
  trTip[0] = vA.x; trTip[1] = vA.y; trTip[2] = vA.z; trBase[0] = vB.x; trBase[1] = vB.y; trBase[2] = vB.z;
  tmpC.setHex(trailHex);
  for (let i = 0; i < TRN; i++) {
    const j = i * 6, f = (1 - i / (TRN - 1)) * trailK;
    trPos[j] = trTip[i * 3]; trPos[j + 1] = trTip[i * 3 + 1]; trPos[j + 2] = trTip[i * 3 + 2];
    trPos[j + 3] = trBase[i * 3]; trPos[j + 4] = trBase[i * 3 + 1]; trPos[j + 5] = trBase[i * 3 + 2];
    trCol[j] = tmpC.r * f * 2.2; trCol[j + 1] = tmpC.g * f * 2.2; trCol[j + 2] = tmpC.b * f * 2.2;
    trCol[j + 3] = tmpC.r * f * 0.3; trCol[j + 4] = tmpC.g * f * 0.3; trCol[j + 5] = tmpC.b * f * 0.3;
  }
  trGeo.attributes.position.needsUpdate = true; trGeo.attributes.color.needsUpdate = true;
}

// ---------------------------------------------------------------- afterimages, indicators, rings, projectiles, shards
const ghosts = [];
for (let i = 0; i < 6; i++) { const m = new THREE.Mesh(capGeo(0.3, 1.0), new THREE.MeshBasicMaterial({ color: new THREE.Color(COL.jade).multiplyScalar(1.2), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false })); m.visible = false; scene.add(m); ghosts.push({ m, t: 0 }); }
let ghostHead = 0;
function spawnGhost(x, z, yaw) { const g = ghosts[ghostHead]; ghostHead = (ghostHead + 1) % ghosts.length; g.m.position.set(x, 0.95, z); g.m.rotation.set(0.3, yaw, 0); g.t = 0.35; g.m.visible = true; }

const sectorGeoCache = new Map();
function sectorGeo(ang) { const k = ang.toFixed(2); if (!sectorGeoCache.has(k)) sectorGeoCache.set(k, ang >= TAU - 0.01 ? new THREE.CircleGeometry(1, 48) : new THREE.CircleGeometry(1, 32, -Math.PI / 2 - ang / 2, ang)); return sectorGeoCache.get(k); }
const indicators = [];
for (let i = 0; i < 10; i++) {
  const g = new THREE.Group(); g.visible = false; scene.add(g);
  const outer = new THREE.Mesh(sectorGeo(TAU), new THREE.MeshBasicMaterial({ color: new THREE.Color(COL.vermilion).multiplyScalar(1.4), transparent: true, opacity: 0.22, blending: THREE.AdditiveBlending, depthWrite: false }));
  const fill = new THREE.Mesh(sectorGeo(TAU), new THREE.MeshBasicMaterial({ color: new THREE.Color(COL.vermilion).multiplyScalar(2.0), transparent: true, opacity: 0.4, blending: THREE.AdditiveBlending, depthWrite: false }));
  outer.rotation.x = fill.rotation.x = -Math.PI / 2; outer.position.y = 0.04; fill.position.y = 0.05; g.add(outer); g.add(fill);
  indicators.push({ g, outer, fill, t: 0, dur: 1, active: false, owner: null });
}
function showIndicator(owner, x, z, yaw, radius, ang, dur) {
  const ind = indicators.find((d) => !d.active) || indicators[0];
  ind.active = true; ind.owner = owner; ind.t = 0; ind.dur = dur; ind.g.visible = true; ind.g.position.set(x, 0, z); ind.g.rotation.y = yaw; ind.g.scale.setScalar(radius);
  ind.ang = ang; ind.outer.geometry = ind.fill.geometry = sectorGeo(ang); ind.fill.scale.setScalar(0.01); return ind;
}
function clearIndicators(owner) { for (const d of indicators) if (d.active && (!owner || d.owner === owner)) { d.active = false; d.g.visible = false; } }
function updateIndicators(dt) {
  for (const d of indicators) { if (!d.active) continue; d.t += dt; const f = clamp(d.t / d.dur, 0, 1); d.fill.scale.setScalar(Math.max(0.01, f)); d.outer.material.opacity = 0.18 + 0.12 * Math.sin(d.t * 18); if (d.t > d.dur + 0.15) { d.active = false; d.g.visible = false; } }
}

const waves = [];
for (let i = 0; i < 4; i++) { const m = new THREE.Mesh(new THREE.RingGeometry(0.9, 1, 72), new THREE.MeshBasicMaterial({ color: new THREE.Color(COL.vermilion).multiplyScalar(2.4), transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide })); m.rotation.x = -Math.PI / 2; m.position.y = 0.3; m.visible = false; scene.add(m); waves.push({ m, r: 0, x: 0, z: 0, active: false, hit: false, speed: 12, max: 20, dmg: 12 }); }
function spawnWave(x, z, speed, dmg) { const w = waves.find((q) => !q.active) || waves[0]; Object.assign(w, { r: 1, x, z, active: true, hit: false, speed, dmg }); w.m.position.set(x, 0.3, z); w.m.visible = true; }

const projs = [];
const projGeo = new THREE.SphereGeometry(0.38, 12, 8);
for (let i = 0; i < 24; i++) { const m = new THREE.Mesh(projGeo, new THREE.MeshBasicMaterial({ color: new THREE.Color(4, 0.9, 0.35) })); m.visible = false; scene.add(m); projs.push({ m, active: false, vx: 0, vy: 0, vz: 0, life: 0, dmg: 10 }); }
function fireProj(x, y, z, tx, ty, tz, speed, dmg) {
  const p = projs.find((q) => !q.active); if (!p) return; vA.set(tx - x, ty - y, tz - z).normalize().multiplyScalar(speed);
  Object.assign(p, { active: true, vx: vA.x, vy: vA.y, vz: vA.z, life: 4, dmg }); p.m.position.set(x, y, z); p.m.visible = true;
}

const SHN = 90;
const shards = new THREE.InstancedMesh(new THREE.TetrahedronGeometry(0.55), new THREE.MeshBasicMaterial({ color: new THREE.Color(0x9fb0ff).multiplyScalar(2.2), transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }), SHN);
shards.visible = false; shards.frustumCulled = false; scene.add(shards);
const shData = Array.from({ length: SHN }, () => ({ p: new THREE.Vector3(), v: new THREE.Vector3(), r: new THREE.Euler(), w: new THREE.Vector3(), s: 1 }));
let shardT = 0;
const dummy = new THREE.Object3D();
function shatter(cx, cy, cz, R) {
  shards.visible = true; shardT = 2.2;
  for (const s of shData) { vA.set(Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1).normalize(); s.p.set(cx + vA.x * R, cy + vA.y * R, cz + vA.z * R); s.v.copy(vA).multiplyScalar(8 + Math.random() * 14); s.v.y += 4; s.r.set(Math.random() * 6, Math.random() * 6, 0); s.w.set(Math.random() * 10 - 5, Math.random() * 10 - 5, Math.random() * 10 - 5); s.s = 0.6 + Math.random() * 1.4; }
}
function updateShards(dt) {
  if (!shards.visible) return; shardT -= dt; if (shardT <= 0) { shards.visible = false; return; }
  const k = Math.min(1, shardT / 1.2);
  for (let i = 0; i < SHN; i++) { const s = shData[i]; s.v.y -= 14 * dt; s.v.multiplyScalar(1 - 0.8 * dt); s.p.addScaledVector(s.v, dt); if (s.p.y < 0.2) { s.p.y = 0.2; s.v.y *= -0.3; } s.r.x += s.w.x * dt; s.r.y += s.w.y * dt; dummy.position.copy(s.p); dummy.rotation.copy(s.r); dummy.scale.setScalar(s.s * k); dummy.updateMatrix(); shards.setMatrixAt(i, dummy.matrix); }
  shards.instanceMatrix.needsUpdate = true;
}

// ---------------------------------------------------------------- shield
const shieldMat = new THREE.ShaderMaterial({
  uniforms: { uColor: { value: new THREE.Color(0x7f8cff) }, uTime: { value: 0 }, uPulse: { value: 0 }, uOpacity: { value: 1 }, uCrack: { value: 0 } },
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  vertexShader: `varying vec3 vN; varying vec3 vV; varying vec3 vP; void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); vP = position; gl_Position = projectionMatrix * mv; }`,
  fragmentShader: `uniform vec3 uColor; uniform float uTime; uniform float uPulse; uniform float uOpacity; uniform float uCrack; varying vec3 vN; varying vec3 vV; varying vec3 vP;
    void main(){ float f = pow(1.0 - abs(dot(vN, vV)), 2.4); float band = smoothstep(0.92, 1.0, sin(vP.y * 9.0 - uTime * 2.5) * 0.5 + 0.5);
      float hex = smoothstep(0.95, 1.0, abs(sin(atan(vP.z, vP.x) * 12.0 + vP.y * 3.0))); float a = (f * 1.1 + 0.05 + band * 0.25 + hex * 0.12 + uPulse * 0.6) * uOpacity;
      float n = sin(vP.x * 9.1 + sin(vP.y * 6.3) * 2.0) + sin(vP.y * 8.7 + sin(vP.z * 5.9) * 2.0) + sin(vP.z * 7.7 + sin(vP.x * 6.1) * 2.0);
      float crack = (1.0 - smoothstep(0.0, 0.07 + 0.05 * uCrack, abs(n))) * step(0.01, uCrack) * step(-0.2, vP.y * 0.5 + uCrack * 1.6 - 0.9);
      vec3 col = uColor * a * 1.5 + vec3(1.6, 0.5, 0.25) * crack * uCrack * 2.2 * uOpacity;
      gl_FragColor = vec4(col, 1.0); }`,
});
const shield = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 3), shieldMat); shield.visible = false; scene.add(shield);
const SHIELD_R = 5.4;
const glyphRings = [];
for (let i = 0; i < 8; i++) { const m = new THREE.Mesh(new THREE.TorusGeometry(SHIELD_R + 0.15, 0.06, 6, 80), glowMat(COL.jade, 2.6)); m.visible = false; scene.add(m); glyphRings.push({ m, tilt: 0, spin: 0, born: 0 }); }

// ---------------------------------------------------------------- rune sigils (physical runes in the arena: strike one to cast it)
function rrect(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }
function keycap(g, x, y, w, h, text, fs) {
  rrect(g, x, y + 6, w, h, 14); g.fillStyle = '#0d3b2e'; g.fill();
  rrect(g, x, y, w, h, 14); g.fillStyle = '#16182c'; g.fill(); g.lineWidth = 5; g.strokeStyle = '#2fe6a8'; g.stroke();
  g.fillStyle = '#eafff6'; g.font = `bold ${fs}px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, x + w / 2, y + h / 2 + 2);
}
function sigilTexture(icon, keyNum, label) {
  const c = document.createElement('canvas'); c.width = 256; c.height = 320; const g = c.getContext('2d');
  const grd = g.createRadialGradient(128, 120, 10, 128, 120, 118); grd.addColorStop(0, 'rgba(255,220,150,0.55)'); grd.addColorStop(0.6, 'rgba(232,176,74,0.18)'); grd.addColorStop(1, 'rgba(232,176,74,0)');
  g.fillStyle = grd; g.fillRect(0, 0, 256, 256);
  g.lineWidth = 6; g.strokeStyle = 'rgba(255,230,180,0.9)'; g.beginPath(); g.arc(128, 120, 96, 0, TAU); g.stroke();
  g.font = '110px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(icon, 128, 124);
  keycap(g, 12, 8, 64, 64, String(keyNum), 40);
  g.font = 'bold 34px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif'; g.fillStyle = '#fff4dc'; g.shadowColor = '#000'; g.shadowBlur = 8; g.fillText(label, 128, 285);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
const sigils = [];
const crystalGeo = new THREE.OctahedronGeometry(0.5), sigilRingGeo = new THREE.RingGeometry(1.0, 1.18, 48), beamGeo = new THREE.CylinderGeometry(0.07, 0.07, 1, 6, 1, true), sigilBaseGeo = new THREE.CylinderGeometry(0.45, 0.75, 1.0, 8);
const UP = new THREE.Vector3(0, 1, 0);
function clearSigils() { for (const s of sigils) { scene.remove(s.g); scene.remove(s.beam); s.sprite.material.map.dispose(); s.sprite.material.dispose(); } sigils.length = 0; }
function buildSigils(phase) {
  clearSigils(); const runes = BOSSES[phase].runes; const n = runes.length;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * TAU + Math.PI / n + Math.PI; const x = Math.sin(a) * 14, z = Math.cos(a) * 14 - 1;
    const g = new THREE.Group(); g.position.set(x, 0, z); scene.add(g);
    const base = new THREE.Mesh(sigilBaseGeo, pillarMat); base.position.y = 0.5; base.castShadow = true; g.add(base);
    const crystalMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(COL.brass) }); const crystal = new THREE.Mesh(crystalGeo, crystalMat); crystal.position.y = 1.6; g.add(crystal);
    const ringMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(COL.brass), transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false }); const ring = new THREE.Mesh(sigilRingGeo, ringMat); ring.rotation.x = -Math.PI / 2; ring.position.y = 0.05; g.add(ring);
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: sigilTexture(runes[i].icon, i + 1, runes[i].label), transparent: true, depthWrite: false })); sprite.scale.set(2.0, 2.5, 1); sprite.position.y = 3.3; g.add(sprite);
    const beam = new THREE.Mesh(beamGeo, new THREE.MeshBasicMaterial({ color: new THREE.Color(COL.jade).multiplyScalar(3), transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false })); beam.visible = false; scene.add(beam);
    sigils.push({ id: runes[i].id, g, crystal, crystalMat, ring, ringMat, sprite, beam, x, z, locked: false, flash: 0, ping: 0 });
  }
}
function updateSigils(dt) {
  const rewinding = G && G.rewind > 0;
  for (const s of sigils) {
    s.flash = Math.max(0, s.flash - dt * 2.5); s.ping = Math.max(0, s.ping - dt * 3);
    const hinted = G && G.hint === s.id && !s.locked && !rewinding;
    let hex = COL.brass, k = 1.3;
    if (s.locked) { hex = COL.jade; k = 2.6; } else if (hinted) { k = 2.2 + 2.0 * Math.sin(realTime * 9); }
    if (rewinding) k = 0.35;
    if (s.flash > 0) { hex = COL.vermilion; k = 1.5 + s.flash * 3; }
    s.crystalMat.color.setHex(hex).multiplyScalar(Math.max(0.2, k)); s.ringMat.color.setHex(hex).multiplyScalar(Math.max(0.2, k * 0.8));
    s.crystal.rotation.y += dt * (s.locked ? 3 : 1.2); s.crystal.position.y = 1.6 + Math.sin(realTime * 2 + s.x) * 0.12;
    const sc = 1 + s.ping * 0.5 + (hinted ? 0.12 * Math.sin(realTime * 9) + 0.12 : 0); s.sprite.scale.set(2.0 * sc, 2.5 * sc, 1);
    s.ring.scale.setScalar(hinted ? 1.2 + 0.25 * Math.sin(realTime * 9) : 1);
    const sm = s.sprite.material.color; if (rewinding) sm.setScalar(0.35); else if (s.locked) sm.setRGB(0.6, 1.3, 1.0); else sm.setScalar(hinted ? 1.4 : 1);
    if (s.locked && boss && shield.visible) {
      s.beam.visible = true; vA.set(s.x, 1.6, s.z); vB.copy(shield.position); vC.subVectors(vB, vA); const L = vC.length() - SHIELD_R * 0.9;
      vC.normalize(); s.beam.position.copy(vA).addScaledVector(vC, L / 2); s.beam.quaternion.setFromUnitVectors(UP, vC); s.beam.scale.set(1 + Math.sin(realTime * 20) * 0.3, L, 1 + Math.sin(realTime * 20) * 0.3);
      if (Math.random() < 0.3) { const f = Math.random(); emit(vA.x + vC.x * L * f, vA.y + vC.y * L * f, vA.z + vC.z * L * f, 0, 0.3, 0, 0.3, 0.25, COL.jade, 2); }
    } else s.beam.visible = false;
  }
}

// ---------------------------------------------------------------- in-world input prompts (key-cap billboards)
function promptTexture(kind) {
  const c = document.createElement('canvas'); c.width = 256; c.height = 192; const g = c.getContext('2d');
  if (kind === 'wasd') { keycap(g, 96, 8, 64, 64, 'W', 36); keycap(g, 26, 88, 64, 64, 'A', 36); keycap(g, 96, 88, 64, 64, 'S', 36); keycap(g, 166, 88, 64, 64, 'D', 36); }
  else if (kind === 'space') { keycap(g, 18, 50, 220, 74, 'SPACE', 40); }
  else if (kind === 'lmb') {
    rrect(g, 70, 14, 96, 150, 46); g.fillStyle = '#16182c'; g.fill(); g.lineWidth = 6; g.strokeStyle = '#eafff6'; g.stroke();
    g.save(); rrect(g, 70, 14, 96, 150, 46); g.clip(); g.fillStyle = '#2fe6a8'; g.fillRect(70, 14, 48, 64); g.restore();
    g.beginPath(); g.moveTo(118, 14); g.lineTo(118, 78); g.moveTo(70, 78); g.lineTo(166, 78); g.strokeStyle = '#eafff6'; g.lineWidth = 4; g.stroke();
    keycap(g, 184, 100, 60, 60, 'J', 34);
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
const prompts = {};
for (const k of ['wasd', 'space', 'lmb', 'lmbSigil']) {
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: promptTexture(k === 'lmbSigil' ? 'lmb' : k), transparent: true, depthTest: false, depthWrite: false }));
  sp.renderOrder = 999; sp.scale.set(1.3, 0.975, 1); sp.visible = false; scene.add(sp); prompts[k] = { sp, count: 0, need: k === 'wasd' ? 6 : k === 'lmb' ? 4 : 2, done: false, a: 0 };
}
function inDanger() {
  for (const d of indicators) {
    if (!d.active || d.owner === player) continue; const dx = player.pos.x - d.g.position.x, dz = player.pos.z - d.g.position.z; const r = d.g.scale.x;
    if (Math.hypot(dx, dz) > r + 0.4) continue; if (d.ang >= TAU - 0.01 || Math.abs(angDiff(d.g.rotation.y, Math.atan2(dx, dz))) < d.ang / 2 + 0.15) return true;
  }
  return false;
}
function promptDone(k, n = 1) { const p = prompts[k]; if (p.done) return; p.count += n; if (p.count >= p.need) p.done = true; }
function updatePrompts(rdt) {
  const live = playing() && !player.dead && !paused;
  const show = (k, on, x, y, z) => { const p = prompts[k]; const want = live && on && !p.done; p.a = clamp(p.a + (want ? rdt * 5 : -rdt * 5), 0, 1); p.sp.visible = p.a > 0.01; if (want) p.sp.position.set(x, y + Math.sin(realTime * 4) * 0.08, z); p.sp.material.opacity = p.a; };
  // WASD at the player's feet, slightly towards the camera
  show('wasd', flow === 'wave', player.pos.x - Math.sin(camYaw) * 1.2, 0.6, player.pos.z - Math.cos(camYaw) * 1.2);
  show('space', inDanger(), player.pos.x, 2.6, player.pos.z);
  let tgt = null, td = 5.5; for (const e of enemies) if (e.alive) { const d = Math.hypot(e.pos.x - player.pos.x, e.pos.z - player.pos.z); if (d < td) { td = d; tgt = e; } }
  show('lmb', !!tgt, tgt ? tgt.pos.x : 0, 3.0, tgt ? tgt.pos.z : 0);
  const hs = flow === 'boss' && G.rewind <= 0 ? sigils.find((s) => s.id === G.hint && !s.locked) : null;
  show('lmbSigil', !!hs, hs ? hs.x : 0, 5.4, hs ? hs.z : 0);
}

// ---------------------------------------------------------------- audio / hud
const audio = createAudio();
const handlers = {
  onStart: () => startRun(), onRestart: () => startRun(), onResume: () => resume(),
  onToggleMute: () => audio.setMuted(!audio.muted), onRune: (id) => tryRune(id),
};
const hud = createHUD(document.getElementById('hud-root'), handlers);

// ---------------------------------------------------------------- game state
const player = { h: makeHumanoid({ body: 0x2a3050, accent: COL.jade, weapon: 'blade', weaponColor: COL.jade, weaponK: 2.6, scale: 1 }), pos: new THREE.Vector3(), vel: new THREE.Vector3(), yaw: Math.PI, hp: 100, hpMax: 100, st: 100, stMax: 100, stDelay: 0, state: 'move', t: 0, combo: 0, queued: null, hitDone: false, inv: 0, ph: 0, speed: 0, hurtT: 0, lastStep: 0, ghostT: 0, dead: false, deadT: 0 };
scene.add(player.h.root);
const LIGHT = [
  { dur: 0.38, hit: 0.15, dmg: 16, range: 2.8, arc: 2.0, lunge: 6, kind: 'R' },
  { dur: 0.38, hit: 0.15, dmg: 18, range: 2.8, arc: 2.0, lunge: 6, kind: 'L' },
  { dur: 0.55, hit: 0.24, dmg: 30, range: 3.1, arc: 1.5, lunge: 8, kind: 'O', heavy: true },
];
const HEAVY = { dur: 0.85, hit: 0.45, dmg: 46, range: 3.4, arc: 2.8, lunge: 9, kind: 'H', heavy: true, stagger: true };

let enemies = [];
let boss = null;
let G = null; // per-run state
let flow = 'title';
let paused = false;
let runToken = 0;
let timeScale = 1, slowT = 0, hitstop = 0, shake = 0, fovKick = 0, bloomKick = 0;
let gameTime = 0, realTime = 0;
let cine = null;
const timers = [];
const wait = (s) => new Promise((res) => timers.push({ t: s, res }));

function spawnGrunt(x, z, slow) { const g = makeGrunt(x, z); g.slow = !!slow; enemies.push(g); burst(x, 1, z, 30, 6, COL.vermilion, 0.7, 0.25, 2, -2); return g; }
function makeGrunt(x, z) {
  const h = makeHumanoid({ body: 0x3a2e3c, accent: COL.vermilion, weapon: 'spear', weaponColor: COL.vermilion, weaponK: 1.8, boxHead: true, scale: 1.08, rough: 0.8, metal: 0.2 });
  h.root.position.set(x, 0, z); scene.add(h.root);
  return { kind: 'grunt', h, pos: h.root.position, vel: new THREE.Vector3(), yaw: 0, hp: 60, hpMax: 60, radius: 0.55, state: 'spawn', t: 0, ph: Math.random() * 6, cd: 1 + Math.random(), hitDone: false, ind: null, hurt: 0, alive: true, deadT: 0 };
}
const BOSS_COL = [0xff3b1f, 0xff2a6a, 0xff8a1a];
function makeBoss() {
  const h = makeHumanoid({ body: 0x1a1628, accent: BOSS_COL[0], weapon: 'none', bulk: 1.6, horns: true, scale: 4.4, rough: 0.35, metal: 0.7, accentK: 3 });
  h.root.position.set(0, -12, -9); scene.add(h.root);
  const coreM = new THREE.Mesh(new THREE.IcosahedronGeometry(0.2, 1), new THREE.MeshBasicMaterial({ color: new THREE.Color(5, 1.6, 0.5) })); coreM.position.set(0, 0.45, 0.26); coreM.visible = false; h.spine.add(coreM);
  const coreHalo = new THREE.Mesh(new THREE.SphereGeometry(0.34, 12, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(2, 0.5, 0.15), transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false })); coreM.add(coreHalo); h.core = coreM;
  return { kind: 'boss', h, pos: h.root.position, vel: new THREE.Vector3(), yaw: 0, hp: 240, hpMax: 240, radius: 2.1, state: 'idle', t: 0, ph: 0, cd: 2, atk: null, hitDone: false, ind: null, hurt: 0, alive: true, shielded: true, phase: 0, volleyN: 0, volleyT: 0, stagger: 0 };
}

function resetWorld() {
  for (const e of enemies) scene.remove(e.h.root); enemies = [];
  if (boss) { scene.remove(boss.h.root); boss = null; }
  clearIndicators(); for (const w of waves) { w.active = false; w.m.visible = false; } for (const p of projs) { p.active = false; p.m.visible = false; }
  for (const g of glyphRings) g.m.visible = false; shield.visible = false; shards.visible = false; clearSigils();
  Object.assign(player, { hp: 100, st: 100, state: 'move', t: 0, combo: 0, queued: null, inv: 0, dead: false, deadT: 0, speed: 0, yaw: Math.PI, hurtT: 0 });
  player.pos.set(0, 0, 17); player.vel.set(0, 0, 0); player.h.root.position.copy(player.pos); player.h.root.rotation.set(0, Math.PI, 0);
  camYaw = Math.PI; camPitch = 0.28;
  timeScale = 1; slowT = 0; hitstop = 0; shake = 0; timers.length = 0; cine = null;
  G = { start: 0, timeSec: 0, dmgTaken: 0, hints: 0, breaks: 0, hitScore: 0, combo: 0, comboT: 0, phase: 0, task: null, solution: null, seq: [], runeCd: 0, lastProgress: 0, hintFor: -1, hint: null, sentToastFor: -1, shieldTip: false, rewind: 0, crack: 0, waveStage: 0, hintDelay: 5 };
}

// ---------------------------------------------------------------- input
const keys = new Set();
const pressed = new Set();
let mouseDX = 0, mouseDY = 0;
let camYaw = Math.PI, camPitch = 0.28;
const playing = () => flow === 'wave' || flow === 'waveDone' || flow === 'boss' || flow === 'vuln' || flow === 'breaking' || flow === 'phaseDown' || flow === 'finisher';
addEventListener('keydown', (e) => {
  if (e.repeat && !/Arrow|Key[QE]/.test(e.code)) return;
  keys.add(e.code); pressed.add(e.code);
  if (flow === 'title' && (e.code === 'Enter' || e.code === 'NumpadEnter')) startRun();
  else if (flow === 'result' && e.code === 'Enter') startRun();
  if (e.code === 'Escape') { if (paused) resume(); else if (playing() || flow === 'intro' || flow === 'bossIntro') pause(); }
  if (e.code === 'KeyM') audio.setMuted(!audio.muted);
  if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
});
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => keys.clear());
const uiTarget = (t) => t && t.closest && t.closest('button, a, input, select, [data-ui]');
addEventListener('mousedown', (e) => {
  if (uiTarget(e.target) || paused) return;
  if (flow === 'title') return;
  if (playing() && document.pointerLockElement !== canvas && e.target === canvas) { lockPointer(); }
  if (e.button === 0) pressed.add('Mouse0'); if (e.button === 2) pressed.add('Mouse2');
});
addEventListener('contextmenu', (e) => { if (!uiTarget(e.target)) e.preventDefault(); });
addEventListener('mousemove', (e) => { if (document.pointerLockElement === canvas) { mouseDX += e.movementX; mouseDY += e.movementY; } });
document.addEventListener('pointerlockchange', () => { if (document.pointerLockElement !== canvas && playing() && !paused) pause(); });
document.addEventListener('visibilitychange', () => { if (document.hidden && (playing() || flow === 'intro' || flow === 'bossIntro') && !paused) pause(); });
function lockPointer() { try { const r = canvas.requestPointerLock(); if (r && r.catch) r.catch(() => {}); } catch (e) { /* ignore */ } }
function pause() { if (paused) return; paused = true; keys.clear(); hud.showPause(); if (document.pointerLockElement) document.exitPointerLock(); }
function resume() { if (!paused) return; paused = false; hud.hideOverlays(); last = performance.now(); lockPointer(); }

// ---------------------------------------------------------------- flow
function best() { try { return +localStorage.getItem('breaker.best') || 0; } catch (e) { return 0; } }
async function startRun() {
  const tok = ++runToken; paused = false;
  audio.unlock(); audio.sfx('uiSelect'); hud.hideOverlays();
  resetWorld(); G.start = gameTime; flow = 'intro';
  hud.setPlayer({ hp: player.hp, hpMax: player.hpMax, stamina: player.st, staminaMax: player.stMax }); hud.setBoss(null); hud.setRunes(null); hud.setScore(0); hud.setCombo(0);
  audio.music('combat'); hud.letterbox(true); hud.setObjective('');
  cine = { t: 0, dur: 3.6, fn: introCine };
  await wait(AUTOTEST ? 0.5 : 3.6); if (tok !== runToken) return;
  cine = null; hud.letterbox(false); flow = 'wave';
  if (!AUTOTEST) lockPointer();
  spawnGrunt(0, 7, true); G.waveStage = 1;
  hud.setObjective('击败哨兵');
}
async function startBossPhase(i) {
  const tok = runToken; flow = 'bossIntro'; G.phase = i; const B = BOSSES[i];
  if (!boss) { boss = makeBoss(); }
  Object.assign(boss, { phase: i, hp: boss.hpMax, shielded: true, state: i === 0 ? 'rise' : 'idle', t: 0, cd: 1.6, atk: null, stagger: 0, alive: true });
  const col = BOSS_COL[i]; boss.h.accentMat.emissive.setHex(col); shieldMat.uniforms.uColor.value.setHex([0x7f8cff, 0xa07cff, 0x6fb4ff][i]);
  shield.visible = true; shieldMat.uniforms.uOpacity.value = 0;
  G.seq = []; G.hint = null; G.hintFor = -1; G.sentToastFor = -1; G.rewind = 0; G.crack = 0; shieldMat.uniforms.uCrack.value = 0; G.hintDelay = i === 0 ? 0 : 5; for (const g of glyphRings) g.m.visible = false;
  const tk = makeBossTask(B); G.task = tk.task; G.solution = tk.solution; buildSigils(i);
  hud.letterbox(true); hud.setRunes(null); audio.music('boss'); audio.sfx('bossRoar');
  cine = { t: 0, dur: 3.2, fn: bossCine }; shake = Math.max(shake, 0.4);
  const intro = hud.bossIntro({ name: B.name, subtitle: B.subtitle });
  await Promise.all([AUTOTEST ? null : intro, wait(AUTOTEST ? 0.6 : 3.0)]); if (tok !== runToken) return;
  cine = null; hud.letterbox(false); flow = 'boss'; boss.state = 'idle'; boss.pos.y = 0; G.lastProgress = gameTime;
  pushBoss(); pushRunes();
  hud.setObjective('击破符印');
}
function runeActions() { return BOSSES[G.phase].runes.map((r, i) => ({ id: r.id, key: String(i + 1), label: r.label, icon: r.icon })); }
function labelOf(id) { const r = BOSSES[G.phase].runes.find((q) => q.id === id); return r ? r.label : id; }
function pushRunes() { const B = BOSSES[G.phase]; hud.setRunes({ title: B.name + ' · 不变量护盾', rule: B.rule, actions: runeActions(), sequence: G.seq.map((id) => ({ id, label: labelOf(id), ok: true })), hint: G.hint }); }
function pushBoss() { if (!boss) return hud.setBoss(null); const B = BOSSES[G.phase]; hud.setBoss({ name: B.name, subtitle: B.subtitle, hp: Math.max(0, Math.round(boss.hp)), hpMax: boss.hpMax, shielded: boss.shielded, shieldLabel: boss.shielded ? '不变量护盾 · 需符文破解' : '护盾已破 · 可以造成伤害' }); }
const isPrefix = (a, b) => a.length <= b.length && a.every((x, i) => x === b[i]);

function tryRune(id, sig) {
  if (flow !== 'boss' || paused || !boss || !boss.shielded || G.runeCd > 0 || G.rewind > 0) return;
  G.runeCd = 0.35;
  if (!sig) sig = sigils.find((s) => s.id === id);
  if (sig && sig.locked && G.seq.includes(id)) { sig.ping = 1; }
  const r = castRune(G.task, G.seq, id);
  const cy = boss.pos.y + 4;
  if (!r.ok) {
    audio.sfx('runeFail'); hurtPlayer(6, null, true);
    hud.toast('✕ ' + String(r.note || '回滚').slice(0, 20), 'bad');
    const fx = sig ? sig.x : boss.pos.x, fz = sig ? sig.z : boss.pos.z;
    if (sig) { sig.flash = 1; burst(sig.x, 1.6, sig.z, 30, 7, COL.vermilion, 0.5, 0.22, 2.5, -6); }
    vA.set(player.pos.x - fx, 0, player.pos.z - fz); if (vA.lengthSq() < 0.01) vA.set(0, 0, 1); vA.normalize(); player.vel.addScaledVector(vA, 10);
    if (player.state !== 'dodge') { player.state = 'hurt'; player.t = 0; }
    shieldMat.uniforms.uPulse.value = 0.6; shake = Math.max(shake, 0.3);
    return;
  }
  G.seq.push(id); G.lastProgress = gameTime; G.hint = null;
  audio.sfx('rune', { pitch: 1 + G.seq.length * 0.08 });
  if (sig) { sig.locked = true; sig.ping = 1; burst(sig.x, 1.6, sig.z, 30, 6, COL.jade, 0.6, 0.22, 2.5, 0, 0.5); }
  const ring = glyphRings[(G.seq.length - 1) % glyphRings.length]; ring.m.visible = true; ring.tilt = (Math.random() - 0.5) * 1.4; ring.spin = (Math.random() < 0.5 ? -1 : 1) * (0.6 + Math.random()); ring.born = realTime;
  burst(boss.pos.x, cy, boss.pos.z, 40, 9, COL.jade, 0.7, 0.22, 2.5, 0, 0);
  shieldMat.uniforms.uPulse.value = 1; shake = Math.max(shake, 0.2);
  G.crack = Math.min(0.92, G.seq.length / G.solution.length);
  if (r.broken) { breakShield(); return; }
  if (G.crack > 0.3) audio.sfx('shieldCrack', { volume: 0.5 });
  pushRunes();
  if (!isPrefix(G.seq, G.solution) || G.seq.length >= 8) startRewind(1.0);
}
function startRewind(delay) {
  if (G.rewind > 0) return; G.rewind = 0.901 + delay;
}
function updateRewind(rdt) {
  if (!G || G.rewind <= 0) return;
  const before = G.rewind; G.rewind -= rdt;
  if (before > 0.9 && G.rewind <= 0.9) { // rewind begins: everything dims, energy flows back out of the shield
    audio.sfx('runeFail', { pitch: 0.6, volume: 0.6 }); shieldMat.uniforms.uPulse.value = 0.8;
    for (const s of sigils) if (s.locked) for (let i = 0; i < 24; i++) { vA.set(s.x - shield.position.x, 1.6 - shield.position.y, s.z - shield.position.z); const f = 0.8 + Math.random() * 0.6; emit(shield.position.x, shield.position.y, shield.position.z, vA.x * f, vA.y * f + 1, vA.z * f, 1.0, 0.3, 0x9fb0ff, 1.8, 0, 0); }
  }
  if (G.rewind <= 0.9) { G.crack = 0; for (const g of glyphRings) if (g.m.visible) g.m.scale.setScalar(Math.max(0.05, G.rewind / 0.9)); }
  if (G.rewind <= 0) {
    G.rewind = 0; G.seq = []; G.hint = null; G.hintFor = -1; G.lastProgress = gameTime;
    for (const s of sigils) s.locked = false; for (const g of glyphRings) { g.m.visible = false; g.m.scale.setScalar(1); }
    pushRunes(); hud.toast('↺', 'info'); audio.sfx('uiMove');
  }
}
function resetRunes() { if (flow !== 'boss' || !G.seq.length) return; startRewind(0); }
function updateHint() {
  if (flow !== 'boss' || !boss || !boss.shielded || G.rewind > 0) return;
  if (gameTime - G.lastProgress < G.hintDelay) return;
  if (isPrefix(G.seq, G.solution) && G.hintFor !== G.seq.length) {
    G.hintFor = G.seq.length; if (G.hintDelay > 0) G.hints++; G.hint = G.solution[G.seq.length]; pushRunes();
  }
}
async function breakShield() {
  const tok = runToken; flow = 'breaking'; boss.shielded = false; G.breaks++;
  hud.setRunes(null); clearIndicators(boss); boss.atk = null; boss.state = 'stagger'; boss.stagger = 3.2; boss.t = 0;
  timeScale = 0.2; slowT = 1.2; bloomKick = 2.2; shake = 0.9; fovKick = 8;
  shatter(boss.pos.x, boss.pos.y + 4, boss.pos.z, SHIELD_R); shield.visible = false; G.crack = 0; shieldMat.uniforms.uCrack.value = 0; for (const s of sigils) burst(s.x, 1.6, s.z, 20, 6, COL.jade, 0.6, 0.2, 2.5); clearSigils(); for (const g of glyphRings) g.m.visible = false;
  burst(boss.pos.x, boss.pos.y + 4, boss.pos.z, 160, 22, COL.vermilion, 1.2, 0.35, 3, -3, 0.1);
  burst(boss.pos.x, boss.pos.y + 4, boss.pos.z, 80, 16, COL.brass, 1.4, 0.25, 3, -5, 0.2);
  hud.flash('#ff3b1f', 420); audio.sfx('shieldCrack'); audio.sfx('breakBoom'); audio.music('vulnerable');
  hud.toast('破！', 'good');
  G.hitScore += 1500; hud.setScore(liveScore());
  cine = { t: 0, dur: 1.7, fn: breakCine }; pushBoss();
  await wait(1.7); if (tok !== runToken) return;
  cine = null; if (flow === 'breaking') flow = 'vuln';
  hud.setObjective('攻击核心');
}
async function bossDefeated() {
  if (flow !== 'vuln' && flow !== 'breaking') return;
  const tok = runToken; clearIndicators(boss); boss.atk = null;
  if (G.phase < BOSSES.length - 1) {
    flow = 'phaseDown'; boss.state = 'kneel'; boss.t = 0; timeScale = 0.35; slowT = 0.8; shake = 0.6; hud.flash('#e8b04a', 250); audio.sfx('enemyDie'); audio.sfx('bossRoar', { pitch: 0.7 });
    burst(boss.pos.x, 4, boss.pos.z, 80, 14, COL.brass, 1, 0.3, 2.5, -4);
    hud.setObjective('');
    await wait(2.2); if (tok !== runToken) return;
    startBossPhase(G.phase + 1);
  } else {
    flow = 'finisher'; boss.state = 'dying'; boss.t = 0; boss.alive = false; timeScale = 0.15; slowT = 1.6; bloomKick = 1.6; shake = 1; hud.flash('#e8b04a', 600);
    audio.sfx('enemyDie'); audio.sfx('breakBoom', { pitch: 0.8 }); audio.music('victory');
    burst(boss.pos.x, 5, boss.pos.z, 200, 20, COL.brass, 1.6, 0.35, 3, -4); hud.setBoss(null);
    cine = { t: 0, dur: 2.4, fn: breakCine };
    await wait(2.6); if (tok !== runToken) return; cine = null; audio.sfx('victory');
    await wait(1.4); if (tok !== runToken) return; endRun(true);
  }
}
function liveScore() { return Math.max(0, Math.round(G.hitScore)); }
function endRun(win) {
  flow = 'result'; if (document.pointerLockElement) document.exitPointerLock();
  const timeSec = Math.round(gameTime - G.start);
  const score = Math.max(0, Math.round(G.hitScore + G.breaks * 2000 + (win ? 5000 : 0) - timeSec * 5 - G.dmgTaken * 8 - G.hints * 300));
  const rank = !win ? 'C' : score >= 10000 ? 'S' : score >= 8000 ? 'A' : score >= 5500 ? 'B' : 'C';
  let b = best(); if (score > b) { b = score; try { localStorage.setItem('breaker.best', String(score)); } catch (e) { /* ignore */ } }
  hud.setRunes(null); hud.setBoss(null); hud.letterbox(false);
  hud.showResult({ win, score, timeSec, breaks: G.breaks, best: b, rank });
  if (AUTOTEST) document.title = `AT:RESULT win=${win} score=${score} breaks=${G.breaks} t=${timeSec}`;
}

// ---------------------------------------------------------------- cinematics
const camPos = new THREE.Vector3(0, 8, 32), camLook = new THREE.Vector3(0, 2, 0), lookTmp = new THREE.Vector3();
function introCine(t) {
  const u = ease(t);
  camPos.set(lerp(9, Math.sin(camYaw + Math.PI) * 6, u), lerp(11, 3.4, u), lerp(-16, player.pos.z - Math.cos(camYaw) * 6.2, u));
  camLook.set(lerp(0, player.pos.x, u), lerp(9, 1.7, u), lerp(-33, player.pos.z, u));
}
function bossCine(t) {
  const fx = player.pos.x - boss.pos.x, fz = player.pos.z - boss.pos.z; const base = Math.atan2(fx, fz);
  const a = base + lerp(-0.9, 0.7, ease(t)); const r = lerp(16, 12, ease(t));
  camPos.set(boss.pos.x + Math.sin(a) * r, lerp(1.2, 3.5, t), boss.pos.z + Math.cos(a) * r);
  camLook.set(boss.pos.x, Math.max(2, boss.pos.y + 5.5), boss.pos.z);
}
function breakCine(t) {
  const fx = camPos.x - boss.pos.x, fz = camPos.z - boss.pos.z; if (t < 0.02) cine.a0 = Math.atan2(fx, fz);
  const a = cine.a0 + ease(t) * 1.1; const r = lerp(13, 9.5, easeOut(t));
  camPos.set(boss.pos.x + Math.sin(a) * r, lerp(3.5, 5, t), boss.pos.z + Math.cos(a) * r);
  camLook.set(boss.pos.x, 4.2, boss.pos.z);
}

// ---------------------------------------------------------------- combat helpers
function project(x, y, z) { vD.set(x, y, z).project(camera); return [(vD.x + 1) * 0.5 * innerWidth, (1 - vD.y) * 0.5 * innerHeight]; }
function hurtPlayer(dmg, from, rune) {
  if (player.dead || (!rune && player.inv > 0)) return false;
  if (AUTOTEST) dmg = 0;
  player.hp = Math.max(0, player.hp - dmg); G.dmgTaken += dmg; G.combo = 0; hud.setCombo(0);
  setFlash(player.h, 1); shake = Math.max(shake, rune ? 0.25 : 0.45); hitstop = Math.max(hitstop, rune ? 0.03 : 0.07);
  audio.sfx('hurt');
  const [sx, sy] = project(player.pos.x, 2, player.pos.z); if (dmg > 0) hud.damageNumber(sx, sy, dmg, 'hurt');
  burst(player.pos.x, 1.2, player.pos.z, 14, 5, COL.vermilion, 0.4, 0.15, 2);
  if (from && !rune) { vA.set(player.pos.x - from.x, 0, player.pos.z - from.z).normalize(); player.vel.addScaledVector(vA, 9); if (player.state !== 'dodge') { player.state = 'hurt'; player.t = 0; trailOn = false; } }
  player.hurtT = 0.3;
  if (player.hp <= 0) playerDie();
  return true;
}
async function playerDie() {
  const tok = runToken; player.dead = true; player.state = 'dead'; player.deadT = 0; flow = 'dead'; trailOn = false;
  timeScale = 0.3; slowT = 1.0; audio.sfx('defeat'); audio.music('defeat'); hud.setRunes(null); clearIndicators();
  await wait(2.6); if (tok !== runToken) return; endRun(false);
}
function hitEnemy(e, atk) {
  const isBoss = e.kind === 'boss';
  if (isBoss && !(flow === 'boss' || flow === 'vuln' || flow === 'breaking')) return;
  const hy = isBoss ? 4 : 1.2;
  vA.set(e.pos.x - player.pos.x, 0, e.pos.z - player.pos.z).normalize();
  if (isBoss && e.shielded) {
    const sx = e.pos.x - vA.x * SHIELD_R * 0.95, sz = e.pos.z - vA.z * SHIELD_R * 0.95;
    for (let i = 0; i < 16; i++) emit(sx, 1.4, sz, -vA.x * 7 + (Math.random() - 0.5) * 6, Math.random() * 6, -vA.z * 7 + (Math.random() - 0.5) * 6, 0.35, 0.14, 0xbfc8ff, 3, -10, 1);
    shieldMat.uniforms.uPulse.value = 0.5; hitstop = Math.max(hitstop, 0.05); shake = Math.max(shake, 0.2);
    audio.sfx('hit', { pitch: 1.7, volume: 0.6 }); player.vel.addScaledVector(vA, -5);
    if (!G.shieldTip) { G.shieldTip = true; hud.toast('🛡 ✕', 'bad'); }
    return;
  }
  let dmg = atk.dmg * (AUTOTEST ? 3 : 1); const crit = !!atk.heavy && Math.random() < 0.35; if (crit) dmg = Math.round(dmg * 1.5);
  e.hp -= dmg; setFlash(e.h, 1); e.hurt = 1;
  if (!isBoss) { e.vel.addScaledVector(vA, atk.heavy ? 11 : 6); if (e.state === 'windup' || atk.stagger) { e.state = 'stagger'; e.t = 0; clearIndicators(e); } }
  else e.vel.addScaledVector(vA, atk.heavy ? 1.5 : 0.6);
  hitstop = Math.max(hitstop, atk.heavy ? 0.1 : 0.065); shake = Math.max(shake, atk.heavy ? 0.5 : 0.25); if (atk.heavy) fovKick = Math.max(fovKick, 5);
  const px = e.pos.x - vA.x * e.radius, pz = e.pos.z - vA.z * e.radius;
  burst(px, hy, pz, atk.heavy ? 34 : 20, atk.heavy ? 11 : 8, COL.brass, 0.4, 0.16, 3, -9, 0.2);
  burst(px, hy, pz, 8, 4, COL.vermilion, 0.3, 0.3, 2, 0, 0);
  audio.sfx(atk.heavy ? 'hitHeavy' : 'hit', { pitch: 0.9 + Math.random() * 0.2 });
  const [sx, sy] = project(px, hy + 0.6, pz); hud.damageNumber(sx, sy, dmg, crit ? 'crit' : 'hit');
  G.combo++; G.comboT = 2.2; hud.setCombo(G.combo); G.hitScore += dmg * (1 + Math.min(G.combo, 20) * 0.05); hud.setScore(liveScore());
  if (isBoss) { pushBoss(); if (e.hp <= 0 && e.alive) bossDefeated(); }
  else { promptDone('lmb'); if (e.hp <= 0) killGrunt(e); }
}
function killGrunt(e) {
  e.alive = false; e.state = 'dead'; e.deadT = 0; clearIndicators(e); audio.sfx('enemyDie');
  burst(e.pos.x, 1, e.pos.z, 40, 8, COL.vermilion, 0.8, 0.22, 2.5, -5); dust(e.pos.x, e.pos.z, 10, 0.7);
  timeScale = 0.35; slowT = 0.25; G.hitScore += 200;
  const left = enemies.filter((q) => q.alive).length;
  if (flow === 'wave' && left === 0 && G.waveStage === 1) { G.waveStage = 2; wait(0.9).then(() => { if (flow === 'wave') { spawnGrunt(-5, 4); spawnGrunt(5, 4); } }); return; }
  if (flow === 'wave') { if (left > 0) hud.setObjective(`击败哨兵 ${left}`); else { hud.setObjective(''); audio.sfx('pickup'); wait(1.6).then(() => { if (flow === 'wave') startBossPhase(0); }); flow = 'waveDone'; } }
}

// ---------------------------------------------------------------- player update
const fwd = new THREE.Vector3(), right = new THREE.Vector3(), mv = new THREE.Vector3();
function nearestEnemy(maxD) { let best = null, bd = maxD; for (const e of enemies) if (e.alive) { const d = Math.hypot(e.pos.x - player.pos.x, e.pos.z - player.pos.z) - e.radius; if (d < bd) { bd = d; best = e; } } if (boss && boss.alive && (flow === 'boss' || flow === 'vuln' || flow === 'breaking')) { const d = Math.hypot(boss.pos.x - player.pos.x, boss.pos.z - player.pos.z) - boss.radius; if (d < bd) { best = boss; } } return best; }
function faceTarget(maxD) { const e = nearestEnemy(maxD); let tx = e ? e.pos.x : 0, tz = e ? e.pos.z : 0, bd = e ? Math.hypot(tx - player.pos.x, tz - player.pos.z) - e.radius : 1e9; if (flow === 'boss') for (const s of sigils) { const d = Math.hypot(s.x - player.pos.x, s.z - player.pos.z); if (d < 3.6 && d < bd) { bd = d; tx = s.x; tz = s.z; } } if (bd < 1e8) player.yaw = Math.atan2(tx - player.pos.x, tz - player.pos.z); }
function startAttack(kind) {
  player.state = kind === 'heavy' ? 'heavy' : 'attack'; player.t = 0; player.hitDone = false; player.queued = null;
  if (kind === 'heavy') { player.st -= 20; player.stDelay = 0.7; }
  if (mv.lengthSq() > 0.01) player.yaw = Math.atan2(mv.x, mv.z); faceTarget(5);
  audio.sfx(kind === 'heavy' ? 'swingHeavy' : 'swing', { pitch: 0.95 + Math.random() * 0.1 });
  trailHex = kind === 'heavy' ? COL.brass : COL.jade;
}
let botT = 0;
function updatePlayer(dt) {
  const P = player, h = P.h;
  const control = playing() && !P.dead;
  // input
  let ix = 0, iz = 0, sprint = false, wantLight = false, wantHeavy = false, wantDodge = false;
  if (control) {
    if (keys.has('KeyW')) iz += 1; if (keys.has('KeyS')) iz -= 1; if (keys.has('KeyA')) ix -= 1; if (keys.has('KeyD')) ix += 1;
    sprint = keys.has('ShiftLeft') || keys.has('ShiftRight');
    wantLight = pressed.has('Mouse0') || pressed.has('KeyJ'); wantHeavy = pressed.has('Mouse2') || pressed.has('KeyK'); wantDodge = pressed.has('Space');
    for (let i = 1; i <= 8; i++) if (pressed.has('Digit' + i) || pressed.has('Numpad' + i)) { const r = BOSSES[G.phase] && BOSSES[G.phase].runes[i - 1]; if (r) tryRune(r.id); }
    if (pressed.has('KeyR')) resetRunes();
    if (AUTOTEST) { // simple bot: walk to target, attack, cast the solution
      const tgt = nearestEnemy(99); botT += dt;
      if (tgt) { const dx = tgt.pos.x - P.pos.x, dz = tgt.pos.z - P.pos.z; const d = Math.hypot(dx, dz) - tgt.radius; camYaw = Math.atan2(dx, dz); if (d > 1.6) iz = 1; else if (botT > 0.2) { wantLight = true; botT = 0; } }
      if (flow === 'boss' && boss && boss.shielded && G.rewind <= 0) { const sg = sigils.find((q) => q.id === G.solution[G.seq.length]); if (sg) { const dx = sg.x - P.pos.x, dz = sg.z - P.pos.z; camYaw = Math.atan2(dx, dz); iz = Math.hypot(dx, dz) > 2.0 ? 1 : 0; if (!iz && botT > 0.3) { wantLight = true; botT = 0; } } }
    }
  }
  fwd.set(Math.sin(camYaw), 0, Math.cos(camYaw)); right.set(-Math.cos(camYaw), 0, Math.sin(camYaw));
  mv.set(0, 0, 0).addScaledVector(fwd, iz).addScaledVector(right, ix); if (mv.lengthSq() > 1) mv.normalize();
  P.inv = Math.max(0, P.inv - dt); P.t += dt; P.stDelay -= dt;
  let targetSpeed = 0;
  if (P.state === 'move') {
    if (wantDodge && P.st >= 22) { if (prompts.space.sp.visible) promptDone('space'); P.state = 'dodge'; P.t = 0; P.st -= 22; P.stDelay = 0.6; P.inv = 0.36; if (mv.lengthSq() > 0.01) P.yaw = Math.atan2(mv.x, mv.z); audio.sfx('dodge'); dust(P.pos.x, P.pos.z, 6); P.ghostT = 0; }
    else if (wantHeavy && P.st >= 20) startAttack('heavy');
    else if (wantLight) { P.combo = 0; startAttack('light'); }
    else {
      const sp = sprint && P.st > 1 && mv.lengthSq() > 0.01; targetSpeed = mv.length() * (sp ? 9.5 : 5.6);
      if (sp) { P.st -= 18 * dt; P.stDelay = 0.5; }
      if (mv.lengthSq() > 0.01) { const ty = Math.atan2(mv.x, mv.z); P.yaw += angDiff(P.yaw, ty) * Math.min(1, dt * 14); }
      P.sprinting = sp;
    }
  }
  if (P.state !== 'move') P.sprinting = false;
  P.speed = lerp(P.speed, targetSpeed, Math.min(1, dt * 12));
  if (P.state === 'move') { P.pos.x += mv.x * P.speed * dt; P.pos.z += mv.z * P.speed * dt; if (P.speed > 1) promptDone('wasd', P.speed * dt); if (mv.lengthSq() < 0.01) P.speed *= 0.8; }
  // attacks
  if (P.state === 'attack' || P.state === 'heavy') {
    const A = P.state === 'heavy' ? HEAVY : LIGHT[P.combo];
    if (P.t < A.hit) { const l = A.lunge * (1 - P.t / A.hit) * dt; P.pos.x += Math.sin(P.yaw) * l; P.pos.z += Math.cos(P.yaw) * l; }
    trailOn = P.t > A.hit * 0.55 && P.t < A.hit + 0.12;
    if (!P.hitDone && P.t >= A.hit) {
      P.hitDone = true; let any = false;
      const tgts = boss && boss.alive && boss.pos.y > -1 ? enemies.concat([boss]) : enemies;
      for (const e of tgts) {
        if (!e.alive) continue; const dx = e.pos.x - P.pos.x, dz = e.pos.z - P.pos.z; const d = Math.hypot(dx, dz);
        const reach = e.kind === 'boss' && e.shielded ? SHIELD_R + 1.6 : A.range + e.radius;
        if (d > reach) continue; if (Math.abs(angDiff(P.yaw, Math.atan2(dx, dz))) > A.arc / 2 + (d < e.radius + 0.8 ? 1.2 : 0)) continue;
        hitEnemy(e, A); any = true;
      }
      if (flow === 'boss') { let bs = null, bd = A.range + 0.9; for (const sg of sigils) { const dx = sg.x - P.pos.x, dz = sg.z - P.pos.z, d = Math.hypot(dx, dz); if (d < bd && (d < 1.4 || Math.abs(angDiff(P.yaw, Math.atan2(dx, dz))) < A.arc / 2 + 0.5)) { bd = d; bs = sg; } }
        if (bs) { hitstop = Math.max(hitstop, 0.06); shake = Math.max(shake, 0.2); burst(bs.x, 1.6, bs.z, 14, 6, COL.brass, 0.35, 0.15, 3, -8); promptDone('lmbSigil'); if (bs.locked) { bs.ping = 1; audio.sfx('hit', { pitch: 1.5, volume: 0.4 }); } else tryRune(bs.id, bs); } }
      if (A.kind === 'H' || A.kind === 'O') { const fx = P.pos.x + Math.sin(P.yaw) * 2, fz = P.pos.z + Math.cos(P.yaw) * 2; dust(fx, fz, 10, 0.8); if (!any) shake = Math.max(shake, 0.12); }
    }
    if (P.state === 'attack' && wantLight && P.t > A.hit * 0.5) P.queued = 'light';
    if (wantDodge && P.t > A.hit + 0.05 && P.st >= 22) { P.state = 'move'; trailOn = false; pressed.add('Space'); }
    else if (P.t >= A.dur) {
      trailOn = false;
      if (P.queued === 'light' && P.state === 'attack' && P.combo < 2) { P.combo++; startAttack('light'); }
      else { P.state = 'move'; P.combo = 0; }
    }
  } else trailOn = false;
  if (P.state === 'dodge') {
    const u = P.t / 0.45; const sp = 14 * (1 - u * 0.7); P.pos.x += Math.sin(P.yaw) * sp * dt; P.pos.z += Math.cos(P.yaw) * sp * dt;
    P.ghostT -= dt; if (P.ghostT <= 0 && u < 0.8) { spawnGhost(P.pos.x, P.pos.z, P.yaw); P.ghostT = 0.06; emit(P.pos.x, 0.9, P.pos.z, 0, 0.5, 0, 0.4, 0.4, COL.jade, 1.5); }
    if (P.t >= 0.45) { P.state = 'move'; dust(P.pos.x, P.pos.z, 5); P.speed = 5; }
  }
  if (P.state === 'hurt' && P.t > 0.32) P.state = 'move';
  // stamina
  if (P.stDelay <= 0) P.st = Math.min(P.stMax, P.st + 32 * dt); P.st = Math.max(0, P.st);
  // knockback velocity
  P.pos.addScaledVector(P.vel, dt); P.vel.multiplyScalar(Math.max(0, 1 - dt * 8));
  // collide with enemies / boss
  const cols = boss && boss.pos.y > -1 ? enemies.concat([boss]) : enemies;
  for (const e of cols) { if (!e.alive && e.kind !== 'boss') continue; const dx = P.pos.x - e.pos.x, dz = P.pos.z - e.pos.z; const d = Math.hypot(dx, dz), m = e.radius + 0.4; if (d < m && d > 0.0001) { P.pos.x = e.pos.x + dx / d * m; P.pos.z = e.pos.z + dz / d * m; } }
  for (const sg of sigils) { const dx = P.pos.x - sg.x, dz = P.pos.z - sg.z, d = Math.hypot(dx, dz); if (d < 1.1 && d > 0.0001) { P.pos.x = sg.x + dx / d * 1.1; P.pos.z = sg.z + dz / d * 1.1; } }
  const r = Math.hypot(P.pos.x, P.pos.z); if (r > ARENA_R) { P.pos.x *= ARENA_R / r; P.pos.z *= ARENA_R / r; }
  // animate
  h.root.position.copy(P.pos); h.root.rotation.y = P.yaw;
  const amt = clamp(P.speed / 6, 0, 1.25);
  P.ph += dt * (4 + P.speed * 1.35);
  if (P.dead) { P.deadT += dt; const u = easeOut(P.deadT / 0.8); poseLoco(h, 0, 0, gameTime); h.body.rotation.x = -u * 1.45; h.body.position.y = -u * 0.1; h.armR.rotation.x = -u * 1.4; h.armL.rotation.x = -u * 1.2; }
  else {
    poseLoco(h, P.ph, Math.min(1, amt), gameTime);
    if (P.state === 'move' && P.speed > 1) { const step = Math.floor(P.ph / Math.PI); if (step !== P.lastStep) { P.lastStep = step; dust(P.pos.x, P.pos.z, P.sprinting ? 3 : 1, 0.45); if (P.sprinting || step % 2 === 0) audio.sfx('step', { volume: 0.35 }); } }
    if (P.state === 'attack' || P.state === 'heavy') poseAttack(h, P.state === 'heavy' ? HEAVY : LIGHT[P.combo], P.t);
    if (P.state === 'dodge') { const u = P.t / 0.45; h.hips.rotation.x = easeOut(u) * TAU; h.body.position.y = -0.4 * Math.sin(u * Math.PI); h.body.scale.z = 1 + 0.3 * Math.sin(u * Math.PI); h.legL.rotation.x = -1.4 * Math.sin(u * Math.PI); h.legR.rotation.x = -1.2 * Math.sin(u * Math.PI); h.armL.rotation.x = -1.2; h.armR.rotation.x = -1.0; h.spine.rotation.x = 0.8 * Math.sin(u * Math.PI); }
    if (P.hurtT > 0) { P.hurtT -= dt; h.spine.rotation.x -= P.hurtT * 1.5; }
  }
  updateFlash(h, dt);
  updateTrail(h, dt);
}
function poseAttack(h, A, t) {
  const w = clamp(t / (A.hit * 0.75), 0, 1), s = easeOut((t - A.hit * 0.6) / Math.max(0.08, A.hit * 0.5)), rec = clamp((t - A.hit - 0.06) / (A.dur - A.hit), 0, 1);
  const back = 1 - ease(rec);
  h.legL.rotation.x = -0.5 * back; h.legR.rotation.x = 0.4 * back; h.body.position.y = -0.06 * back;
  if (A.kind === 'R' || A.kind === 'L' || A.kind === 'H') {
    const dir = A.kind === 'L' ? -1 : 1; const amp = A.kind === 'H' ? 1.9 : 1.25;
    const tw = lerp(dir * amp * ease(w), -dir * amp, s) * (s > 0 ? 1 : 1);
    h.spine.rotation.set(0.15 + 0.15 * s * back, lerp(tw, 0, ease(rec) * 0.6), 0);
    h.armR.rotation.set(-1.45 * back - 0.3 * (1 - back), dir * 0.3 * (1 - s) * back, -0.2 * dir * back);
    h.armL.rotation.set(-0.6 * back, 0, 0.5);
    h.hips.rotation.y = tw * 0.3;
  } else { // overhead
    const ax = s > 0 ? lerp(-2.9, -0.5, s) : lerp(-0.4, -2.9, ease(w));
    h.armR.rotation.set(lerp(-0.3, ax, back), 0, -0.1); h.armL.rotation.set(lerp(-0.3, ax * 0.8, back), 0, 0.2);
    h.spine.rotation.set((s > 0 ? lerp(-0.3, 0.55, s) : -0.3 * w) * back, 0, 0);
  }
}

// ---------------------------------------------------------------- enemy update
let attackers = 0;
function updateGrunt(e, dt) {
  const h = e.h; e.t += dt; e.hurt = Math.max(0, e.hurt - dt * 4);
  const dx = player.pos.x - e.pos.x, dz = player.pos.z - e.pos.z; const d = Math.hypot(dx, dz); const toP = Math.atan2(dx, dz);
  let moveAmt = 0;
  if (e.state === 'dead') {
    e.deadT += dt; const u = easeOut(e.deadT / 0.7); poseLoco(h, 0, 0, gameTime); h.body.rotation.x = -u * 1.5; h.body.position.y = -0.1 * u;
    if (e.deadT > 1.8) { const k = 1 - (e.deadT - 1.8) / 0.6; h.root.scale.setScalar(1.08 * Math.max(0.001, k)); if (k <= 0) { h.root.visible = false; } }
    e.pos.addScaledVector(e.vel, dt); e.vel.multiplyScalar(Math.max(0, 1 - dt * 6)); updateFlash(h, dt); return;
  }
  const active = flow === 'wave' && !player.dead;
  if (e.state === 'spawn') { if (e.t > 0.6) { e.state = 'chase'; e.t = 0; } }
  else if (e.state === 'chase') {
    e.yaw += angDiff(e.yaw, toP) * Math.min(1, dt * 6); e.cd -= dt;
    if (active && d > 1.9) { const sp = e.slow ? 1.7 : 3.3; e.pos.x += Math.sin(e.yaw) * sp * dt; e.pos.z += Math.cos(e.yaw) * sp * dt; moveAmt = 0.8; }
    if (active && d < 2.6 && e.cd <= 0 && attackers < 2) { e.state = 'windup'; e.t = 0; e.hitDone = false; attackers++; e.wind = e.slow ? 1.15 : 0.75; e.ind = showIndicator(e, e.pos.x, e.pos.z, e.yaw, 2.9, 1.5, e.wind); }
  } else if (e.state === 'windup') {
    if (e.t > e.wind) { e.state = 'strike'; e.t = 0; audio.sfx('swing', { pitch: 0.7 }); }
  } else if (e.state === 'strike') {
    const l = 7 * dt * (1 - e.t / 0.2); e.pos.x += Math.sin(e.yaw) * l; e.pos.z += Math.cos(e.yaw) * l;
    if (!e.hitDone && e.t > 0.06) { e.hitDone = true; if (d < 2.9 + 0.3 && Math.abs(angDiff(e.yaw, toP)) < 0.85) hurtPlayer(12, e.pos); }
    if (e.t > 0.2) { e.state = 'recover'; e.t = 0; }
  } else if (e.state === 'recover') { if (e.t > 0.7) { e.state = 'chase'; e.t = 0; e.cd = 0.8 + Math.random() * 1.2; } }
  else if (e.state === 'stagger') { if (e.t > 0.7) { e.state = 'chase'; e.t = 0; e.cd = 0.6 + Math.random(); } }
  e.pos.addScaledVector(e.vel, dt); e.vel.multiplyScalar(Math.max(0, 1 - dt * 7));
  const r = Math.hypot(e.pos.x, e.pos.z); if (r > ARENA_R) { e.pos.x *= ARENA_R / r; e.pos.z *= ARENA_R / r; }
  h.root.rotation.y = e.yaw; e.ph += dt * (3 + moveAmt * 7);
  poseLoco(h, e.ph, moveAmt, gameTime + e.ph);
  if (e.state === 'windup') { const u = ease(e.t / e.wind); h.armR.rotation.set(-2.8 * u, 0, -0.1); h.armL.rotation.set(-2.4 * u, 0, 0.1); h.spine.rotation.x = -0.35 * u; h.body.position.y = -0.05 * u; h.accentMat.emissiveIntensity = 2 + 4 * u; }
  else if (e.state === 'strike') { const u = easeOut(e.t / 0.12); h.armR.rotation.set(lerp(-2.8, -0.5, u), 0, -0.1); h.armL.rotation.set(lerp(-2.4, -0.4, u), 0, 0.1); h.spine.rotation.x = lerp(-0.35, 0.6, u); }
  else if (e.state === 'recover') { const u = 1 - e.t / 0.7; h.armR.rotation.x = -0.5 * u; h.spine.rotation.x = 0.6 * u; h.accentMat.emissiveIntensity = 2.2; }
  else if (e.state === 'stagger') { const u = 1 - e.t / 0.7; h.spine.rotation.x = -0.6 * u; h.head.rotation.x = -0.4 * u; h.armR.rotation.z = -0.8 * u; h.armL.rotation.z = 0.8 * u; h.accentMat.emissiveIntensity = 2.2; }
  if (e.hurt > 0) h.spine.rotation.x -= e.hurt * 0.4;
  updateFlash(h, dt);
}
const v3 = new THREE.Vector3();
function bossAttack(kind) {
  const b = boss, sp = 1 + b.phase * 0.25; b.atk = kind; b.state = 'windup'; b.t = 0; b.hitDone = false; b.volleyN = 0; b.volleyT = 0;
  if (kind === 'slam') { b.wind = 1.25 / sp; b.ind = showIndicator(b, b.pos.x + Math.sin(b.yaw) * 1.5, b.pos.z + Math.cos(b.yaw) * 1.5, 0, 6, TAU, b.wind); }
  if (kind === 'sweep') { b.wind = 0.95 / sp; b.ind = showIndicator(b, b.pos.x, b.pos.z, b.yaw, 8, 2.7, b.wind); }
  if (kind === 'volley') { b.wind = 0.85 / sp; audio.sfx('bossRoar', { pitch: 1.3, volume: 0.5 }); }
}
function updateBoss(dt) {
  const b = boss, h = b.h; b.t += dt; b.hurt = Math.max(0, b.hurt - dt * 4);
  const sp = 1 + b.phase * 0.25;
  const dx = player.pos.x - b.pos.x, dz = player.pos.z - b.pos.z; const d = Math.hypot(dx, dz); const toP = Math.atan2(dx, dz);
  let moveAmt = 0;
  const fighting = (flow === 'boss' || flow === 'vuln') && !player.dead;
  if (b.state === 'rise') { b.pos.y = lerp(-12, 0, easeOut(b.t / 2.4)); if (Math.random() < 0.6) dust(b.pos.x + (Math.random() - 0.5) * 6, b.pos.z + (Math.random() - 0.5) * 6, 2, 0.9); shake = Math.max(shake, 0.15); b.yaw = toP; }
  else if (b.state === 'idle') {
    b.yaw += angDiff(b.yaw, toP) * Math.min(1, dt * 1.8 * sp);
    if (fighting) {
      b.cd -= dt;
      if (d > 6.5) { const s = 2.4 * sp; b.pos.x += Math.sin(b.yaw) * s * dt; b.pos.z += Math.cos(b.yaw) * s * dt; moveAmt = 0.6; }
      if (b.cd <= 0) { const r = Math.random(); bossAttack(d > 10 ? (r < 0.65 ? 'volley' : 'slam') : r < 0.45 ? 'slam' : r < 0.85 ? 'sweep' : 'volley'); }
    }
  } else if (b.state === 'windup') {
    if (b.atk !== 'slam') b.yaw += angDiff(b.yaw, toP) * Math.min(1, dt * (b.atk === 'volley' ? 3 : 0.6));
    if (b.ind && b.atk === 'sweep') b.ind.g.rotation.y = b.yaw;
    if (b.t >= b.wind) { b.state = 'strike'; b.t = 0; }
  } else if (b.state === 'strike') {
    if (b.atk === 'slam' && !b.hitDone && b.t > 0.08) {
      b.hitDone = true; const cx = b.pos.x + Math.sin(b.yaw) * 1.5, cz = b.pos.z + Math.cos(b.yaw) * 1.5;
      if (Math.hypot(player.pos.x - cx, player.pos.z - cz) < 6.3) hurtPlayer(20 + b.phase * 3, b.pos);
      spawnWave(cx, cz, 11 * sp, 12 + b.phase * 2); shake = Math.max(shake, 0.8); audio.sfx('bossSlam');
      dust(cx, cz, 30, 1); burst(cx, 0.4, cz, 50, 12, COL.vermilion, 0.7, 0.3, 2.5, -8, 0.4); bloomKick = Math.max(bloomKick, 0.6);
    }
    if (b.atk === 'sweep' && !b.hitDone && b.t > 0.1) {
      b.hitDone = true; audio.sfx('swingHeavy', { pitch: 0.6 }); shake = Math.max(shake, 0.4);
      if (d < 8.4 && Math.abs(angDiff(b.yaw, toP)) < 1.4) hurtPlayer(18 + b.phase * 3, b.pos);
      for (let i = 0; i < 30; i++) { const a = b.yaw - 1.35 + (i / 30) * 2.7; emit(b.pos.x + Math.sin(a) * 6.5, 1, b.pos.z + Math.cos(a) * 6.5, Math.sin(a) * 3, 1, Math.cos(a) * 3, 0.5, 0.35, COL.vermilion, 2, 0, 2); }
    }
    if (b.atk === 'volley') {
      b.volleyT -= dt; const n = 5 + b.phase * 2;
      if (b.volleyT <= 0 && b.volleyN < n) { b.volleyT = 0.1; b.volleyN++; h.spine.getWorldPosition(v3); const off = (b.volleyN - n / 2) * 1.1; fireProj(b.pos.x + Math.sin(b.yaw) * 2, 6.5, b.pos.z + Math.cos(b.yaw) * 2, player.pos.x + Math.cos(b.yaw) * off, 1.0, player.pos.z - Math.sin(b.yaw) * off, 13 + b.phase * 3, 9 + b.phase * 2); audio.sfx('swing', { pitch: 1.6, volume: 0.4 }); }
    }
    const dur = b.atk === 'volley' ? 0.15 * (5 + b.phase * 2) : 0.5;
    if (b.t > dur) { b.state = 'recover'; b.t = 0; }
  } else if (b.state === 'recover') { if (b.t > 0.9 / sp) { b.state = 'idle'; b.t = 0; b.cd = (b.shielded ? 1.5 : 2.0) / sp + Math.random() * 0.8; b.atk = null; } }
  else if (b.state === 'stagger') { b.stagger -= dt; if (b.stagger <= 0) { b.state = 'idle'; b.cd = 1.2; } }
  else if (b.state === 'kneel') { /* phase transition */ }
  else if (b.state === 'dying') { /* finisher */ }
  b.pos.addScaledVector(b.vel, dt); b.vel.multiplyScalar(Math.max(0, 1 - dt * 5));
  const r = Math.hypot(b.pos.x, b.pos.z); if (r > ARENA_R - 2) { b.pos.x *= (ARENA_R - 2) / r; b.pos.z *= (ARENA_R - 2) / r; }
  // pose
  h.root.rotation.y = b.yaw; b.ph += dt * (2 + moveAmt * 3);
  poseLoco(h, b.ph, moveAmt, gameTime * 0.7);
  h.armL.rotation.z = 0.35; h.armR.rotation.z = -0.35;
  if (b.state === 'windup' || b.state === 'strike' || b.state === 'recover') {
    const W = b.state === 'windup' ? ease(b.t / b.wind) : 1, S = b.state === 'strike' ? easeOut(b.t / 0.12) : b.state === 'recover' ? 1 : 0, R = b.state === 'recover' ? ease(b.t / (0.9 / sp)) : 0;
    if (b.atk === 'slam') { const ax = S > 0 ? lerp(-3.0, -0.9, S) : lerp(0, -3.0, W); const k = 1 - R; h.armR.rotation.x = h.armL.rotation.x = ax * k; h.armR.rotation.z = -0.15; h.armL.rotation.z = 0.15; h.spine.rotation.x = (S > 0 ? lerp(-0.35, 0.6, S) : -0.35 * W) * k; h.body.position.y = (S > 0 ? -0.18 * S : 0.05 * W) * k; }
    if (b.atk === 'sweep') { const tw = S > 0 ? lerp(1.4, -1.5, S) : 1.4 * W; const k = 1 - R; h.spine.rotation.y = tw * k; h.armR.rotation.x = -1.5 * k; h.armR.rotation.z = -0.3; h.armL.rotation.x = -0.6 * k; }
    if (b.atk === 'volley') { const k = 1 - R; h.armR.rotation.set(-1.4 * W * k, 0, -0.6 * W * k); h.armL.rotation.set(-1.4 * W * k, 0, 0.6 * W * k); h.spine.rotation.x = -0.2 * W * k; }
    h.accentMat.emissiveIntensity = 3 + (b.state === 'windup' ? 5 * W : 0);
  } else h.accentMat.emissiveIntensity = 3;
  if (b.state === 'stagger' || b.state === 'kneel') { const u = b.state === 'kneel' ? ease(b.t / 0.6) : Math.min(1, b.t * 3); h.spine.rotation.x = 0.7 * u; h.head.rotation.x = 0.4 * u; h.body.position.y = -0.25 * u; h.legL.rotation.x = -1.0 * u; h.legR.rotation.x = 0.3 * u; h.armL.rotation.x = 0.2; h.armR.rotation.x = 0.2; }
  if (b.state === 'dying') { const u = easeOut(b.t / 1.6); h.body.rotation.x = -u * 1.4; h.body.position.y = -u * 0.2; h.armL.rotation.z = 0.35 + u; h.armR.rotation.z = -0.35 - u; if (Math.random() < 0.5) burst(b.pos.x + (Math.random() - 0.5) * 4, 2 + Math.random() * 6, b.pos.z + (Math.random() - 0.5) * 4, 3, 4, COL.brass, 0.8, 0.3, 3, 2); }
  if (b.hurt > 0) h.spine.rotation.x -= b.hurt * 0.12;
  h.core.visible = !b.shielded && b.alive; if (h.core.visible) { h.core.scale.setScalar(1 + 0.25 * Math.sin(realTime * 10)); h.core.rotation.y += dt * 4; if (Math.random() < 0.3) { h.core.getWorldPosition(v3); emit(v3.x, v3.y, v3.z, (Math.random() - 0.5) * 2, 1.5, (Math.random() - 0.5) * 2, 0.6, 0.35, COL.vermilion, 2.2, 1); } }
  updateFlash(h, dt);
  // shield follows
  if (shield.visible) {
    shield.position.set(b.pos.x, b.pos.y + 4, b.pos.z); shield.scale.setScalar(SHIELD_R);
    const u = shieldMat.uniforms; u.uOpacity.value = Math.min(1, u.uOpacity.value + dt * 0.8); u.uPulse.value = Math.max(0, u.uPulse.value - dt * 2.5);
    for (let i = 0; i < glyphRings.length; i++) { const g = glyphRings[i]; if (!g.m.visible) continue; g.m.position.copy(shield.position); g.m.position.y += (i - 2) * 0.5; g.m.rotation.set(Math.PI / 2 + g.tilt, gameTime * g.spin, 0); const age = realTime - g.born; g.m.scale.setScalar(age < 0.3 ? 1.6 - age * 2 : 1); }
  }
}
function updateHazards(dt) {
  for (const w of waves) {
    if (!w.active) continue; w.r += w.speed * dt; w.m.scale.setScalar(w.r); w.m.material.opacity = clamp(1 - w.r / 20, 0, 1);
    const d = Math.hypot(player.pos.x - w.x, player.pos.z - w.z);
    if (!w.hit && Math.abs(d - w.r) < 0.6) { w.hit = true; if (!hurtPlayer(w.dmg, { x: w.x, z: w.z })) { /* dodged */ } }
    if (Math.random() < 0.8) { const a = Math.random() * TAU; emit(w.x + Math.sin(a) * w.r, 0.2, w.z + Math.cos(a) * w.r, 0, 1.5, 0, 0.35, 0.4, COL.vermilion, 1.5); }
    if (w.r > 20) { w.active = false; w.m.visible = false; }
  }
  for (const p of projs) {
    if (!p.active) continue; p.life -= dt; const m = p.m.position; m.x += p.vx * dt; m.y += p.vy * dt; m.z += p.vz * dt;
    emit(m.x, m.y, m.z, 0, 0, 0, 0.3, 0.5, COL.vermilion, 1.8);
    if (Math.hypot(m.x - player.pos.x, m.y - 1.1, m.z - player.pos.z) < 0.9) { if (hurtPlayer(p.dmg, m)) { p.active = false; p.m.visible = false; burst(m.x, m.y, m.z, 16, 5, COL.vermilion, 0.4, 0.2, 2.5); continue; } }
    if (m.y <= 0.15 || p.life <= 0) { burst(m.x, 0.3, m.z, 14, 5, COL.vermilion, 0.4, 0.2, 2.5); p.active = false; p.m.visible = false; }
  }
  for (const g of ghosts) { if (g.t <= 0) continue; g.t -= dt; g.m.material.opacity = Math.max(0, g.t / 0.35) * 0.5; if (g.t <= 0) g.m.visible = false; }
}

// ---------------------------------------------------------------- camera
function updateCamera(rdt, dt) {
  // input rotation (works with or without pointer lock)
  const rot = (keys.has('ArrowLeft') || keys.has('KeyQ') ? 1 : 0) - (keys.has('ArrowRight') || keys.has('KeyE') ? 1 : 0);
  const pit = (keys.has('ArrowUp') ? 1 : 0) - (keys.has('ArrowDown') ? 1 : 0);
  if (playing() && !paused) { camYaw += rot * 2.4 * rdt - mouseDX * 0.0026; camPitch = clamp(camPitch + mouseDY * 0.002 - pit * 1.2 * rdt, -0.15, 0.95); }
  mouseDX = mouseDY = 0;
  if (flow === 'title' || flow === 'result') {
    const a = realTime * 0.08; camPos.set(Math.sin(a) * 20, 6 + Math.sin(realTime * 0.2) * 1.5, Math.cos(a) * 20 - 6); camLook.set(0, 4, -14);
  } else if (cine) {
    cine.t += rdt; cine.fn(clamp(cine.t / cine.dur, 0, 1));
  } else {
    const dist = 6.4, cp = Math.cos(camPitch), sp = Math.sin(camPitch);
    let tx = player.pos.x - Math.sin(camYaw) * dist * cp, ty = 1.7 + dist * sp + 0.6, tz = player.pos.z - Math.cos(camYaw) * dist * cp;
    // boss framing: lift a bit when boss is near
    if (boss && boss.alive && boss.pos.y > -1) ty += 0.8;
    const hr = Math.hypot(tx, tz); if (hr > 25.5) { tx *= 25.5 / hr; tz *= 25.5 / hr; }
    const k = 1 - Math.exp(-rdt * 9);
    camPos.x += (tx - camPos.x) * k; camPos.y += (ty - camPos.y) * k; camPos.z += (tz - camPos.z) * k;
    lookTmp.set(player.pos.x, 1.5 + (boss && boss.alive && boss.pos.y > -1 ? 0.5 : 0), player.pos.z);
    camLook.lerp(lookTmp, 1 - Math.exp(-rdt * 14));
  }
  if (camPos.y < 0.5) camPos.y = 0.5;
  camera.position.copy(camPos);
  shake = Math.max(0, shake - rdt * 2.2);
  if (shake > 0) { const s = shake * shake * 0.5; camera.position.x += Math.sin(realTime * 61) * s; camera.position.y += Math.sin(realTime * 47 + 1) * s; camera.position.z += Math.sin(realTime * 53 + 2) * s; }
  camera.lookAt(camLook);
  fovKick = Math.max(0, fovKick - rdt * 12);
  const fovT = 60 + (player.sprinting ? 7 : 0) + fovKick + (cine ? -6 : 0);
  const nf = lerp(camera.fov, fovT, 1 - Math.exp(-rdt * 6)); if (Math.abs(nf - camera.fov) > 0.01) { camera.fov = nf; camera.updateProjectionMatrix(); }
}

// ---------------------------------------------------------------- main loop
let last = performance.now();
let lastHud = '';
const lowHp = document.getElementById('lowhp');
function frame(now) {
  requestAnimationFrame(frame);
  if (document.hidden) { last = now; return; }
  let rdt = Math.min((now - last) / 1000, AUTOTEST ? 0.1 : 0.05); last = now;
  if (AUTOTEST) rdt *= 2;
  if (paused) { composer.render(); pressed.clear(); return; }
  realTime += rdt;
  // timers (real time, so cinematics are not stretched by slow-mo)
  for (let i = timers.length - 1; i >= 0; i--) { timers[i].t -= rdt; if (timers[i].t <= 0) { const r = timers[i].res; timers.splice(i, 1); r(); } }
  if (slowT > 0) { slowT -= rdt; if (slowT <= 0) timeScale = 1; }
  let dt = rdt * timeScale;
  if (hitstop > 0) { hitstop -= rdt; dt = 0; }
  gameTime += dt;
  if (G) {
    G.runeCd = Math.max(0, G.runeCd - rdt);
    if (G.comboT > 0) { G.comboT -= dt; if (G.comboT <= 0 && G.combo) { G.combo = 0; hud.setCombo(0); } }
    updateHint(); updateRewind(rdt);
    const cu = shieldMat.uniforms.uCrack; cu.value += (G.crack - cu.value) * Math.min(1, rdt * 4);
  }
  if (flow !== 'title') {
    updatePlayer(dt);
    attackers = 0; for (const e of enemies) if (e.alive && (e.state === 'windup' || e.state === 'strike')) attackers++;
    for (const e of enemies) updateGrunt(e, dt);
    // grunt separation
    for (let i = 0; i < enemies.length; i++) for (let j = i + 1; j < enemies.length; j++) { const a = enemies[i], b = enemies[j]; if (!a.alive || !b.alive) continue; const dx = a.pos.x - b.pos.x, dz = a.pos.z - b.pos.z, d = Math.hypot(dx, dz); if (d < 1.2 && d > 0.001) { const p = (1.2 - d) / 2; a.pos.x += dx / d * p; a.pos.z += dz / d * p; b.pos.x -= dx / d * p; b.pos.z -= dz / d * p; } }
    if (boss) updateBoss(dt);
    updateHazards(dt); updateIndicators(dt);
  }
  updateSigils(dt); updatePrompts(rdt);
  lowHp.style.opacity = G && (playing() || flow === 'dead') ? String(clamp((0.45 - player.hp / player.hpMax) / 0.45, 0, 1) * (0.75 + 0.25 * Math.sin(realTime * 6))) : '0';
  updateParticles(dt); updateShards(dt);
  // ambient animation
  coreMesh.rotation.y += rdt * 0.3; coreMesh.rotation.x += rdt * 0.11; for (let i = 0; i < coreRings.length; i++) coreRings[i].rotation.z += rdt * (0.2 + i * 0.15) * (i % 2 ? -1 : 1);
  for (let i = 0; i < glyphPillars.length; i++) glyphPillars[i].material.opacity = 1;
  coreMesh.material.emissiveIntensity = 2.2 + Math.sin(realTime * 1.7) * 0.4 + (boss && !boss.shielded ? 1 : 0);
  shieldMat.uniforms.uTime.value = realTime;
  bloomKick = Math.max(0, bloomKick - rdt * 1.6); bloom.strength = BLOOM_BASE + bloomKick;
  if (G && (playing() || flow === 'dead')) {
    const s = `${Math.ceil(player.hp)}|${Math.round(player.st)}`;
    if (s !== lastHud) { lastHud = s; hud.setPlayer({ hp: Math.ceil(player.hp), hpMax: player.hpMax, stamina: Math.round(player.st), staminaMax: player.stMax }); }
  }
  updateCamera(rdt, dt);
  key.position.set(player.pos.x + 12, 28, player.pos.z + 16); key.target.position.set(player.pos.x, 0, player.pos.z);
  composer.render();
  pressed.clear();
  if (AUTOTEST && flow !== 'result' && (Math.floor(realTime * 4) !== Math.floor((realTime - rdt) * 4))) document.title = `AT:${flow} phase=${G ? G.phase : '-'} seq=${G ? G.seq.length : 0} breaks=${G ? G.breaks : 0} bossHp=${boss ? Math.round(boss.hp) : '-'} grunts=${enemies.filter((e) => e.alive).length} t=${realTime.toFixed(1)}`;
}

function onResize() {
  renderer.setSize(innerWidth, innerHeight); composer.setSize(innerWidth, innerHeight); composer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  pMat.uniforms.uScale.value = renderer.getDrawingBufferSize(new THREE.Vector2()).y / (2 * Math.tan((60 * Math.PI) / 360));
}
addEventListener('resize', onResize); onResize();

// boot
resetWorld();
flow = 'title';
hud.showTitle({ best: best() });
requestAnimationFrame(frame);
if (AUTOTEST) setTimeout(() => startRun(), 200);
