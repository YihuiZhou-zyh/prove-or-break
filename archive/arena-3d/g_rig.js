// 破壁 Breaker: procedural articulated humanoid rig (shared by player, sentinels, boss) + player animation.
// Hierarchy (all Groups pivot at joints):
// root > body > pivot(roll centre) > frame > hips > { spine > chest > { neck > head, armL/R(shoulder) > fore(elbow) > hand(wrist) > grip },
//                                                     legL/R(hip) > shin(knee) > foot(ankle) }, chest > cape segments
import * as THREE from 'three';

const TAU = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const ease = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const easeOut = (t) => 1 - Math.pow(1 - clamp(t, 0, 1), 3);

// ---------------------------------------------------------------- shared geometry / materials
const GC = new Map();
const geo = (key, make) => { let g = GC.get(key); if (!g) { g = make(); GC.set(key, g); } return g; };
// bevelled box: rounded-rect extrusion, centred
function bbox(w, h, d, r = 0.02) {
  return geo(`bb${w}|${h}|${d}|${r}`, () => {
    const s = new THREE.Shape(); const x = -w / 2 + r, y = -h / 2 + r, W = w - 2 * r, H = h - 2 * r;
    s.moveTo(x, y); s.lineTo(x + W, y); s.lineTo(x + W, y + H); s.lineTo(x, y + H); s.lineTo(x, y);
    const g = new THREE.ExtrudeGeometry(s, { depth: Math.max(0.001, d - 2 * r), bevelEnabled: true, bevelThickness: r, bevelSize: r, bevelSegments: 2, curveSegments: 2 });
    g.translate(0, 0, -(d - 2 * r) / 2); g.computeVertexNormals(); return g;
  });
}
// tapered limb (lathe) hanging down from its joint: radius r0 at top, r1 at bottom, length L
function limb(r0, r1, L) {
  return geo(`lb${r0}|${r1}|${L}`, () => {
    const p = [new THREE.Vector2(0, 0.02), new THREE.Vector2(r0 * 0.85, 0.01), new THREE.Vector2(r0, -L * 0.12), new THREE.Vector2(lerp(r0, r1, 0.5) * 1.06, -L * 0.5), new THREE.Vector2(r1, -L * 0.9), new THREE.Vector2(r1 * 0.7, -L), new THREE.Vector2(0, -L - 0.01)];
    return new THREE.LatheGeometry(p, 10);
  });
}
function torsoGeo(b) {
  return geo(`torso${b}`, () => {
    const pts = [[0.0, -0.02], [0.125, 0], [0.135, 0.08], [0.15, 0.18], [0.185, 0.3], [0.2, 0.4], [0.19, 0.47], [0.14, 0.52], [0.06, 0.55], [0, 0.55]];
    const g = new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(r * b, y)), 14); g.scale(1, 1, 0.68); return g;
  });
}
function bladeGeo(len, wid) {
  return geo(`blade${len}|${wid}`, () => {
    const s = new THREE.Shape(); s.moveTo(-wid / 2, 0); s.lineTo(wid / 2, 0); s.lineTo(wid * 0.42, len * 0.82); s.lineTo(0, len); s.lineTo(-wid * 0.42, len * 0.82); s.lineTo(-wid / 2, 0);
    const g = new THREE.ExtrudeGeometry(s, { depth: 0.008, bevelEnabled: true, bevelThickness: 0.006, bevelSize: 0.006, bevelSegments: 1, curveSegments: 1 });
    g.translate(0, 0, -0.004); g.rotateX(Math.PI / 2); return g; // blade now runs along +z
  });
}
const MC = new Map();
function rimify(m, rim) {
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uRim = { value: new THREE.Color(rim) };
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform vec3 uRim;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance += uRim * pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 3.0);');
  };
  m.customProgramCacheKey = () => 'rim' + rim;
  return m;
}
function stdMat(hex, rough, metal, rim = 0x6a6a6a) {
  const k = `${hex}|${rough}|${metal}|${rim}`; let m = MC.get(k);
  if (!m) { m = rimify(new THREE.MeshStandardMaterial({ color: hex, roughness: rough, metalness: metal }), rim); MC.set(k, m); }
  return m;
}
function glow(hex, k) { const key = `g${hex}|${k}`; let m = MC.get(key); if (!m) { m = new THREE.MeshBasicMaterial({ color: new THREE.Color(hex).multiplyScalar(k) }); MC.set(key, m); } return m; }

