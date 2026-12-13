// 智宠擂台 — pet models + animation. Round squishy blobs with big glossy eyes, a face that changes with mood,
// squash-and-stretch, ears/tail variations. Everything procedural (canvas textures, primitive geometry).
import * as THREE from 'three';

export const PET_COLORS = [
  { id: 'lime', hex: 0xe4f59a, css: '#e4f59a', deep: 0x9fb04e },
  { id: 'sky', hex: 0x9eadff, css: '#9eadff', deep: 0x4a5bd8 },
  { id: 'coral', hex: 0xff9aae, css: '#ff9aae', deep: 0xc65a70 },
  { id: 'mint', hex: 0x96e6b8, css: '#96e6b8', deep: 0x4f9e74 },
  { id: 'snow', hex: 0xf4f4ef, css: '#f4f4ef', deep: 0xb4b4ae },
];
const EARS = ['cat', 'bunny', 'bear', 'sprout', 'antenna', 'none'];
const TAILS = ['ball', 'curl', 'none'];
const SYL_A = ['团', '豆', '咕', '糖', '泡', '奶', '米', '啾', '嘟', '果', '卷', '栗', '布', '圆', '糯', '球', '可', '乐', '丁', '跳'];
const SYL_B = ['子', '包', '噜', '糕', '芙', '丁', '团', '球', '宝', '仔', '咪', '酱'];

function lcg(seed) { let s = (seed >>> 0) || 1; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }

export function makeLook(seed) {
  const r = lcg(seed * 7919 + 13);
  const pick = (a) => a[Math.floor(r() * a.length) % a.length];
  const a = pick(SYL_A), b = pick(SYL_B);
  const mode = r();
  const name = mode < 0.35 ? a + a : mode < 0.55 ? '小' + a : a + b;
  return { name, color: pick(PET_COLORS).id, ears: pick(EARS), tail: pick(TAILS), seed };
}
export function colorOf(id) { return PET_COLORS.find((c) => c.id === id) || PET_COLORS[0]; }

