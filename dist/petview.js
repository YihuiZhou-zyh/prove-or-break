// 智宠擂台 — embeddable 3D pet views for slides and docs.
//   import { mountPetViews } from './pet/petview.js';
//   const views = mountPetViews(document, { activeSelector: 'section.active' });
// Every `.pet3d` slot gets a 2D canvas; ONE shared WebGLRenderer renders each slot off-screen (scissored region of
// its own canvas) and the result is copied with drawImage. Slots inside `activeSelector` animate; the others get a
// single still frame. Failure anywhere leaves the SVG fallbacks untouched.
import * as THREE from 'three';
import { FurPet, createPetLighting, lookFor } from './furpet.js';

const POSES = ['idle', 'hop', 'push', 'pushed', 'wave', 'wobble', 'train', 'cheer'];
const STILL_PHASE = { idle: 0.6, hop: 0.35, push: 0.4, pushed: 0.5, wave: 0.55, wobble: 0.45, train: 0.4, cheer: 0.32 };

function hasWebGL() {
  try { const c = document.createElement('canvas'); return !!(window.WebGLRenderingContext && (c.getContext('webgl2') || c.getContext('webgl'))); } catch (e) { return false; }
}

export function mountPetViews(root = document, opts = {}) {
  const noop = { refresh() {}, dispose() {}, slots: [] };
  try {
    if (typeof window === 'undefined' || !hasWebGL()) return noop;
    return mount(root || document, opts);
  } catch (e) {
    if (opts.debug) console.warn('[petview]', e);
    return noop;
  }
}