// ---------------------------------------------------------------- builder
// o: { scale, bulk, armor, trim, accent, accentK, rough, metal, weapon: 'sword'|'spear'|'none', weaponColor, helm: 'visor'|'box'|'horned', cape, rim }
export function buildHumanoid(o) {
  const b = o.bulk || 1;
  const armorMat = rimify(new THREE.MeshStandardMaterial({ color: o.armor ?? 0x262626, roughness: o.rough ?? 0.55, metalness: o.metal ?? 0.45, emissive: new THREE.Color(0) }), o.rim ?? 0x6a6a6a);
  const trimMat = stdMat(o.trim ?? 0x3a3a3a, 0.35, 0.7, o.rim ?? 0x6a6a6a);
  const darkMat = stdMat(0x111111, 0.85, 0.1, 0x3a3a3a);
  const accentMat = new THREE.MeshStandardMaterial({ color: 0x050505, emissive: new THREE.Color(o.accent ?? 0x5ba87e), emissiveIntensity: o.accentK ?? 2.4, roughness: 0.3 });
  const M = (g, mat, parent, x = 0, y = 0, z = 0, shadow = false) => { const m = new THREE.Mesh(g, mat); m.position.set(x, y, z); m.castShadow = shadow; parent.add(m); return m; };
  const G = (parent, x = 0, y = 0, z = 0) => { const g = new THREE.Group(); g.position.set(x, y, z); parent.add(g); return g; };

  const root = new THREE.Group(); const body = G(root); const pivot = G(body, 0, 0.55, 0); const frame = G(pivot, 0, -0.55, 0);
  const hips = G(frame, 0, 0.98, 0);
  M(bbox(0.3 * b, 0.16, 0.2 * b, 0.04), darkMat, hips, 0, -0.02, 0);
  // belt + buckle + tassets
  M(geo(`belt${b}`, () => { const g = new THREE.CylinderGeometry(0.155 * b, 0.16 * b, 0.06, 14, 1); g.scale(1, 1, 0.72); return g; }), trimMat, hips, 0, 0.06, 0);
  M(bbox(0.06, 0.05, 0.02, 0.008), o.lime ? glow(0xe9f4a4, 1.6) : trimMat, hips, 0, 0.06, 0.118 * b);
  for (const s of [-1, 1]) { const t = M(bbox(0.13 * b, 0.17, 0.03, 0.012), armorMat, hips, s * 0.1 * b, -0.08, 0.1 * b); t.rotation.x = -0.12; t.rotation.z = s * 0.08; }
  const tb = M(bbox(0.2 * b, 0.18, 0.03, 0.012), armorMat, hips, 0, -0.08, -0.105 * b); tb.rotation.x = 0.12;

  const spine = G(hips, 0, 0.08, 0);
  const chest = G(spine, 0, 0.0, 0);
  M(torsoGeo(b), armorMat, chest, 0, 0, 0, true);
  // chest plate + abdominal plates + accent line
  const plate = M(bbox(0.3 * b, 0.2, 0.06, 0.025), trimMat, chest, 0, 0.36, 0.105 * b); plate.rotation.x = -0.08;
  for (let i = 0; i < 2; i++) M(bbox(0.19 * b, 0.055, 0.04, 0.015), armorMat, chest, 0, 0.13 + i * 0.07, 0.092 * b);
  M(bbox(0.022, 0.16, 0.012, 0.004), accentMat, chest, 0, 0.36, 0.14 * b);
  M(bbox(0.16 * b, 0.016, 0.012, 0.004), accentMat, chest, 0, 0.43, 0.135 * b);
  // back plate
  M(bbox(0.28 * b, 0.26, 0.05, 0.02), trimMat, chest, 0, 0.33, -0.1 * b);

  const neck = G(chest, 0, 0.53, 0);
  M(limb(0.05 * b, 0.055 * b, 0.08), darkMat, neck, 0, 0.08, 0);
  const head = G(neck, 0, 0.07, 0);
  const helm = o.helm || 'visor';
  if (helm === 'box') { M(bbox(0.22, 0.24, 0.24, 0.04), armorMat, head, 0, 0.12, 0, true); M(bbox(0.17, 0.035, 0.02, 0.008), accentMat, head, 0, 0.13, 0.122); }
  else {
    const hg = geo('helm', () => { const g = new THREE.SphereGeometry(0.118, 16, 12); g.scale(0.95, 1.12, 1.05); return g; });
    M(hg, armorMat, head, 0, 0.12, 0, true);
    // face plate (dark), visor slit (accent), crest
    const fp = M(bbox(0.15, 0.13, 0.04, 0.015), darkMat, head, 0, 0.1, 0.095); fp.rotation.x = 0.1;
    M(bbox(0.15, 0.022, 0.02, 0.006), accentMat, head, 0, 0.135, 0.118);
    M(bbox(0.02, 0.1, 0.2, 0.008), trimMat, head, 0, 0.245, -0.01);
    if (helm === 'horned') for (const s of [-1, 1]) { const h = M(geo('horn', () => new THREE.ConeGeometry(0.035, 0.22, 6)), accentMat, head, s * 0.1, 0.24, -0.02); h.rotation.z = -s * 0.55; }
  }
  // arms
  const mkArm = (s) => {
    const sh = G(chest, s * 0.215 * b, 0.45, 0);
    const pauld = M(geo(`pauld${b}`, () => { const g = new THREE.SphereGeometry(0.1 * b, 12, 8, 0, TAU, 0, Math.PI * 0.55); g.scale(1.15, 0.9, 1.05); return g; }), trimMat, sh, s * 0.03 * b, 0.02, 0, true);
    pauld.rotation.z = -s * 0.35;
    M(bbox(0.02, 0.012, 0.15 * b, 0.004), accentMat, sh, s * 0.075 * b, 0.075, 0).rotation.z = -s * 0.5;
    M(limb(0.058 * b, 0.048 * b, 0.27), armorMat, sh, 0, 0, 0, true);
    const fore = G(sh, 0, -0.285, 0);
    M(geo(`elbow${b}`, () => new THREE.SphereGeometry(0.048 * b, 8, 6)), trimMat, fore, 0, 0, 0);
    M(limb(0.047 * b, 0.036 * b, 0.25), darkMat, fore, 0, 0, 0);
    M(bbox(0.085 * b, 0.13, 0.08 * b, 0.02), armorMat, fore, 0, -0.14, 0);
    const hand = G(fore, 0, -0.265, 0);
    M(bbox(0.07 * b, 0.09, 0.075 * b, 0.02), darkMat, hand, 0, -0.04, 0.005);
    const grip = G(hand, 0, -0.05, 0.0);
    return { sh, fore, hand, grip };
  };
  const L = mkArm(1), R = mkArm(-1);
  // legs
  const mkLeg = (s) => {
    const hip = G(hips, s * 0.095 * b, -0.04, 0);
    M(limb(0.078 * b, 0.058 * b, 0.43), darkMat, hip, 0, 0, 0, true);
    M(bbox(0.12 * b, 0.2, 0.06, 0.02), armorMat, hip, 0, -0.17, 0.05 * b);
    const shin = G(hip, 0, -0.44, 0);
    M(bbox(0.09 * b, 0.08, 0.05, 0.02), trimMat, shin, 0, 0.0, 0.055 * b); // knee cop
    M(limb(0.055 * b, 0.042 * b, 0.41), darkMat, shin, 0, 0, 0, true);
    M(bbox(0.1 * b, 0.26, 0.05, 0.02), armorMat, shin, 0, -0.18, 0.04 * b); // greave
    const foot = G(shin, 0, -0.43, 0);
    M(bbox(0.1 * b, 0.075, 0.24 * b, 0.025), armorMat, foot, 0, -0.06, 0.05 * b);
    M(bbox(0.1 * b, 0.02, 0.24 * b, 0.006), darkMat, foot, 0, -0.1, 0.05 * b);
    return { hip, shin, foot };
  };
  const LL = mkLeg(1), RL = mkLeg(-1);
  // weapon
  const tip = new THREE.Object3D(), base = new THREE.Object3D(); R.grip.add(tip); R.grip.add(base);
  if (o.weapon === 'sword') {
    const g = R.grip;
    M(geo('pommel', () => new THREE.SphereGeometry(0.03, 8, 6)), trimMat, g, 0, 0, -0.11);
    M(geo('sgrip', () => { const c = new THREE.CylinderGeometry(0.018, 0.02, 0.17, 8); c.rotateX(Math.PI / 2); return c; }), darkMat, g, 0, 0, -0.02);
    M(bbox(0.22, 0.03, 0.04, 0.012), trimMat, g, 0, 0, 0.07);
    M(bbox(0.05, 0.05, 0.05, 0.015), o.lime ? glow(0xe9f4a4, 1.4) : trimMat, g, 0, 0, 0.07);
    const bl = M(bladeGeo(0.92, 0.075), stdMat(0x3a3a3a, 0.25, 0.9, 0x9a9a9a), g, 0, 0, 0.09, true);
    // edge highlights + fuller
    for (const s of [-1, 1]) { const e = M(geo('edge', () => { const c = new THREE.BoxGeometry(0.006, 0.026, 0.76); return c; }), glow(o.weaponColor ?? 0xffffff, 2.4), g, s * 0.034, 0, 0.47); e.rotation.y = s * 0.012; }
    M(geo('fuller', () => new THREE.BoxGeometry(0.012, 0.03, 0.6)), glow(o.accent ?? 0x5ba87e, 1.8), g, 0, 0, 0.42);
    bl.castShadow = true; tip.position.set(0, 0, 1.0); base.position.set(0, 0, 0.14);
  } else if (o.weapon === 'spear') {
    const g = R.grip;
    M(geo('shaft', () => { const c = new THREE.CylinderGeometry(0.018, 0.018, 1.7, 6); c.rotateX(Math.PI / 2); return c; }), darkMat, g, 0, 0, 0.35);
    M(geo('spearhead', () => { const c = new THREE.ConeGeometry(0.05, 0.32, 4); c.rotateX(Math.PI / 2); return c; }), accentMat, g, 0, 0, 1.36);
    tip.position.set(0, 0, 1.5); base.position.set(0, 0, 0.3);
  } else { M(geo(`fist${b}`, () => new THREE.SphereGeometry(0.065 * b, 8, 6)), trimMat, L.hand, 0, -0.05, 0); M(geo(`fist${b}`, () => new THREE.SphereGeometry(0.065 * b, 8, 6)), trimMat, R.hand, 0, -0.05, 0); }
  // cape (lagged segment chain)
  const cape = [];
  if (o.cape) {
    let parent = G(chest, 0, 0.5, -0.13 * b); const capeMat = stdMat(0x1a1a1a, 0.95, 0, 0x4a4a4a);
    const edgeMat = glow(o.accent ?? 0x5ba87e, 1.2);
    for (let i = 0; i < 5; i++) {
      const seg = G(parent, 0, i === 0 ? 0 : -0.15, 0); const w0 = 0.34 - i * 0.025, w1 = 0.34 - (i + 1) * 0.025;
      M(geo(`cape${i}`, () => { const s = new THREE.Shape(); s.moveTo(-w0 / 2, 0); s.lineTo(w0 / 2, 0); s.lineTo(w1 / 2, -0.155); s.lineTo(-w1 / 2, -0.155); s.lineTo(-w0 / 2, 0); const g = new THREE.ShapeGeometry(s); return g; }), capeMat, seg, 0, 0, 0, i < 3).material.side = THREE.DoubleSide;
      if (i === 4) M(bbox(w1, 0.012, 0.01, 0.003), edgeMat, seg, 0, -0.155, 0);
      cape.push(seg); parent = seg;
    }
  }
  root.scale.setScalar(o.scale || 1);
  const h = { root, body, pivot, frame, hips, spine, chest, neck, head, armL: L.sh, armR: R.sh, foreL: L.fore, foreR: R.fore, handL: L.hand, handR: R.hand, legL: LL.hip, legR: RL.hip, shinL: LL.shin, shinR: RL.shin, footL: LL.foot, footR: RL.foot,
    tip, base, cape, capeRot: new Float32Array(cape.length), bodyMat: armorMat, accentMat, flash: 0, wristRest: o.weapon === 'spear' ? 1.25 : o.weapon === 'sword' ? 0.95 : 0.2 };
  h.joints = [h.body, h.hips, h.spine, h.chest, h.neck, h.head, h.armL, h.armR, h.foreL, h.foreR, h.handL, h.handR, h.legL, h.legR, h.shinL, h.shinR, h.footL, h.footR];
  h.prev = new Float32Array(h.joints.length * 3 + 4); h.prevInit = false;
  return h;
}

