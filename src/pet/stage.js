// 智宠擂台 — the stage: a floating round ring with a straw rope and glowing rim, a dark arena with tiered
// silhouette crowd, floating lanterns, a soft spotlight cone. Sim units: ring radius R (PetSim.RING_R).
import * as THREE from 'three';

function canvasTex(w, h, draw) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}

export function buildStage(scene, R, opts) {
  opts = opts || {};
  const S = {};
  scene.background = new THREE.Color(0x000000);
  scene.fog = new THREE.Fog(0x000000, 34, 80);

  // ---- lights ----
  scene.add(new THREE.HemisphereLight(0xb8c0ff, 0x050404, 0.55));
  const key = new THREE.SpotLight(0xffffff, 3.2, 0, 0.62, 0.7, 0);
  key.position.set(0, 26, 6); key.target.position.set(0, 0, 0); scene.add(key); scene.add(key.target);
  const rim = new THREE.DirectionalLight(0x4257f5, 1.6); rim.position.set(-6, 10, -22); scene.add(rim);
  const fill = new THREE.DirectionalLight(0xf2f2f2, 0.55); fill.position.set(14, 8, 16); scene.add(fill);
  S.key = key;

  // ---- ring top ----
  const RT = R + 0.9;
  const floorTex = canvasTex(1024, 1024, (g, w) => {
    const c = w / 2, k = c / RT;
    const gr = g.createRadialGradient(c, c, 0, c, c, c);
    gr.addColorStop(0, '#3a3a38'); gr.addColorStop(0.55, '#2a2a28'); gr.addColorStop(0.92, '#1c1c1b'); gr.addColorStop(1, '#141413');
    g.fillStyle = gr; g.fillRect(0, 0, w, w);
    // subtle packed-clay speckle
    for (let i = 0; i < 2600; i++) { const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * c; g.fillStyle = 'rgba(255,255,255,' + (Math.random() * 0.035) + ')'; g.fillRect(c + Math.cos(a) * r, c + Math.sin(a) * r, 2, 2); }
    // painted circle at the edge
    g.strokeStyle = 'rgba(242,242,242,0.85)'; g.lineWidth = 7; g.beginPath(); g.arc(c, c, R * k, 0, Math.PI * 2); g.stroke();
    // danger band just inside the edge
    const band = g.createRadialGradient(c, c, (R - 1.4) * k, c, c, R * k);
    band.addColorStop(0, 'rgba(209,81,104,0)'); band.addColorStop(1, 'rgba(209,81,104,0.22)');
    g.fillStyle = band; g.beginPath(); g.arc(c, c, R * k, 0, Math.PI * 2); g.fill();
    // start lines
    g.fillStyle = 'rgba(242,242,242,0.9)';
    [-1, 1].forEach((s) => g.fillRect(c + s * 2.1 * k - 4, c - 0.9 * k, 8, 1.8 * k));
    // centre mark
    g.strokeStyle = 'rgba(233,244,164,0.35)'; g.lineWidth = 3; g.beginPath(); g.arc(c, c, 0.6 * k, 0, Math.PI * 2); g.stroke();
  });
  const top = new THREE.Mesh(new THREE.CircleGeometry(RT, 96), new THREE.MeshStandardMaterial({ map: floorTex, roughness: 0.92 }));
  top.rotation.x = -Math.PI / 2; scene.add(top);
  // the dais body
  const side = new THREE.Mesh(new THREE.CylinderGeometry(RT, RT + 1.1, 1.8, 96, 1, true), new THREE.MeshStandardMaterial({ color: 0x0d0d0d, roughness: 0.7 }));
  side.position.y = -0.9; scene.add(side);
  const lip = new THREE.Mesh(new THREE.TorusGeometry(RT, 0.05, 6, 160), new THREE.MeshBasicMaterial({ color: 0xe9f4a4, toneMapped: false }));
  lip.rotation.x = Math.PI / 2; lip.position.y = -0.02; scene.add(lip);
  // straw rope (tawara) just outside the edge line
  const ropeTex = canvasTex(256, 32, (g, w, h) => {
    g.fillStyle = '#cfcfb0'; g.fillRect(0, 0, w, h);
    g.strokeStyle = 'rgba(80,80,60,0.45)'; g.lineWidth = 3;
    for (let x = -h; x < w; x += 10) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x + h, h); g.stroke(); }
  });
  ropeTex.wrapS = THREE.RepeatWrapping; ropeTex.repeat.set(60, 1);
  const rope = new THREE.Mesh(new THREE.TorusGeometry(R + 0.3, 0.26, 10, 180), new THREE.MeshStandardMaterial({ map: ropeTex, roughness: 0.85 }));
  rope.rotation.x = Math.PI / 2; rope.position.y = 0.12; scene.add(rope);
  // glowing rim (turns red with danger)
  const rimMat = new THREE.MeshBasicMaterial({ color: 0xe9f4a4, toneMapped: false, transparent: true, opacity: 0.85 });
  const rimMesh = new THREE.Mesh(new THREE.TorusGeometry(R + 0.72, 0.06, 6, 180), rimMat);
  rimMesh.rotation.x = Math.PI / 2; rimMesh.position.y = 0.05; scene.add(rimMesh);
  S.rimMat = rimMat;

  // ---- ground far below + spotlight cone ----
  const groundTex = canvasTex(256, 256, (g, w) => {
    const gr = g.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2);
    gr.addColorStop(0, '#111'); gr.addColorStop(0.5, '#070606'); gr.addColorStop(1, '#000');
    g.fillStyle = gr; g.fillRect(0, 0, w, w);
  });
  const ground = new THREE.Mesh(new THREE.CircleGeometry(70, 48), new THREE.MeshBasicMaterial({ map: groundTex }));
  ground.rotation.x = -Math.PI / 2; ground.position.y = -6; scene.add(ground);
  const coneTex = canvasTex(4, 128, (g, w, h) => { const gr = g.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, 'rgba(255,255,255,0)'); gr.addColorStop(0.35, 'rgba(255,255,255,0.3)'); gr.addColorStop(0.75, 'rgba(255,255,255,0.8)'); gr.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = gr; g.fillRect(0, 0, w, h); });
  const cone = new THREE.Mesh(new THREE.CylinderGeometry(1.2, R + 1.5, 28, 48, 1, true),
    new THREE.MeshBasicMaterial({ color: 0xf2f2f2, alphaMap: coneTex, transparent: true, opacity: 0.045, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, fog: false }));
  cone.position.y = 14; scene.add(cone);
  S.cone = cone;

  // ---- crowd: tiered silhouettes ----
  const tiers = [{ r: R + 7, y: -3.2, n: 54 }, { r: R + 10, y: -1.2, n: 64 }, { r: R + 13, y: 0.8, n: 74 }, { r: R + 16, y: 2.8, n: 84 }];
  const total = opts.lowCrowd ? 120 : tiers.reduce((a, t) => a + t.n, 0);
  const crowdMat = new THREE.MeshStandardMaterial({ color: 0x1a1a1c, roughness: 1 });
  const bodyGeo = new THREE.CapsuleGeometry(0.55, 0.7, 3, 8);
  const headGeo = new THREE.SphereGeometry(0.46, 10, 8);
  const bodies = new THREE.InstancedMesh(bodyGeo, crowdMat, total);
  const heads = new THREE.InstancedMesh(headGeo, crowdMat, total);
  const crowd = [];
  let idx = 0;
  for (const t of tiers) for (let i = 0; i < t.n && idx < total; i++) {
    const a = (i / t.n) * Math.PI * 2 + (t.r * 0.37) + (Math.random() - 0.5) * 0.04;
    crowd.push({ x: Math.cos(a) * (t.r + (Math.random() - 0.5) * 0.8), z: Math.sin(a) * (t.r + (Math.random() - 0.5) * 0.8), y: t.y, ph: Math.random() * 6.28, s: 0.85 + Math.random() * 0.35, hop: 0 });
    idx++;
  }
  // tier steps
  for (const t of tiers) {
    const step = new THREE.Mesh(new THREE.CylinderGeometry(t.r + 1.4, t.r + 1.4, 0.4, 96, 1, true), new THREE.MeshStandardMaterial({ color: 0x0b0b0b, roughness: 1, side: THREE.DoubleSide }));
    step.position.y = t.y - 0.9; scene.add(step);
    const ring = new THREE.Mesh(new THREE.RingGeometry(t.r - 1.4, t.r + 1.4, 96), new THREE.MeshStandardMaterial({ color: 0x080808, roughness: 1 }));
    ring.rotation.x = -Math.PI / 2; ring.position.y = t.y - 0.7; scene.add(ring);
  }
  scene.add(bodies); scene.add(heads);
  const dummy = new THREE.Object3D();
  function placeCrowd(time, cheer) {
    for (let i = 0; i < crowd.length; i++) {
      const c = crowd[i];
      const bob = Math.max(0, Math.sin(time * (cheer > 0.1 ? 9 : 1.6) + c.ph)) * (0.06 + cheer * 0.55) + c.hop;
      dummy.position.set(c.x, c.y + 0.9 * c.s + bob, c.z); dummy.scale.setScalar(c.s); dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix(); bodies.setMatrixAt(i, dummy.matrix);
      dummy.position.y = c.y + 1.95 * c.s + bob * 1.1; dummy.updateMatrix(); heads.setMatrixAt(i, dummy.matrix);
    }
    bodies.instanceMatrix.needsUpdate = true; heads.instanceMatrix.needsUpdate = true;
  }
  placeCrowd(0, 0);

  // ---- floating lanterns ----
  const NL = opts.lowCrowd ? 18 : 36;
  const lanternGeo = new THREE.SphereGeometry(0.2, 10, 8); lanternGeo.scale(1, 1.3, 1);
  const lanterns = new THREE.InstancedMesh(lanternGeo, new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false, fog: true }), NL);
  const lan = [];
  const lcols = [new THREE.Color(0xe9f4a4).multiplyScalar(0.8), new THREE.Color(0xf2f2f2).multiplyScalar(0.6), new THREE.Color(0x8f9cff).multiplyScalar(0.8)];
  for (let i = 0; i < NL; i++) {
    const a = Math.random() * Math.PI * 2, r = R + 14 + Math.random() * 14;
    lan.push({ a, r, y: 9 + Math.random() * 10, ph: Math.random() * 6.28, sp: 0.02 + Math.random() * 0.03 });
    lanterns.setColorAt(i, lcols[i % 7 === 0 ? 2 : i % 2]);
  }
  scene.add(lanterns);
  function placeLanterns(time) {
    for (let i = 0; i < NL; i++) {
      const l = lan[i]; const a = l.a + time * l.sp;
      dummy.position.set(Math.cos(a) * l.r, l.y + Math.sin(time * 0.6 + l.ph) * 0.5, Math.sin(a) * l.r);
      dummy.scale.setScalar(1); dummy.updateMatrix(); lanterns.setMatrixAt(i, dummy.matrix);
    }
    lanterns.instanceMatrix.needsUpdate = true;
  }

  // ---- AI intent arrows on the floor (one per slot) ----
  const arrowShape = new THREE.Shape();
  arrowShape.moveTo(0, -0.18); arrowShape.lineTo(1.0, -0.18); arrowShape.lineTo(1.0, -0.42); arrowShape.lineTo(1.6, 0); arrowShape.lineTo(1.0, 0.42); arrowShape.lineTo(1.0, 0.18); arrowShape.lineTo(0, 0.18); arrowShape.closePath();
  const arrowGeo = new THREE.ShapeGeometry(arrowShape); arrowGeo.rotateX(-Math.PI / 2);
  S.arrows = [0, 1].map(() => {
    const m = new THREE.Mesh(arrowGeo, new THREE.MeshBasicMaterial({ color: 0xe9f4a4, transparent: true, opacity: 0.75, depthWrite: false, toneMapped: false }));
    m.position.y = 0.04; m.visible = false; m.renderOrder = 1; scene.add(m); return m;
  });

  let cheer = 0, danger = 0, time = 0;
  const lime = new THREE.Color(0xe9f4a4), red = new THREE.Color(0xd15168);
  S.update = (dt, frameN) => {
    time += dt;
    cheer = Math.max(0, cheer - dt * 0.6);
    if ((frameN & 1) === 0) placeCrowd(time, cheer);
    placeLanterns(time);
    rimMat.color.copy(lime).lerp(red, Math.min(1, danger));
    rimMat.opacity = 0.7 + danger * 0.3 + Math.sin(time * 10) * 0.08 * danger;
    cone.material.opacity = 0.04 + Math.sin(time * 0.7) * 0.008;
  };
  S.cheer = (k) => { cheer = Math.min(1.2, cheer + k); };
  S.setDanger = (k) => { danger += (k - danger) * 0.2; };
  S.wave = (x, z) => { for (const c of crowd) { const d = Math.hypot(c.x - x, c.z - z); if (d < 9) c.hop = 0; } };
  return S;
}