function mount(root, opts) {
  const activeSel = opts.activeSelector || 'section.active';
  const q = new URLSearchParams(location.search);
  const mq = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  let stillMode = q.get('still') === '1' || !!(mq && mq.matches) || !!opts.still;
  const maxDpr = Math.min(2, opts.maxDpr || 2);

  const glCanvas = document.createElement('canvas');
  const renderer = new THREE.WebGLRenderer({ canvas: glCanvas, alpha: true, antialias: true, premultipliedAlpha: true, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(1);
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = opts.exposure || 1.0;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setClearColor(0x000000, 0);
  renderer.autoClear = false;
  let glW = 1, glH = 1;
  renderer.setSize(1, 1, false);
  let lost = false;
  glCanvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); lost = true; });
  glCanvas.addEventListener('webglcontextrestored', () => { lost = false; for (const s of slots) s.dirty = true; kick(); });

  const scene = new THREE.Scene();
  createPetLighting(scene, opts.lighting);
  const camera = new THREE.PerspectiveCamera(24, 1, 0.1, 50);
  FurPet.autoQuality = false;
  FurPet.preload();

  const slots = [];
  const bySlot = new Map();
  let disposed = false;

  function readSlot(s) {
    const el = s.el;
    const lookKey = el.getAttribute('data-look') || 'lime';
    const kind = el.getAttribute('data-kind') || 'pet';
    const expr = el.getAttribute('data-expr') || 'idle';
    const pose = el.getAttribute('data-pose') || 'idle';
    const yaw = parseFloat(el.getAttribute('data-yaw') || '0') || 0;
    const pitch = parseFloat(el.getAttribute('data-pitch') || '8') || 0;
    const key = lookKey + '|' + kind;
    if (!s.pet || s.key !== key) {
      if (s.pet) s.pet.dispose();
      s.pet = new FurPet(lookFor(lookKey, kind), 1);
      s.key = key; s.settled = false;
    }
    s.expr = expr; s.pose = POSES.indexOf(pose) >= 0 ? pose : 'idle';
    s.yaw = yaw; s.pitch = pitch;
    s.pet.setPose(s.pose);
    s.pet.setYaw(yaw * Math.PI / 180); s.pet.root.rotation.y = yaw * Math.PI / 180;
    s.dirty = true;
  }

  function addSlot(el) {
    if (bySlot.has(el)) return;
    const cs = getComputedStyle(el);
    if (cs.position === 'static') el.style.position = 'relative';
    if (cs.display === 'inline') el.style.display = 'block';
    const canvas = document.createElement('canvas');
    canvas.className = 'pet3d-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none;display:block;';
    el.appendChild(canvas);
    const s = { el, canvas, ctx: canvas.getContext('2d'), pet: null, key: '', w: 0, h: 0, dirty: true, active: false, visible: true, ok: false, settled: false, t: 0 };
    readSlot(s);
    slots.push(s); bySlot.set(el, s);
    ro && ro.observe(el);
    io && io.observe(el);
    measure(s);
  }
  function removeSlot(s) {
    ro && ro.unobserve(s.el); io && io.unobserve(s.el);
    if (s.pet) s.pet.dispose();
    s.canvas.remove(); s.el.classList.remove('is-3d');
    bySlot.delete(s.el); slots.splice(slots.indexOf(s), 1);
  }
  function measure(s) {
    const r = s.el.getBoundingClientRect();
    const dpr = Math.min(maxDpr, window.devicePixelRatio || 1);
    const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
    if (w !== s.w || h !== s.h) {
      s.w = w; s.h = h;
      if (w > 0 && h > 0) { s.canvas.width = w; s.canvas.height = h; s.dirty = true; }
    }
    // quality by on-screen size
    const css = Math.max(r.width, r.height);
    const want = css < 150 ? 'low' : css < 260 ? 'mid' : 'high';
    if (s.pet && s.pet.quality !== want) s.pet.setQuality(want);
  }

  function updateActive() {
    for (const s of slots) {
      const a = !stillMode && !!s.el.closest(activeSel);
      if (a !== s.active) { s.active = a; s.dirty = true; }
    }
  }

  function frame(s, dt) {
    const pet = s.pet;
    pet.setStill(!s.active);
    const mood = s.expr;
    if (!s.settled || !s.active) {
      // settle springs / fur, land the pose loop at a pleasant phase
      pet.resetFly(); pet.jumpY = 0; pet.jumpV = 0; pet.celebrate = 0;
      const ph = STILL_PHASE[s.pose] || 0.5;
      pet.poseT = 0;
      const steps = s.active ? 30 : 60;
      for (let i = 0; i < steps; i++) pet.update(1 / 60, { speed: 0, act: 'idle', mood, edge: 0 });
      if (!s.active) {
        // freeze at a representative pose moment
        if (s.pose === 'hop' || s.pose === 'cheer' || s.pose === 'train') { pet.jumpY = s.pose === 'train' ? 0.08 : 0.18; pet.jumpV = 0.01; }
        pet.poseT = ph * 1.4;
        for (let i = 0; i < 20; i++) { pet.update(1 / 60, { speed: 0, act: 'idle', mood, edge: 0 }); pet.sq *= 0.5; pet.sqv *= 0.3; }
        pet.sq = pet.jumpY > 0 ? 0.03 : 0; pet.sqv = 0; pet.update(1 / 60, { speed: 0, act: 'idle', mood, edge: 0 });
      }
      s.settled = true;
    } else pet.update(dt, { speed: 0, act: 'idle', mood, edge: 0 });
  }

  function render(s) {
    if (s.w < 2 || s.h < 2 || lost) return false;
    if (s.w > glW || s.h > glH) { glW = Math.max(glW, s.w); glH = Math.max(glH, s.h); renderer.setSize(glW, glH, false); }
    const pet = s.pet;
    scene.add(pet.root);
    // framing: fit the pet (about 2.5 wide x 2.4 tall incl. sprout and shadow) into the slot
    const aspect = s.w / s.h;
    camera.aspect = aspect;
    const pitch = s.pitch * Math.PI / 180;
    const jumpy = s.pose === 'hop' || s.pose === 'cheer' || s.pose === 'train' || s.expr === 'dizzy';
    const fitH = jumpy ? 2.75 : 2.4, fitW = 2.5;
    const fov = camera.fov * Math.PI / 180;
    const distH = (fitH / 2) / Math.tan(fov / 2);
    const distW = (fitW / 2) / (Math.tan(fov / 2) * aspect);
    const dist = Math.max(distH, distW) + 1.2;
    const cy = jumpy ? 1.12 : 1.0;
    camera.position.set(0, cy + Math.sin(pitch) * dist, Math.cos(pitch) * dist);
    camera.lookAt(0, cy - 0.02, 0);
    camera.updateProjectionMatrix();
    renderer.setViewport(0, 0, s.w, s.h);
    renderer.setScissor(0, 0, s.w, s.h);
    renderer.setScissorTest(true);
    renderer.clear(true, true, true);
    renderer.render(scene, camera);
    renderer.setScissorTest(false);
    scene.remove(pet.root);
    const ctx = s.ctx;
    ctx.clearRect(0, 0, s.w, s.h);
    ctx.drawImage(glCanvas, 0, glH - s.h, s.w, s.h, 0, 0, s.w, s.h);
    if (!s.ok) { s.ok = true; s.el.classList.add('is-3d'); }
    return true;
  }

  // observers
  const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver((ents) => { for (const e of ents) { const s = bySlot.get(e.target); if (s) measure(s); } kick(); }) : null;
  const io = typeof IntersectionObserver !== 'undefined' ? new IntersectionObserver((ents) => { for (const e of ents) { const s = bySlot.get(e.target); if (s) { s.visible = e.isIntersecting; if (s.visible) s.dirty = true; } } kick(); }) : null;
  const mo = typeof MutationObserver !== 'undefined' ? new MutationObserver((muts) => {
    let rescan = false, act = false;
    for (const m of muts) {
      if (m.type === 'childList') rescan = true;
      else if (m.type === 'attributes') {
        const s = bySlot.get(m.target);
        if (s && m.attributeName && m.attributeName.startsWith('data-')) { readSlot(s); }
        else if (m.attributeName === 'class') act = true;
      }
    }
    if (rescan) scan();
    if (act || rescan) updateActive();
    kick();
  }) : null;
  const rootNode = root.nodeType === 9 ? root.documentElement : root;
  mo && mo.observe(rootNode, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-look', 'data-kind', 'data-expr', 'data-pose', 'data-yaw', 'data-pitch', 'class'] });

  function scan() {
    const els = Array.from((root.querySelectorAll ? root : document).querySelectorAll('.pet3d'));
    for (const el of els) addSlot(el);
    for (const s of slots.slice()) if (!s.el.isConnected) removeSlot(s);
  }

  // loop
  let raf = 0, last = 0, hidden = document.hidden;
  function kick() { if (!raf && !disposed && !hidden) raf = requestAnimationFrame(tick); }
  function tick(now) {
    raf = 0;
    if (disposed || hidden) return;
    const dt = last ? Math.min(0.05, (now - last) / 1000) : 1 / 60; last = now;
    let anyActive = false;
    for (const s of slots) {
      if (!s.pet) continue;
      if (s.w < 2 || s.h < 2) measure(s);
      if (s.active && s.visible) {
        anyActive = true;
        frame(s, dt);
        render(s);
      } else if (s.dirty && s.visible) {
        s.settled = false;
        frame(s, 0);
        if (render(s)) s.dirty = false;
      }
    }
    if (anyActive) raf = requestAnimationFrame(tick); else last = 0;
  }
  const onVis = () => { hidden = document.hidden; if (!hidden) { last = 0; kick(); } };
  document.addEventListener('visibilitychange', onVis);
  const onMq = () => { stillMode = q.get('still') === '1' || !!(mq && mq.matches) || !!opts.still; updateActive(); for (const s of slots) s.dirty = true; kick(); };
  if (mq && mq.addEventListener) mq.addEventListener('change', onMq);
  const onResize = () => { for (const s of slots) measure(s); kick(); };
  window.addEventListener('resize', onResize);

  scan(); updateActive(); kick();

  return {
    slots,
    renderer,
    refresh() { scan(); for (const s of slots) { readSlot(s); measure(s); } updateActive(); kick(); },
    setStill(on) { opts.still = !!on; onMq(); },
    dispose() {
      disposed = true;
      if (raf) cancelAnimationFrame(raf);
      mo && mo.disconnect(); ro && ro.disconnect(); io && io.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('resize', onResize);
      if (mq && mq.removeEventListener) mq.removeEventListener('change', onMq);
      for (const s of slots.slice()) removeSlot(s);
      renderer.dispose(); renderer.forceContextLoss();
    },
  };
}