// ---------------------------------------------------------------- generic locomotion (sentinels/boss; player uses animatePlayer)
export function poseLoco(h, ph, amt, t) {
  const s = Math.sin(ph), c = Math.cos(ph);
  h.legL.rotation.set(s * 0.8 * amt - 0.04, 0, 0.03); h.legR.rotation.set(-s * 0.8 * amt - 0.04, 0, -0.03);
  h.shinL.rotation.set(0.12 + Math.max(0, -c) * 1.1 * amt, 0, 0); h.shinR.rotation.set(0.12 + Math.max(0, c) * 1.1 * amt, 0, 0);
  h.footL.rotation.set(-(h.legL.rotation.x + h.shinL.rotation.x) * 0.7, 0, 0); h.footR.rotation.set(-(h.legR.rotation.x + h.shinR.rotation.x) * 0.7, 0, 0);
  h.armL.rotation.set(-s * 0.65 * amt, 0, 0.12); h.armR.rotation.set(s * 0.65 * amt - 0.2, 0, -0.12);
  h.foreL.rotation.set(-0.25 - 0.5 * amt - Math.max(0, s) * 0.4 * amt, 0, 0); h.foreR.rotation.set(-0.35 - 0.5 * amt - Math.max(0, -s) * 0.4 * amt, 0, 0);
  h.handL.rotation.set(0, 0, 0); h.handR.rotation.set(h.wristRest, 0, 0);
  h.body.position.set(0, (Math.abs(c) * 0.07 - 0.03) * amt + Math.sin(t * 2.2) * 0.008 * (1 - amt), 0);
  h.body.rotation.set(0, 0, 0); h.pivot.rotation.set(0, 0, 0);
  h.spine.rotation.set(0.18 * amt + Math.sin(t * 2.2) * 0.02, -s * 0.12 * amt, 0); h.chest.rotation.set(0, -s * 0.12 * amt, 0); h.chest.scale.set(1, 1 + Math.sin(t * 2.2) * 0.012, 1);
  h.hips.rotation.set(0, s * 0.12 * amt, 0); h.neck.rotation.set(0, 0, 0); h.head.rotation.set(-0.15 * amt, 0, 0);
}