/* ---------------- face textures (shared) ---------------- */
const FACE = {};
const FW = 256;
function newCanvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h || w; return c; }
function glossyEye(g, x, y, rx, ry) {
  g.fillStyle = '#16161a'; g.beginPath(); g.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#fff'; g.beginPath(); g.ellipse(x + rx * 0.3, y - ry * 0.38, rx * 0.42, ry * 0.32, -0.4, 0, Math.PI * 2); g.fill();
  g.beginPath(); g.arc(x - rx * 0.35, y + ry * 0.42, rx * 0.17, 0, Math.PI * 2); g.fill();
}
function drawFace(expr) {
  const c = newCanvas(FW), g = c.getContext('2d');
  const ex = 0.3 * FW, ex2 = 0.7 * FW, ey = 0.44 * FW, my = 0.66 * FW, cx = FW / 2;
  g.lineCap = 'round'; g.lineJoin = 'round';
  const cheeks = (a) => { g.fillStyle = 'rgba(255,110,140,' + a + ')'; [0.16, 0.84].forEach((k) => { g.beginPath(); g.ellipse(k * FW, 0.6 * FW, 20, 12, 0, 0, Math.PI * 2); g.fill(); }); };
  const stroke = (w) => { g.strokeStyle = '#16161a'; g.lineWidth = w; };
  if (expr !== 'scared') cheeks(expr === 'joy' || expr === 'happy' ? 0.7 : 0.45);
  switch (expr) {
    case 'blink':
      stroke(7); [ex, ex2].forEach((x) => { g.beginPath(); g.arc(x, ey - 6, 18, 0.15 * Math.PI, 0.85 * Math.PI); g.stroke(); });
      stroke(6); g.beginPath(); g.arc(cx, my - 12, 12, 0.2 * Math.PI, 0.8 * Math.PI); g.stroke();
      break;
    case 'happy': case 'joy':
      stroke(8); [ex, ex2].forEach((x) => { g.beginPath(); g.arc(x, ey + 10, 19, 1.15 * Math.PI, 1.85 * Math.PI); g.stroke(); });
      g.fillStyle = '#3a1418'; g.beginPath();
      if (expr === 'joy') { g.moveTo(cx - 30, my - 12); g.quadraticCurveTo(cx, my + 44, cx + 30, my - 12); g.closePath(); }
      else { g.moveTo(cx - 20, my - 10); g.quadraticCurveTo(cx, my + 24, cx + 20, my - 10); g.closePath(); }
      g.fill();
      g.fillStyle = '#ff7f96'; g.beginPath(); g.ellipse(cx, my + (expr === 'joy' ? 14 : 4), expr === 'joy' ? 15 : 9, expr === 'joy' ? 9 : 5, 0, 0, Math.PI * 2); g.fill();
      break;
    case 'determined': {
      glossyEye(g, ex, ey + 4, 21, 25); glossyEye(g, ex2, ey + 4, 21, 25);
      g.save(); g.globalCompositeOperation = 'destination-out';
      g.beginPath(); g.moveTo(ex - 40, ey - 40); g.lineTo(ex + 30, ey - 40); g.lineTo(ex + 30, ey - 2); g.lineTo(ex - 40, ey - 26); g.fill();
      g.beginPath(); g.moveTo(ex2 + 40, ey - 40); g.lineTo(ex2 - 30, ey - 40); g.lineTo(ex2 - 30, ey - 2); g.lineTo(ex2 + 40, ey - 26); g.fill();
      g.restore();
      stroke(8); g.beginPath(); g.moveTo(ex - 24, ey - 30); g.lineTo(ex + 22, ey - 12); g.stroke();
      g.beginPath(); g.moveTo(ex2 + 24, ey - 30); g.lineTo(ex2 - 22, ey - 12); g.stroke();
      stroke(7); g.beginPath(); g.moveTo(cx - 14, my - 2); g.quadraticCurveTo(cx, my - 8, cx + 14, my - 2); g.stroke();
      break;
    }
    case 'scared':
      [ex, ex2].forEach((x) => {
        g.fillStyle = '#fff'; g.beginPath(); g.ellipse(x, ey, 25, 29, 0, 0, Math.PI * 2); g.fill();
        stroke(5); g.stroke();
        g.fillStyle = '#16161a'; g.beginPath(); g.arc(x, ey + 2, 8, 0, Math.PI * 2); g.fill();
      });
      stroke(6); g.beginPath();
      for (let i = 0; i <= 6; i++) { const x = cx - 24 + i * 8, y = my + (i % 2 ? -6 : 4); if (i) g.lineTo(x, y); else g.moveTo(x, y); }
      g.stroke();
      g.fillStyle = '#7fd0ff'; g.beginPath(); g.moveTo(0.9 * FW, 0.2 * FW); g.quadraticCurveTo(0.95 * FW, 0.32 * FW, 0.9 * FW, 0.34 * FW); g.quadraticCurveTo(0.85 * FW, 0.32 * FW, 0.9 * FW, 0.2 * FW); g.fill();
      break;
    case 'dizzy':
      stroke(6); [ex, ex2].forEach((x, k) => {
        g.beginPath();
        for (let a = 0; a < Math.PI * 5; a += 0.2) { const rr = 2 + a * 1.7, px = x + Math.cos(a * (k ? 1 : -1)) * rr, py = ey + Math.sin(a * (k ? 1 : -1)) * rr; if (a) g.lineTo(px, py); else g.moveTo(px, py); }
        g.stroke();
      });
      g.beginPath();
      for (let i = 0; i <= 16; i++) { const x = cx - 24 + i * 3, y = my + Math.sin(i * 0.9) * 5; if (i) g.lineTo(x, y); else g.moveTo(x, y); }
      g.stroke();
      break;
    case 'sad':
      glossyEye(g, ex, ey + 6, 20, 22); glossyEye(g, ex2, ey + 6, 20, 22);
      stroke(7); g.beginPath(); g.moveTo(ex - 22, ey - 18); g.lineTo(ex + 18, ey - 30); g.stroke();
      g.beginPath(); g.moveTo(ex2 + 22, ey - 18); g.lineTo(ex2 - 18, ey - 30); g.stroke();
      stroke(7); g.beginPath(); g.arc(cx, my + 16, 16, 1.2 * Math.PI, 1.8 * Math.PI); g.stroke();
      g.fillStyle = '#7fd0ff'; g.beginPath(); g.ellipse(ex - 6, ey + 40, 6, 10, 0, 0, Math.PI * 2); g.fill();
      break;
    case 'surprised':
      glossyEye(g, ex, ey, 24, 30); glossyEye(g, ex2, ey, 24, 30);
      g.fillStyle = '#3a1418'; g.beginPath(); g.ellipse(cx, my + 4, 11, 14, 0, 0, Math.PI * 2); g.fill();
      break;
    case 'sleepy':
      stroke(7); [ex, ex2].forEach((x) => { g.beginPath(); g.moveTo(x - 18, ey + 4); g.lineTo(x + 18, ey + 4); g.stroke(); });
      g.fillStyle = '#3a1418'; g.beginPath(); g.ellipse(cx, my, 8, 6, 0, 0, Math.PI * 2); g.fill();
      break;
    default: // idle
      glossyEye(g, ex, ey, 22, 28); glossyEye(g, ex2, ey, 22, 28);
      stroke(6); g.beginPath(); g.arc(cx - 9, my - 6, 9, 0.1 * Math.PI, 0.9 * Math.PI); g.stroke();
      g.beginPath(); g.arc(cx + 9, my - 6, 9, 0.1 * Math.PI, 0.9 * Math.PI); g.stroke();
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}
function faceTex(expr) { return FACE[expr] || (FACE[expr] = drawFace(expr)); }

/* ---------------- shared geometry ---------------- */
let G = null;
function geos() {
  if (G) return G;
  G = {
    body: new THREE.SphereGeometry(1, 40, 28),
    face: new THREE.SphereGeometry(1.012, 28, 20, Math.PI / 2 - 0.8, 1.6, 0.5, 1.5),
    ball: new THREE.SphereGeometry(1, 18, 12),
    cone: new THREE.ConeGeometry(0.32, 0.55, 14),
    stick: new THREE.CylinderGeometry(0.035, 0.035, 0.5, 6),
    curl: new THREE.TorusGeometry(0.22, 0.08, 8, 16, Math.PI * 1.5),
    star: (() => { const s = new THREE.Shape(); for (let i = 0; i < 10; i++) { const r = i % 2 ? 0.45 : 1, a = i / 10 * Math.PI * 2 + Math.PI / 2; if (i) s.lineTo(Math.cos(a) * r, Math.sin(a) * r); else s.moveTo(Math.cos(a) * r, Math.sin(a) * r); } return new THREE.ExtrudeGeometry(s, { depth: 0.3, bevelEnabled: false }); })(),
    shadow: new THREE.PlaneGeometry(1, 1),
  };
  return G;
}
let SHADOW_TEX = null;
function shadowTex() {
  if (SHADOW_TEX) return SHADOW_TEX;
  const c = newCanvas(64), g = c.getContext('2d');
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(0,0,0,0.75)'); gr.addColorStop(0.6, 'rgba(0,0,0,0.35)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  SHADOW_TEX = new THREE.CanvasTexture(c);
  return SHADOW_TEX;
}
const STAR_MAT = new THREE.MeshBasicMaterial({ color: 0xe9f4a4 });

/* ---------------- Pet ---------------- */
export class Pet {
  constructor(look, radius) {
    const g = geos();
    this.look = look; this.R = radius;
    const col = colorOf(look.color);
    this.root = new THREE.Group();
    this.hop = new THREE.Group(); this.root.add(this.hop);
    this.spin = new THREE.Group(); this.hop.add(this.spin);
    this.squash = new THREE.Group(); this.spin.add(this.squash);
    this.root.scale.setScalar(radius);

    this.bodyMat = new THREE.MeshStandardMaterial({ color: col.hex, roughness: 0.42, metalness: 0.0, emissive: col.hex, emissiveIntensity: 0.08 });
    this.deepMat = new THREE.MeshStandardMaterial({ color: col.deep, roughness: 0.6 });
    const body = new THREE.Mesh(g.body, this.bodyMat); body.position.y = 0.92; body.scale.set(1, 0.92, 1);
    this.squash.add(body); this.body = body;
    this.faceMat = new THREE.MeshBasicMaterial({ map: faceTex('idle'), transparent: true, depthWrite: false });
    const face = new THREE.Mesh(g.face, this.faceMat); face.renderOrder = 2; body.add(face);
    this.expr = 'idle';

    // hands (little nubs)
    this.hands = [-1, 1].map((s) => { const m = new THREE.Mesh(g.ball, this.bodyMat); m.scale.set(0.2, 0.22, 0.2); m.position.set(0.98 * s, 0.75, 0.15); this.squash.add(m); return m; });
    // feet (not squashed, they stay planted)
    this.feet = [-1, 1].map((s) => { const m = new THREE.Mesh(g.ball, this.deepMat); m.scale.set(0.26, 0.14, 0.34); m.position.set(0.42 * s, 0.1, 0.12); this.spin.add(m); return m; });
    // ears
    const top = new THREE.Group(); top.position.y = 1.72; this.squash.add(top); this.top = top;
    const E = look.ears;
    if (E === 'cat') [-1, 1].forEach((s) => { const m = new THREE.Mesh(g.cone, this.bodyMat); m.position.set(0.45 * s, -0.1, 0); m.rotation.z = -0.35 * s; top.add(m); });
    else if (E === 'bunny') [-1, 1].forEach((s) => { const m = new THREE.Mesh(g.ball, this.bodyMat); m.scale.set(0.16, 0.5, 0.12); m.position.set(0.3 * s, 0.25, -0.05); m.rotation.z = -0.18 * s; top.add(m); });
    else if (E === 'bear') [-1, 1].forEach((s) => { const m = new THREE.Mesh(g.ball, this.bodyMat); m.scale.setScalar(0.26); m.position.set(0.62 * s, -0.22, 0); top.add(m); });
    else if (E === 'sprout') {
      const st = new THREE.Mesh(g.stick, this.deepMat); st.position.y = 0.12; st.scale.y = 0.6; top.add(st);
      const leafMat = new THREE.MeshStandardMaterial({ color: 0x5ba87e, roughness: 0.5 });
      [-1, 1].forEach((s) => { const m = new THREE.Mesh(g.ball, leafMat); m.scale.set(0.22, 0.06, 0.12); m.position.set(0.18 * s, 0.3, 0); m.rotation.z = 0.5 * s; top.add(m); });
    } else if (E === 'antenna') {
      const st = new THREE.Mesh(g.stick, this.deepMat); st.position.y = 0.2; top.add(st);
      const bm = new THREE.Mesh(g.ball, new THREE.MeshBasicMaterial({ color: 0xe9f4a4 })); bm.scale.setScalar(0.12); bm.position.y = 0.48; top.add(bm); this.bulb = bm;
    }
    // tail
    if (look.tail === 'ball') { const m = new THREE.Mesh(g.ball, this.bodyMat); m.scale.setScalar(0.24); m.position.set(0, 0.5, -0.98); this.squash.add(m); this.tail = m; }
    else if (look.tail === 'curl') { const m = new THREE.Mesh(g.curl, this.deepMat); m.position.set(0, 0.62, -1.0); m.rotation.y = Math.PI / 2; this.squash.add(m); this.tail = m; }

    // dizzy stars
    this.stars = new THREE.Group(); this.stars.position.y = 2.0; this.stars.visible = false; this.hop.add(this.stars);
    for (let i = 0; i < 3; i++) { const s = new THREE.Mesh(g.star, STAR_MAT); s.scale.setScalar(0.16); this.stars.add(s); }

    // blob shadow (sibling of hop so it stays on the floor)
    this.shadow = new THREE.Mesh(g.shadow, new THREE.MeshBasicMaterial({ map: shadowTex(), transparent: true, depthWrite: false }));
    this.shadow.rotation.x = -Math.PI / 2; this.shadow.position.y = 0.02; this.shadow.scale.setScalar(2.4); this.root.add(this.shadow);

    // anim state
    this.t = Math.random() * 10; this.phase = 0; this.sq = 0; this.sqv = 0; this.stretch = 0;
    this.spinA = 0; this.spinV = 0; this.blinkT = 2 + Math.random() * 2; this.tempExpr = null; this.tempT = 0;
    this.yaw = 0; this.tilt = 0; this.perk = 0; this.fly = null; this.celebrate = 0; this.sulk = 0; this.jumpY = 0; this.jumpV = 0;
  }
  setExpr(e) { if (e !== this.expr) { this.expr = e; this.faceMat.map = faceTex(e); } }
  flash(expr, sec) { this.tempExpr = expr; this.tempT = sec; }
  kick(a) { this.sqv += a; }
  poke() { this.kick(-6); this.jumpV = Math.max(this.jumpV, 4.5); this.flash(Math.random() < 0.5 ? 'joy' : 'happy', 1.2); this.spinV += (Math.random() < 0.3 ? 14 : 0); }
  feint() { this.spinV = 22; }
  jump(v) { if (this.jumpY <= 0.001) this.jumpV = v; }
  launch(dx, dz) { const l = Math.hypot(dx, dz) || 1; this.fly = { vx: dx / l * 2.2, vz: dz / l * 2.2, vy: 4.2, t: 0, rot: (Math.random() < 0.5 ? -1 : 1) * 9 }; this.setExpr('surprised'); }
  resetFly() { this.fly = null; this.root.visible = true; this.hop.position.set(0, 0, 0); this.hop.rotation.set(0, 0, 0); this.shadow.visible = true; }
  setYaw(y) { this.yaw = y; }

  /** s: {speed 0..1, act, stun, edge 0..1, mood expr or null, dt} */
  update(dt, s) {
    this.t += dt;
    const act = s.act || 'idle';
    if (this.fly) {
      const f = this.fly; f.t += dt; f.vy -= 9.8 * dt;
      this.root.position.x += f.vx * dt * this.R * 1.6; this.root.position.z += f.vz * dt * this.R * 1.6;
      this.hop.position.y += f.vy * dt; this.hop.rotation.x += f.rot * dt * 0.6; this.hop.rotation.z += f.rot * dt * 0.3;
      this.shadow.visible = false;
      this.squash.scale.set(0.9, 1.15, 0.9);
      return;
    }
    // expression
    let expr = s.mood || 'idle';
    if (this.tempT > 0) { this.tempT -= dt; expr = this.tempExpr; }
    if (expr === 'idle') { this.blinkT -= dt; if (this.blinkT < 0) { expr = 'blink'; if (this.blinkT < -0.12) this.blinkT = 2 + Math.random() * 3; } }
    this.setExpr(expr);

    // squash spring
    const target = act === 'brace' ? -0.24 : (this.sulk > 0 ? -0.12 : 0);
    this.sqv += ((target - this.sq) * 140 - this.sqv * 11) * dt;
    this.sq += this.sqv * dt;
    const breathe = Math.sin(this.t * 2.6) * 0.025;
    const sp = Math.min(1, s.speed || 0);
    this.stretch += ((act === 'dash' ? 0.32 : sp * 0.08) - this.stretch) * Math.min(1, dt * 14);
    const y = 1 + this.sq + breathe, xz = 1 - (this.sq + breathe) * 0.55;
    this.squash.scale.set(xz * (1 - this.stretch * 0.25), y * (1 - this.stretch * 0.2), xz * (1 + this.stretch));

    // hop while moving
    let hopY = 0;
    if (sp > 0.05 && act !== 'brace' && act !== 'stun') {
      const prev = this.phase; this.phase += dt * (9 + sp * 9);
      if (Math.floor(prev / Math.PI) !== Math.floor(this.phase / Math.PI)) this.kick(-1.8 * sp);
      hopY = Math.abs(Math.sin(this.phase)) * 0.22 * sp;
      this.feet[0].position.z = 0.12 + Math.sin(this.phase) * 0.22; this.feet[1].position.z = 0.12 - Math.sin(this.phase) * 0.22;
    } else {
      this.feet[0].position.z += (0.12 - this.feet[0].position.z) * 0.2; this.feet[1].position.z += (0.12 - this.feet[1].position.z) * 0.2;
    }
    const spread = act === 'brace' ? 0.62 : 0.42;
    this.feet[0].position.x += (-spread - this.feet[0].position.x) * 0.3; this.feet[1].position.x += (spread - this.feet[1].position.x) * 0.3;

    // celebrate: repeated jumps with arms up
    if (this.celebrate > 0) { this.celebrate -= dt; if (this.jumpY <= 0.001) { this.jumpV = 5.2; this.kick(-4); } }
    if (this.sulk > 0) this.sulk -= dt;
    if (this.jumpV !== 0 || this.jumpY > 0) {
      this.jumpV -= 18 * dt; this.jumpY += this.jumpV * dt;
      if (this.jumpY <= 0) { this.jumpY = 0; if (this.jumpV < -2) this.kick(this.jumpV * 0.8); this.jumpV = 0; }
    }
    this.hop.position.y = hopY + this.jumpY;
    const shadowK = 1 / (1 + this.hop.position.y * 0.8);
    this.shadow.scale.setScalar(2.4 * shadowK); this.shadow.material.opacity = shadowK;

    // hands
    const up = this.celebrate > 0 ? 1 : 0;
    for (let i = 0; i < 2; i++) {
      const sgn = i ? 1 : -1, h = this.hands[i];
      const wave = up ? 0.55 + Math.sin(this.t * 18 + i) * 0.15 : (sp > 0.05 ? Math.sin(this.phase + i * Math.PI) * 0.1 : Math.sin(this.t * 2 + i) * 0.03);
      h.position.y = 0.75 + wave + (act === 'brace' ? -0.15 : 0);
      h.position.x = 0.98 * sgn * (act === 'brace' ? 1.1 : 1);
      h.position.z = act === 'dash' ? 0.5 : 0.15;
    }
    if (this.tail) this.tail.rotation.z = Math.sin(this.t * (sp > 0.05 ? 16 : 4)) * 0.4;
    if (this.bulb) this.bulb.scale.setScalar(0.12 + Math.sin(this.t * 6) * 0.02);

    // spin (feint, poke)
    if (act === 'feint' && this.spinV < 1) this.spinV = 22;
    this.spinA += this.spinV * dt; this.spinV *= Math.pow(0.02, dt);
    if (this.spinV < 0.6) { const n = Math.round(this.spinA / (Math.PI * 2)) * Math.PI * 2; this.spinA += (n - this.spinA) * Math.min(1, dt * 10); this.spinV = 0; }
    this.spin.rotation.y = this.spinA;
    // stun wobble + stars
    const stun = act === 'stun';
    this.stars.visible = stun;
    if (stun) {
      this.spin.rotation.z = Math.sin(this.t * 9) * 0.12;
      for (let i = 0; i < 3; i++) { const a = this.t * 5 + i * 2.094; this.stars.children[i].position.set(Math.cos(a) * 0.75, Math.sin(this.t * 7 + i) * 0.08, Math.sin(a) * 0.75); this.stars.children[i].rotation.y = a; }
    } else this.spin.rotation.z *= 0.8;
    // head tilt (confused) and ears perking up (listening)
    if (this.tilt > 0) { this.tilt -= dt; this.squash.rotation.z += (0.3 * Math.min(1, this.tilt * 3) - this.squash.rotation.z) * Math.min(1, dt * 10); }
    else this.squash.rotation.z *= 0.85;
    if (this.perk > 0) this.perk -= dt;
    const ey = 1 + Math.max(0, this.perk) * 0.5 * Math.abs(Math.sin(this.t * 14)) + Math.max(0, this.perk) * 0.3;
    this.top.scale.set(1, ey, 1);
    // lean toward motion, lean back when scared at edge
    this.squash.rotation.x = sp * 0.18 - (s.edge || 0) * 0.15 + (act === 'dash' ? 0.2 : 0);
    // yaw (smooth)
    let dy = this.yaw - this.root.rotation.y; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.root.rotation.y += dy * Math.min(1, dt * 12);
  }
  dispose() {
    this.root.removeFromParent();
    this.bodyMat.dispose(); this.deepMat.dispose(); this.faceMat.dispose(); this.shadow.material.dispose();
  }
}

/* ---------------- Egg ---------------- */
export class Egg {
  constructor(radius) {
    const g = geos();
    this.R = radius; this.cracks = 0;
    this.canvas = newCanvas(256, 128);
    this.tex = new THREE.CanvasTexture(this.canvas); this.tex.colorSpace = THREE.SRGBColorSpace;
    this.paint();
    this.root = new THREE.Group(); this.root.scale.setScalar(radius);
    this.pivot = new THREE.Group(); this.root.add(this.pivot);
    this.mat = new THREE.MeshStandardMaterial({ map: this.tex, roughness: 0.35, emissive: 0xffffff, emissiveIntensity: 0.06 });
    this.mesh = new THREE.Mesh(g.body, this.mat); this.mesh.scale.set(0.95, 1.22, 0.95); this.mesh.position.y = 1.22; this.pivot.add(this.mesh);
    this.shadow = new THREE.Mesh(g.shadow, new THREE.MeshBasicMaterial({ map: shadowTex(), transparent: true, depthWrite: false }));
    this.shadow.rotation.x = -Math.PI / 2; this.shadow.position.y = 0.02; this.shadow.scale.setScalar(2.6); this.root.add(this.shadow);
    this.wob = 0; this.wobV = 0; this.t = 0; this.idleT = 2;
    this.halves = null;
  }
  paint() {
    const c = this.canvas, g = c.getContext('2d');
    g.fillStyle = '#f6f4ea'; g.fillRect(0, 0, 256, 128);
    const spots = [[30, 40, 14, '#e9f4a4'], [90, 70, 10, '#9eadff'], [150, 34, 16, '#e9f4a4'], [200, 84, 12, '#96e6b8'], [240, 40, 9, '#ff9aae'], [60, 96, 9, '#ff9aae'], [120, 104, 12, '#e9f4a4'], [180, 20, 8, '#9eadff']];
    for (const [x, y, r, col] of spots) { g.fillStyle = col; g.beginPath(); g.ellipse(x, y, r, r * 1.2, 0, 0, Math.PI * 2); g.fill(); }
    g.strokeStyle = '#2a2a2a'; g.lineWidth = 3; g.lineJoin = 'round';
    const zig = (y0, x0, x1, n) => { g.beginPath(); for (let i = 0; i <= n; i++) { const x = x0 + (x1 - x0) * i / n, y = y0 + (i % 2 ? -7 : 7); if (i) g.lineTo(x, y); else g.moveTo(x, y); } g.stroke(); };
    if (this.cracks >= 1) zig(58, 40, 100, 6);
    if (this.cracks >= 2) zig(60, 100, 170, 7);
    if (this.cracks >= 3) { zig(56, 170, 256, 8); zig(56, 0, 40, 4); }
    this.tex.needsUpdate = true;
  }
  tap() { this.wobV += 14 * (Math.random() < 0.5 ? -1 : 1); if (this.cracks < 3) { this.cracks++; this.paint(); } return this.cracks; }
  burst(scene) {
    const g = geos();
    this.mesh.visible = false; this.shadow.visible = false;
    this.halves = [0, 1].map((k) => {
      const m = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 12, 0, Math.PI * 2, k ? Math.PI / 2 : 0, Math.PI / 2), this.mat);
      m.material.side = THREE.DoubleSide;
      m.scale.set(0.95 * this.R, 1.22 * this.R, 0.95 * this.R);
      m.position.copy(this.root.position); m.position.y = 1.22 * this.R;
      scene.add(m);
      return { m, vx: (k ? -1 : 1) * 1.2, vy: k ? 1.5 : 4.5, vz: 0.6, rx: (k ? 1 : -1) * 3 };
    });
    void g;
  }
  update(dt) {
    this.t += dt;
    this.idleT -= dt;
    if (this.idleT < 0 && !this.halves) { this.idleT = 1.6 + Math.random(); this.wobV += 5 * (Math.random() < 0.5 ? -1 : 1); }
    this.wobV += (-this.wob * 160 - this.wobV * 7) * dt; this.wob += this.wobV * dt;
    this.pivot.rotation.z = this.wob * 0.12;
    this.pivot.position.y = Math.abs(Math.sin(this.t * 3)) * 0.04;
    if (this.halves) for (const h of this.halves) {
      h.vy -= 12 * dt; h.m.position.x += h.vx * dt; h.m.position.y += h.vy * dt; h.m.position.z += h.vz * dt; h.m.rotation.z += h.rx * dt;
      const s = Math.max(0, h.m.scale.x - dt * 0.4); h.m.scale.multiplyScalar(s / (h.m.scale.x || 1));
    }
  }
  dispose() { this.root.removeFromParent(); if (this.halves) this.halves.forEach((h) => { h.m.removeFromParent(); h.m.geometry.dispose(); }); this.mat.dispose(); this.tex.dispose(); }
}
