// 智宠擂台 — pooled particles: dust puffs, impact stars, sparkles, speed streaks, confetti. One draw call per pool,
// preallocated typed arrays, no per-frame allocation.
import * as THREE from 'three';

function tex(draw, w, h) {
  const c = document.createElement('canvas'); c.width = w || 64; c.height = h || w || 64;
  draw(c.getContext('2d'), c.width, c.height);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
const softTex = () => tex((g, w) => { const gr = g.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.45, 'rgba(255,255,255,0.7)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, w, w); });
const starTex = () => tex((g, w) => {
  const c = w / 2; g.fillStyle = '#fff'; g.beginPath();
  for (let i = 0; i < 10; i++) { const r = i % 2 ? c * 0.38 : c * 0.95, a = i / 10 * Math.PI * 2 - Math.PI / 2; g.lineTo(c + Math.cos(a) * r, c + Math.sin(a) * r); }
  g.closePath(); g.fill();
});
const streakTex = () => tex((g, w, h) => { const gr = g.createLinearGradient(0, 0, w, 0); gr.addColorStop(0, 'rgba(255,255,255,0)'); gr.addColorStop(0.7, 'rgba(255,255,255,0.9)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, h * 0.3, w, h * 0.4); }, 128, 16);

class Pool {
  constructor(scene, cap, material, billboard, geo) {
    this.cap = cap; this.billboard = billboard; this.next = 0;
    this.mesh = new THREE.InstancedMesh(geo || new THREE.PlaneGeometry(1, 1), material, cap);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.setColorAt(0, new THREE.Color(1, 1, 1));
    const f = (n) => new Float32Array(cap * n);
    this.p = f(3); this.v = f(3); this.life = f(1); this.max = f(1); this.size = f(1); this.grow = f(1);
    this.rot = f(1); this.rotv = f(1); this.grav = f(1); this.drag = f(1); this.col = f(3); this.aspect = f(1); this.rx = f(1);
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < cap; i++) { this.mesh.setMatrixAt(i, zero); this.mesh.setColorAt(i, new THREE.Color(0, 0, 0)); }
    scene.add(this.mesh);
  }
  spawn(x, y, z, vx, vy, vz, life, size, color, o) {
    const i = this.next; this.next = (this.next + 1) % this.cap;
    const i3 = i * 3;
    this.p[i3] = x; this.p[i3 + 1] = y; this.p[i3 + 2] = z;
    this.v[i3] = vx; this.v[i3 + 1] = vy; this.v[i3 + 2] = vz;
    this.life[i] = life; this.max[i] = life; this.size[i] = size;
    this.grow[i] = o && o.grow != null ? o.grow : 0; this.rot[i] = o && o.rot != null ? o.rot : Math.random() * 6.28; this.rotv[i] = o && o.rotv != null ? o.rotv : 0;
    this.grav[i] = o && o.grav != null ? o.grav : 0; this.drag[i] = o && o.drag != null ? o.drag : 1.5; this.aspect[i] = o && o.aspect ? o.aspect : 1; this.rx[i] = Math.random() * 6.28;
    this.col[i3] = color.r; this.col[i3 + 1] = color.g; this.col[i3 + 2] = color.b;
  }
}

export function createFX(scene, camera) {
  const pools = {
    dust: new Pool(scene, 90, new THREE.MeshBasicMaterial({ map: softTex(), transparent: true, depthWrite: false, opacity: 0.55 }), true),
    glow: new Pool(scene, 80, new THREE.MeshBasicMaterial({ map: softTex(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }), true),
    star: new Pool(scene, 60, new THREE.MeshBasicMaterial({ map: starTex(), transparent: true, depthWrite: false, toneMapped: false }), true),
    streak: new Pool(scene, 40, new THREE.MeshBasicMaterial({ map: streakTex(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }), true),
    confetti: new Pool(scene, 220, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, toneMapped: false }), false, new THREE.PlaneGeometry(0.22, 0.34)),
  };
  pools.dust.mesh.renderOrder = 3; pools.glow.mesh.renderOrder = 4; pools.star.mesh.renderOrder = 5; pools.streak.mesh.renderOrder = 4;
  const C = (hex) => new THREE.Color(hex);
  const DUST = C(0xcfcfc6), WHITE = C(0xffffff), LIME = C(0xe9f4a4), BLUE = C(0x8f9cff), RED = C(0xff8fa3), GREEN = C(0x96e6b8);
  const STREAK = C(0x6f7460);
  const CONF = [LIME, WHITE, BLUE, RED, GREEN, C(0x4257f5)];
  const tmpC = new THREE.Color();
  const dummy = new THREE.Object3D();
  const qz = new THREE.Quaternion(), zAxis = new THREE.Vector3(0, 0, 1), vtmp = new THREE.Vector3();
  let budget = 1; // scaled down when frames are slow

  const fx = {
    setBudget(k) { budget = k; },
    dust(x, z, n, spread, up) {
      n = Math.max(1, Math.round(n * budget));
      for (let i = 0; i < n; i++) {
        const a = Math.random() * 6.28, s = (spread || 1) * (0.6 + Math.random());
        pools.dust.spawn(x + Math.cos(a) * 0.4, 0.25, z + Math.sin(a) * 0.4, Math.cos(a) * s * 2, (up || 0.6) + Math.random() * 0.8, Math.sin(a) * s * 2, 0.5 + Math.random() * 0.4, 0.5 + Math.random() * 0.5, DUST, { grow: 1.6, drag: 3 });
      }
    },
    ringPuff(x, z, n) { n = Math.round(n * budget); for (let i = 0; i < n; i++) { const a = i / n * 6.28; pools.dust.spawn(x + Math.cos(a) * 1.1, 0.2, z + Math.sin(a) * 1.1, Math.cos(a) * 4, 0.3, Math.sin(a) * 4, 0.45, 0.6, DUST, { grow: 1.2, drag: 4 }); } },
    impact(x, y, z, power) {
      const n = Math.round((4 + Math.min(8, power * 1.2)) * budget);
      for (let i = 0; i < n; i++) {
        const a = Math.random() * 6.28, e = Math.random() * 1.2, s = 3 + power * 0.8 * Math.random();
        pools.star.spawn(x, y, z, Math.cos(a) * s * Math.cos(e), Math.sin(e) * s + 2, Math.sin(a) * s * Math.cos(e), 0.45 + Math.random() * 0.3, 0.35 + Math.random() * 0.3 + power * 0.03, i % 3 ? LIME : WHITE, { grav: 9, drag: 2, rotv: (Math.random() - 0.5) * 12 });
      }
      pools.glow.spawn(x, y, z, 0, 0, 0, 0.22, 1.2 + power * 0.25, WHITE, { grow: 4, drag: 0 });
    },
    sparkle(x, y, z, n, color) {
      n = Math.max(1, Math.round(n * budget));
      for (let i = 0; i < n; i++) {
        const a = Math.random() * 6.28;
        pools.glow.spawn(x + (Math.random() - 0.5), y + Math.random(), z + (Math.random() - 0.5), Math.cos(a) * 1.5, 1.5 + Math.random() * 2, Math.sin(a) * 1.5, 0.7 + Math.random() * 0.5, 0.25 + Math.random() * 0.25, color || LIME, { grav: 1, drag: 1.5 });
      }
    },
    streak(x, y, z, dx, dz) {
      // screen-space angle of the motion so the billboard lines up with it
      vtmp.set(dx, 0, dz).applyQuaternion(qInv);
      const ang = Math.atan2(vtmp.y, vtmp.x);
      pools.streak.spawn(x - dx * 1.3 + (Math.random() - 0.5) * 1.4, y + (Math.random() - 0.3) * 1.2, z - dz * 1.3 + (Math.random() - 0.5) * 1.4, -dx * 4, 0, -dz * 4, 0.22, 0.32, STREAK, { rot: ang, aspect: 5, drag: 4 });
    },
    confetti(x, y, z, n) {
      n = Math.round(n * budget);
      for (let i = 0; i < n; i++) {
        const a = Math.random() * 6.28, s = 2 + Math.random() * 5;
        pools.confetti.spawn(x, y, z, Math.cos(a) * s, 6 + Math.random() * 7, Math.sin(a) * s, 2.2 + Math.random() * 1.2, 1, CONF[i % CONF.length], { grav: 7, drag: 1.2, rotv: (Math.random() - 0.5) * 16 });
      }
    },
    poof(x, y, z) {
      for (let i = 0; i < Math.round(14 * budget); i++) { const a = Math.random() * 6.28, e = (Math.random() - 0.3) * 1.5; pools.dust.spawn(x, y, z, Math.cos(a) * 3 * Math.cos(e), Math.sin(e) * 3, Math.sin(a) * 3 * Math.cos(e), 0.6 + Math.random() * 0.4, 1 + Math.random() * 0.6, WHITE, { grow: 2, drag: 3 }); }
      for (let i = 0; i < 6; i++) pools.star.spawn(x, y, z, (Math.random() - 0.5) * 6, Math.random() * 5, (Math.random() - 0.5) * 6, 0.8, 0.5, LIME, { grav: 6, drag: 1, rotv: 8 });
    },
    update(dt) {
      camera.updateMatrixWorld();
      const camQ = camera.quaternion;
      qInv.copy(camQ).invert();
      for (const k in pools) {
        const P = pools[k], m = P.mesh;
        for (let i = 0; i < P.cap; i++) {
          if (P.life[i] <= 0) { if (P.max[i] > 0) { P.max[i] = 0; dummy.scale.set(0, 0, 0); dummy.updateMatrix(); m.setMatrixAt(i, dummy.matrix); } continue; }
          P.life[i] -= dt;
          const i3 = i * 3, dr = Math.exp(-P.drag[i] * dt);
          P.v[i3] *= dr; P.v[i3 + 1] = P.v[i3 + 1] * dr - P.grav[i] * dt; P.v[i3 + 2] *= dr;
          P.p[i3] += P.v[i3] * dt; P.p[i3 + 1] += P.v[i3 + 1] * dt; P.p[i3 + 2] += P.v[i3 + 2] * dt;
          if (k === 'confetti' && P.p[i3 + 1] < 0.05 && Math.abs(P.p[i3]) < 11 && Math.abs(P.p[i3 + 2]) < 11) { P.p[i3 + 1] = 0.05; P.v[i3] *= 0.5; P.v[i3 + 2] *= 0.5; P.v[i3 + 1] = 0; P.rotv[i] *= 0.9; }
          P.rot[i] += P.rotv[i] * dt;
          const t = 1 - P.life[i] / P.max[i];
          let s = P.size[i] * (1 + P.grow[i] * t);
          let fade = 1 - t;
          if (k === 'dust') s *= (1 - t * t);
          if (k === 'confetti') s *= Math.min(1, P.life[i] * 2);
          if (k === 'star') s *= t < 0.15 ? t / 0.15 : (1 - (t - 0.15) / 0.85 * 0.6);
          dummy.position.set(P.p[i3], P.p[i3 + 1], P.p[i3 + 2]);
          if (P.billboard) { qz.setFromAxisAngle(zAxis, P.rot[i]); dummy.quaternion.copy(camQ).multiply(qz); }
          else dummy.rotation.set(P.rx[i] + P.rot[i], P.rot[i] * 0.7, P.rot[i] * 0.3);
          dummy.scale.set(s * P.aspect[i], s, s);
          dummy.updateMatrix(); m.setMatrixAt(i, dummy.matrix);
          const cf = k === 'glow' || k === 'streak' ? fade : 1;
          tmpC.setRGB(P.col[i3] * cf, P.col[i3 + 1] * cf, P.col[i3 + 2] * cf); m.setColorAt(i, tmpC);
        }
        m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true;
      }
    },
  };
  const qInv = new THREE.Quaternion();
  return fx;
}