// ---------------------------------------------------------------- player animation (drives joints from the gameplay state machine)
// P: player state; A: current attack def or null; dt: game dt; t: game time
const S = { amt: 0, lean: 0, turn: 0, prevYaw: 0, prevSpeed: 0 };
function ph3(n, w, s, uw, us, ur) { return lerp(lerp(lerp(n, w, uw), s, us), n, ur); }
export function animatePlayer(h, P, A, dt, t) {
  const R = (o, x, y, z) => o.rotation.set(x, y, z);
  // smoothed drivers
  const yawRate = dt > 0 ? clamp(((P.yaw - S.prevYaw + Math.PI * 3) % TAU - Math.PI) / dt, -8, 8) : 0; S.prevYaw = P.yaw;
  const accel = dt > 0 ? clamp((P.speed - S.prevSpeed) / dt, -30, 30) : 0; S.prevSpeed = P.speed;
  const k8 = 1 - Math.exp(-dt * 8);
  S.turn += (yawRate - S.turn) * k8; S.lean += (accel - S.lean) * k8;
  const amt = clamp(P.speed / 5.6, 0, 1.7); S.amt += (amt - S.amt) * (1 - Math.exp(-dt * 10));
  const a = Math.min(1, S.amt), sp = clamp(S.amt - 1, 0, 0.7) / 0.7; // sprint factor
  const s = Math.sin(P.ph), c = Math.cos(P.ph);
  const breathe = Math.sin(t * 2.1), shift = Math.sin(t * 0.7);
  let rate = 16;

  // ---- base: idle / run / sprint
  const stride = 0.75 + 0.35 * sp;
  R(h.legL, s * stride * a - 0.06 * (1 - a), 0, 0.05 * (1 - a)); R(h.legR, -s * stride * a - 0.02 * (1 - a), 0, -0.05 * (1 - a));
  R(h.shinL, 0.18 * (1 - a) + (0.15 + Math.max(0, -c) * (1.2 + 0.5 * sp)) * a, 0, 0); R(h.shinR, 0.12 * (1 - a) + (0.15 + Math.max(0, c) * (1.2 + 0.5 * sp)) * a, 0, 0);
  R(h.footL, -(h.legL.rotation.x + h.shinL.rotation.x) * 0.8, 0, 0); R(h.footR, -(h.legR.rotation.x + h.shinR.rotation.x) * 0.8, 0, 0);
  R(h.armL, -s * (0.6 + 0.4 * sp) * a + 0.05, 0, 0.14 - 0.05 * a); R(h.foreL, -0.3 - (0.5 + Math.max(0, s) * 0.6) * a, 0, 0); R(h.handL, 0, 0, 0);
  R(h.armR, s * 0.45 * a - 0.15 * (1 - a) - 0.1, 0, -0.16); R(h.foreR, -0.5 - 0.4 * a, 0, 0); R(h.handR, 0.95 - 0.2 * a, 0, 0);
  const leanF = 0.1 * a + 0.22 * sp + clamp(S.lean, -12, 12) * 0.012;
  R(h.hips, 0, s * 0.14 * a, shift * 0.035 * (1 - a));
  R(h.spine, leanF + breathe * 0.012 * (1 - a), 0, -shift * 0.03 * (1 - a));
  R(h.chest, breathe * 0.015, -s * 0.22 * a, 0); h.chest.scale.set(1 + breathe * 0.01, 1 + breathe * 0.014, 1 + breathe * 0.012);
  R(h.neck, 0, 0, 0); R(h.head, -leanF * 0.8, s * 0.08 * a, 0); // head stabilised against torso
  R(h.body, 0, 0, clamp(-S.turn * 0.05 * a, -0.3, 0.3)); // lean into turns
  h.body.position.set(shift * 0.02 * (1 - a), (Math.abs(c) * 0.075 - 0.035) * a - 0.02 * (1 - a), 0);
  let pivotX = 0;

  // ---- attacks
  if (A && (P.state === 'attack' || P.state === 'heavy')) {
    const T = P.t, hit = A.hit;
    const uw = ease(T / (hit * 0.62)), us = easeOut((T - hit * 0.62) / (hit * 0.38 + 0.03)), ur = ease((T - hit - 0.06) / Math.max(0.1, A.dur - hit - 0.06));
    if (us > 0 && us < 1) rate = 40;
    const st = 1 - ur; // stance weight
    // feet step into the lunge
    R(h.legL, lerp(h.legL.rotation.x, -0.55, st), 0, 0.04); R(h.shinL, lerp(h.shinL.rotation.x, 0.45, st), 0, 0);
    R(h.legR, lerp(h.legR.rotation.x, 0.42, st), 0, -0.04); R(h.shinR, lerp(h.shinR.rotation.x, 0.3, st), 0, 0);
    R(h.footL, -(h.legL.rotation.x + h.shinL.rotation.x) * 0.9, 0, 0); R(h.footR, -(h.legR.rotation.x + h.shinR.rotation.x) * 0.9, 0, 0);
    h.body.position.y = lerp(h.body.position.y, -0.07, st); h.body.rotation.z = 0;
    if (A.kind === 'R') { // forehand horizontal: wind right, cut across to the left
      R(h.chest, 0, ph3(0, -0.95, 1.0, uw, us, ur), 0); R(h.spine, ph3(0.05, 0.0, 0.2, uw, us, ur), ph3(0, -0.35, 0.4, uw, us, ur), 0);
      R(h.armR, ph3(-0.3, -1.25, -1.5, uw, us, ur), 0, ph3(-0.15, -1.25, 0.55, uw, us, ur)); R(h.foreR, ph3(-0.6, -1.5, -0.1, uw, us, ur), 0, 0); R(h.handR, ph3(0.95, 1.1, 1.5, uw, us, ur), ph3(0, 0.3, -0.4, uw, us, ur), 0);
      R(h.armL, ph3(0, -0.6, -0.3, uw, us, ur), 0, ph3(0.15, 0.5, 0.9, uw, us, ur)); R(h.foreL, ph3(-0.4, -1.4, -0.6, uw, us, ur), 0, 0);
    } else if (A.kind === 'L') { // backhand: blade loaded across the chest, released outward to the right
      R(h.chest, 0, ph3(0, 0.95, -1.0, uw, us, ur), 0); R(h.spine, ph3(0.05, 0.05, 0.2, uw, us, ur), ph3(0, 0.35, -0.4, uw, us, ur), 0);
      R(h.armR, ph3(-0.3, -1.3, -1.45, uw, us, ur), 0, ph3(-0.15, 0.85, -1.3, uw, us, ur)); R(h.foreR, ph3(-0.6, -1.7, -0.1, uw, us, ur), 0, 0); R(h.handR, ph3(0.95, 1.3, 1.5, uw, us, ur), ph3(0, -0.4, 0.3, uw, us, ur), 0);
      R(h.armL, ph3(0, -0.3, -0.7, uw, us, ur), 0, ph3(0.15, 0.9, 0.4, uw, us, ur)); R(h.foreL, ph3(-0.4, -0.5, -1.2, uw, us, ur), 0, 0);
    } else if (A.kind === 'O') { // overhead one-hander
      R(h.spine, ph3(0.05, -0.28, 0.5, uw, us, ur), 0, 0); R(h.chest, ph3(0, -0.12, 0.25, uw, us, ur), ph3(0, -0.3, 0.1, uw, us, ur), 0);
      R(h.armR, ph3(-0.3, -2.9, -0.75, uw, us, ur), 0, -0.12); R(h.foreR, ph3(-0.6, -1.5, -0.05, uw, us, ur), 0, 0); R(h.handR, ph3(0.95, 0.9, 1.45, uw, us, ur), 0, 0);
      R(h.armL, ph3(0, 0.3, 0.5, uw, us, ur), 0, ph3(0.15, 0.6, 0.5, uw, us, ur)); R(h.foreL, -0.5, 0, 0);
      R(h.shinL, lerp(h.shinL.rotation.x, 0.7, us * st), 0, 0); h.body.position.y -= 0.08 * us * st;
    } else { // heavy: two-handed overhead wind-up, slam, knees bend on impact
      R(h.spine, ph3(0.05, -0.4, 0.75, uw, us, ur), 0, 0); R(h.chest, ph3(0, -0.15, 0.3, uw, us, ur), 0, 0);
      R(h.armR, ph3(-0.3, -3.0, -0.65, uw, us, ur), 0, ph3(-0.15, 0.25, 0.3, uw, us, ur)); R(h.foreR, ph3(-0.6, -1.5, -0.1, uw, us, ur), 0, 0); R(h.handR, ph3(0.95, 0.9, 1.4, uw, us, ur), 0, 0);
      R(h.armL, ph3(0, -3.0, -0.75, uw, us, ur), 0, ph3(0.15, -0.3, -0.42, uw, us, ur)); R(h.foreL, ph3(-0.4, -1.5, -0.25, uw, us, ur), 0, 0); R(h.handL, 0, 0, ph3(0, 0, 0.5, uw, us, ur));
      R(h.legL, lerp(h.legL.rotation.x, -0.8, us * st), 0, 0.05); R(h.shinL, lerp(h.shinL.rotation.x, 1.1, us * st), 0, 0);
      R(h.legR, lerp(h.legR.rotation.x, 0.35, us * st), 0, -0.05); R(h.shinR, lerp(h.shinR.rotation.x, 1.0, us * st), 0, 0);
      R(h.footL, -(h.legL.rotation.x + h.shinL.rotation.x) * 0.9, 0, 0); R(h.footR, -(h.legR.rotation.x + h.shinR.rotation.x) * 0.9, 0, 0);
      h.body.position.y += lerp(0.04 * uw, -0.3, us) * st;
    }
    R(h.head, -h.spine.rotation.x * 0.6, -h.chest.rotation.y * 0.5, 0);
  }

  // ---- dodge roll: tuck, roll about the body centre, recover to crouch
  if (P.state === 'dodge') {
    const u = clamp(P.t / 0.45, 0, 1); const tuck = ease(u / 0.15) * (1 - ease((u - 0.78) / 0.22) * 0.45);
    rate = 40;
    R(h.legL, lerp(h.legL.rotation.x, -1.75, tuck), 0, 0.08); R(h.legR, lerp(h.legR.rotation.x, -1.55, tuck), 0, -0.08);
    R(h.shinL, lerp(h.shinL.rotation.x, 2.3, tuck), 0, 0); R(h.shinR, lerp(h.shinR.rotation.x, 2.2, tuck), 0, 0);
    R(h.footL, 0.4 * tuck, 0, 0); R(h.footR, 0.4 * tuck, 0, 0);
    R(h.armL, lerp(h.armL.rotation.x, -1.2, tuck), 0, 0.3); R(h.foreL, lerp(h.foreL.rotation.x, -2.1, tuck), 0, 0);
    R(h.armR, lerp(h.armR.rotation.x, -0.9, tuck), 0, -0.3); R(h.foreR, lerp(h.foreR.rotation.x, -1.9, tuck), 0, 0); R(h.handR, 1.5, 0, 0);
    R(h.spine, 0.9 * tuck, 0, 0); R(h.chest, 0.3 * tuck, 0, 0); R(h.head, 0.5 * tuck, 0, 0);
    h.body.position.set(0, -0.43 * tuck, 0); h.body.rotation.set(0, 0, 0);
    pivotX = easeOut((u - 0.08) / 0.7) * TAU;
  }
  // ---- hit reaction: recoil away from the hit direction
  if (P.hurtT > 0 && !P.dead) {
    const k = clamp(P.hurtT / 0.3, 0, 1) * 1.0, rel = P.hitRel || 0;
    h.spine.rotation.x -= Math.cos(rel) * 0.55 * k; h.spine.rotation.z += Math.sin(rel) * 0.4 * k; h.head.rotation.x -= 0.35 * k * Math.cos(rel);
    h.armL.rotation.z += 0.5 * k; h.armR.rotation.z -= 0.4 * k; h.body.position.y -= 0.05 * k;
  }
  // ---- death: knees, then fall forward
  if (P.dead) {
    const u1 = easeOut(P.deadT / 0.45), u2 = ease((P.deadT - 0.5) / 0.6);
    R(h.legL, -0.15 * u1 + 0.6 * u2, 0, 0.08); R(h.legR, 0.05 * u1 + 0.6 * u2, 0, -0.08);
    R(h.shinL, 1.75 * u1 - 0.5 * u2, 0, 0); R(h.shinR, 1.6 * u1 - 0.5 * u2, 0, 0); R(h.footL, 0.6 * u1, 0, 0); R(h.footR, 0.6 * u1, 0, 0);
    R(h.spine, 0.45 * u1 - 0.2 * u2, 0, 0); R(h.chest, 0.2, 0, 0); R(h.head, 0.5 * u1, 0, 0.3 * u2);
    R(h.armL, -0.3 * u1 - 2.4 * u2, 0, 0.3); R(h.armR, -0.2 * u1 - 2.2 * u2, 0, -0.3); R(h.foreL, -0.4, 0, 0); R(h.foreR, -0.3, 0, 0);
    h.body.position.set(0, -0.48 * u1 - 0.32 * u2, 0.25 * u2); h.body.rotation.set(1.45 * u2, 0, 0);
  }

  // ---- smoothing so nothing snaps (pivot excluded: it carries a full 2π roll)
  const J = h.joints, pv = h.prev, k = 1 - Math.exp(-dt * rate);
  if (!h.prevInit) { for (let i = 0; i < J.length; i++) { pv[i * 3] = J[i].rotation.x; pv[i * 3 + 1] = J[i].rotation.y; pv[i * 3 + 2] = J[i].rotation.z; } pv[J.length * 3] = h.body.position.y; h.prevInit = true; }
  for (let i = 0; i < J.length; i++) {
    const r = J[i].rotation, j = i * 3;
    pv[j] += (r.x - pv[j]) * k; pv[j + 1] += (r.y - pv[j + 1]) * k; pv[j + 2] += (r.z - pv[j + 2]) * k; r.set(pv[j], pv[j + 1], pv[j + 2]);
  }
  const by = J.length * 3; pv[by] += (h.body.position.y - pv[by]) * k; h.body.position.y = pv[by];
  h.pivot.rotation.set(pivotX, 0, 0);
  updateCape(h, P.speed, S.turn, dt, t, P.state === 'dodge');
}
export function updateCape(h, speed, turn, dt, t, rolling) {
  const n = h.cape.length; if (!n) return;
  for (let i = 0; i < n; i++) {
    const target = (i === 0 ? 0.12 : 0.05) + Math.min(speed, 10) * (0.045 + i * 0.012) + Math.sin(t * 2.6 - i * 0.7) * (0.04 + speed * 0.012) + (rolling ? 0.25 : 0);
    const lag = 1 - Math.exp(-dt * (14 - i * 2.2));
    h.capeRot[i] += (target - h.capeRot[i]) * lag;
    h.cape[i].rotation.set(h.capeRot[i], 0, clamp(turn * 0.03, -0.3, 0.3) * (i + 1) / n);
  }
}
