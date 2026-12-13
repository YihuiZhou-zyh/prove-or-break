// 智宠擂台 Pet Arena — flow + 3D. Egg -> home -> train (watch it learn) -> arena ladder (AI vs AI, live) -> settlement.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { createAudio } from './audio.js';
import { createMeta } from './meta.js';
import { Pet as PlainPet, Egg, makeLook, colorOf, PET_COLORS } from './pets.js';
import { FurPet } from './furpet.js';
import { createFX } from './fx.js';
import { buildStage } from './stage.js';
import { createUI } from './ui.js';

const P = window.PetSim;
const Q = new URLSearchParams(location.search);
// Pets are furry 3D models by default. The light, smooth model is the fallback: with ?plain=1, in the
// software-rendered autotest (fur is too slow there), or if the furry model fails to build on this device.
let FUR = Q.get('plain') !== '1' && (!Q.has('autotest') || Q.get('fur') === '1');
try { FurPet.setDefaultQuality('mid'); } catch (e) { FUR = false; } // two pets on screen: stay smooth on laptops
class Pet { constructor(look, r) { if (FUR) { try { return new FurPet(look, r); } catch (e) { FUR = false; console.warn('fur pet unavailable, using the plain model', e); } } return new PlainPet(look, r); } }
const AUTOTEST_AGENT = Q.get('autotest') === 'agent';
const AUTOTEST = Q.get('autotest') === '1' || AUTOTEST_AGENT;
const SHOT = Q.get('shot');
const POSE = Q.has('pose') ? (parseInt(Q.get('pose'), 10) || 0) : null;
const at = (s) => { if (AUTOTEST && !String(document.title).startsWith('ERR')) { document.title = 'AT:' + s; window.__at = s; } };
const reducedMotion = (() => { try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; } })();
const isTouch = (() => { try { return matchMedia('(pointer: coarse)').matches; } catch (e) { return false; } })();

if (!P) { document.title = 'ERR:sim.js missing'; throw new Error('PetSim missing'); }
if (window.__noGL) throw new Error('no WebGL');

const R = P.RING_R, PR = P.PET_R, EDGE_ZONE = R - PR, H_TICK = 1 / P.TICK_HZ, VMAX = 5.4;
const SKILL_UNLOCK = { dash: 1, brace: 3, feint: 5 };
const TRAIN_GENS = 30;
const GEN_MS = AUTOTEST ? 30 : 300;
const MATCH_SPEED = AUTOTEST ? 4 : 1;
const TRAIN_SPEED = 3;
const AGENT_MAX = AUTOTEST_AGENT ? 3 : 10;
const MOOD_FACE = { chase: 'determined', push: 'determined', dodge: 'surprised', recover: 'scared', center: 'idle' };

/* ---------------- renderer ---------------- */
const canvas = document.getElementById('stage');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
let dpr = AUTOTEST ? 0.5 : SHOT ? 0.75 : Math.min(2, window.devicePixelRatio || 1);
renderer.setPixelRatio(dpr);
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.05;
renderer.outputColorSpace = THREE.SRGBColorSpace;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 220);
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.32, 0.25, 0.93);
composer.addPass(bloom);
composer.addPass(new OutputPass());
let useBloom = Q.get('bloom') === '1';
let W = 1, Hh = 1, portrait = false;
function resize() {
  W = Math.max(1, window.innerWidth); Hh = Math.max(1, window.innerHeight);
  portrait = W / Hh < 0.9;
  renderer.setSize(W, Hh, false); composer.setPixelRatio(dpr); composer.setSize(W, Hh);
  camera.aspect = W / Hh; camera.fov = portrait ? 56 : 42; camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
resize();

/* ---------------- systems ---------------- */
const audio = createAudio();
const meta = createMeta(document.getElementById('meta-root'), { audio, noStorage: AUTOTEST || POSE !== null || !!SHOT, onReset: () => location.reload() });
const st = meta.st;
audio.setMuted(st.muted);
const stage = buildStage(scene, R, { lowCrowd: isTouch });
const fx = createFX(scene, camera);
let unlocked = false;
window.addEventListener('pointerdown', () => { if (!unlocked) { unlocked = true; audio.unlock(); } }, true);
window.addEventListener('keydown', () => { if (!unlocked) { unlocked = true; audio.unlock(); } }, true);

const ui = createUI(document.getElementById('ui-root'), {
  sfx: (n) => audio.sfx(n),
  onMute: () => { st.muted = !st.muted; audio.setMuted(st.muted); meta.save(); return st.muted; },
  onTrain: () => startTraining(),
  onArena: () => openArena(),
  onTry: () => openTry(),
  onOpenBrain: () => ui.brainSheet(brainData()),
  onStyle: (id) => setStyle(id),
  onStopTrain: () => { if (session) session.stop = true; },
  onCheer: (x, y) => cheer(x, y),
  onPrompt: (t) => onPrompt(t),
  onAgent: () => onAgent(),
  onAgentStop: () => stopAgent(),
});
ui.setMuted(st.muted);

/* ---------------- helpers ---------------- */
const hashInt = (s) => parseInt(P.hash(String(s)), 16) >>> 0;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const rand32 = () => (Math.floor(Math.random() * 4294967296) >>> 0);
function lookFor(id, name) { const l = makeLook(hashInt(id)); if (name) l.name = name; return l; }
function botLook(id) { const b = P.BOTS.find((x) => x.id === id) || { name: id }; const l = lookFor('bot:' + id, b.name); if (id === 'sleepy') l.ears = 'none'; return l; }
function rivalList() {
  const src = P.rivals && P.rivals.length ? P.rivals.slice() : P.BOTS.map((b) => ({ id: 'bot-' + b.id, name: b.name, level: b.level, fighter: { kind: 'bot', id: b.id } }));
  src.sort((a, b) => a.level - b.level);
  return src;
}
function myFighter() { return { kind: 'net', genome: st.pet.genome.slice(), skills: st.pet.skills.slice() }; }
function myLook() { return { name: st.pet.name, color: st.pet.color, ears: st.pet.ears, tail: st.pet.tail }; }
function prizeFor(r) { return st.ladder.beaten[r.id] ? 1 : 5 + 3 * r.level; }
function skillDefs() { return P.SKILLS.map((s) => ({ id: s.id, name: s.name, unlock: SKILL_UNLOCK[s.id] || 1, learned: !!(st.pet && st.pet.skills.includes(s.id)) })); }
const canPrompt = () => typeof P.parsePrompt === 'function';
function brainData() {
  const pr = st.pet.prompt;
  return { style: st.pet.style, styles: P.STYLES, skills: skillDefs(), canPrompt: canPrompt(), examples: (canPrompt() && P.PROMPT_EXAMPLES) || [],
    promptText: pr ? pr.text : '', promptPreset: pr ? (pr.preset || null) : st.pet.style };
}
function quoteOf() { const pr = st.pet.prompt; if (pr && pr.text) return pr.text; const s = P.STYLES.find((x) => x.id === st.pet.style); return s ? s.prompt : ''; }
function trainGoals() { const pr = st.pet.prompt; return canPrompt() && pr && pr.goals ? pr.goals : null; }
function homeData() {
  return { name: st.pet.name, level: st.pet.level, maxLevel: P.BOTS.length, style: st.pet.style, styles: P.STYLES, skills: skillDefs(), energy: meta.energy(), guide: st.guide, quote: quoteOf() };
}

/* ---------------- views ---------------- */
let homePet = null;      // my pet's 3D view (persistent)
let other = null;        // opponent view for the current bout
let humanView = null;
let egg = null;
function buildHomePet() {
  if (homePet) homePet.dispose();
  homePet = new Pet(myLook(), PR); scene.add(homePet.root);
  return homePet;
}
function dropOther() { if (other) { other.dispose(); other = null; } }

/* ---------------- camera rig ---------------- */
const cam = { pos: new THREE.Vector3(0, 9, 24), look: new THREE.Vector3(0, 1, 0), tPos: new THREE.Vector3(0, 9, 24), tLook: new THREE.Vector3(0, 1, 0), orbit: 0.4, shake: 0, pushT: 0, pushX: 0, pushZ: 0, az: 0.5, snap: false };
const tmpV = new THREE.Vector3(), tmpV2 = new THREE.Vector3();
function shake(k) { if (!reducedMotion) cam.shake = Math.max(cam.shake, k); }
function updateCamera(dt) {
  const b = bout;
  if (mode === 'hatch') { cam.tPos.set(0, portrait ? 5.5 : 4.6, portrait ? 15 : 11.5); cam.tLook.set(0, portrait ? 1.2 : 1.6, 0); }
  else if (mode === 'home') {
    cam.orbit += dt * (reducedMotion ? 0.03 : 0.09);
    const r = portrait ? 15 : 12.5, hgt = portrait ? 7.5 : 5.6;
    cam.tPos.set(Math.sin(cam.orbit) * r, hgt, Math.cos(cam.orbit) * r);
    cam.tLook.set(0, portrait ? -0.6 : 1.1, 0);
  } else if ((mode === 'train' || mode === 'match' || mode === 'versus' || mode === 'result') && b) {
    const a = b.views[0].root.position, c = b.views[1].root.position;
    let mx = (a.x + c.x) / 2, mz = (a.z + c.z) / 2;
    const sep = Math.hypot(a.x - c.x, a.z - c.z);
    let d = mode === 'train' ? 25 : Math.min(27, Math.max(15, 13 + sep * 0.7));
    if (mode === 'versus') { d = 17; mx = 0; mz = 0; }
    if (portrait) d *= 1.45;
    if (b.human) cam.az += (0 - cam.az) * Math.min(1, dt * 2);
    else cam.az += dt * (reducedMotion ? 0.01 : 0.05);
    let lx = mx * 0.65, lz = mz * 0.65, ly = 1.2;
    if (cam.pushT > 0 && mode === 'match') { cam.pushT -= dt; lx = lx * 0.4 + cam.pushX * 0.6; lz = lz * 0.4 + cam.pushZ * 0.6; d *= 0.72; }
    if (mode === 'train' && portrait) ly = -4.5;
    else if (mode === 'train') ly = -1.5;
    cam.tLook.set(lx, ly, lz);
    cam.tPos.set(lx + Math.sin(cam.az) * d, ly + d * (mode === 'train' ? 0.62 : 0.5), lz + Math.cos(cam.az) * d);
  } else if (mode === 'pose') { /* fixed */ }
  const kp = cam.snap ? 1 : 1 - Math.exp(-dt * 2.6), kl = cam.snap ? 1 : 1 - Math.exp(-dt * 3.6);
  cam.snap = false;
  cam.pos.lerp(cam.tPos, kp); cam.look.lerp(cam.tLook, kl);
  camera.position.copy(cam.pos);
  if (cam.shake > 0.001) { const s = cam.shake; camera.position.x += (Math.random() - 0.5) * s; camera.position.y += (Math.random() - 0.5) * s; camera.position.z += (Math.random() - 0.5) * s; cam.shake *= Math.pow(0.02, dt); }
  camera.lookAt(cam.look);
}

/* ---------------- bouts (match state + interpolated views) ---------------- */
let bout = null;
function newBout(fa, fb, seed, v0, v1, o) {
  const s = P.newMatch(fa, fb, seed);
  const b = { s, fa, fb, seed, views: [v0, v1], speed: o.speed || 1, slow: 1, acc: 0, prev: [{ x: 0, y: 0 }, { x: 0, y: 0 }], quiet: !!o.quiet, human: !!o.human,
    endTick: o.endTick || 0, doneAt: 0, outAt: 0, flyDone: [false, false], started: performance.now(), loser: -1 };
  for (let i = 0; i < 2; i++) {
    const p = s.pets[i]; b.prev[i].x = p.x; b.prev[i].y = p.y;
    const v = b.views[i]; v.resetFly(); v.root.position.set(p.x, 0, p.y); v.root.rotation.set(0, Math.atan2(p.facing.x, p.facing.y), 0); v.setYaw(v.root.rotation.y);
    v.celebrate = 0; v.sulk = 0;
  }
  return b;
}
function boutEvents(b) {
  const ev = b.s.events; if (!ev || !ev.length) return;
  const vol = b.quiet ? 0.45 : 1;
  for (let k = 0; k < ev.length; k++) {
    const e = ev[k], v = b.views[e.i];
    if (e.type === 'bump') {
      fx.impact(e.x, 1.3, e.y, e.power);
      b.views[0].kick(-e.power * 0.9); b.views[1].kick(-e.power * 0.9);
      b.views[1 - e.i].flash('surprised', 0.35);
      audio.sfx('bump', { volume: Math.min(1.4, e.power / 5) * vol, pitch: 0.9 + Math.random() * 0.2 });
      if (!b.quiet && e.power > 3.5) shake(0.18 * Math.min(1.6, e.power / 6));
      stage.cheer(b.quiet ? 0.05 : 0.12);
    } else if (e.type === 'dash') {
      const p = b.s.pets[e.i]; fx.dust(p.x, p.y, 4, 1, 0.4); audio.sfx('dash', { volume: vol });
      v.kick(2);
    } else if (e.type === 'brace') { fx.ringPuff(e.x, e.y, 10); audio.sfx('brace', { volume: vol }); v.kick(-3); }
    else if (e.type === 'feint') { v.feint(); fx.dust(e.x, e.y, 5, 0.8); audio.sfx('feint', { volume: vol }); }
    else if (e.type === 'edge') {
      v.flash('scared', 0.6); audio.sfx('edge', { volume: vol * 0.8 });
      if (!b.quiet) { cam.pushT = 1.0; cam.pushX = e.x; cam.pushZ = e.y; stage.cheer(0.25); }
    } else if (e.type === 'out') {
      b.loser = e.i; b.outAt = performance.now();
      v.launch(e.x, e.y); audio.sfx('out', { volume: vol });
      if (!b.quiet) { shake(0.7); stage.cheer(1.2); setTimeout(() => audio.sfx('cheer'), 250); }
    }
  }
}
function stepBout(b, dt, input) {
  // slow motion just before a known ring-out (AI matches only: we know the end tick from a headless pre-run)
  let slow = 1;
  if (b.endTick && b.endTick < P.MAX_TICKS && !b.quiet) { const left = b.endTick - b.s.t; if (left < 14) slow = reducedMotion ? 0.6 : 0.28; }
  if (b.s.done) slow = b.loser >= 0 && performance.now() - b.outAt < 900 ? 0.5 : 1;
  b.slow += (slow - b.slow) * Math.min(1, dt * 8);
  if (!b.s.done) {
    b.acc += dt * b.speed * b.slow;
    let n = 0;
    while (b.acc >= H_TICK && !b.s.done && n < 10) {
      for (let i = 0; i < 2; i++) { b.prev[i].x = b.s.pets[i].x; b.prev[i].y = b.s.pets[i].y; }
      P.step(b.s, input);
      boutEvents(b);
      b.acc -= H_TICK; n++;
    }
    if (b.s.done && !b.doneAt) b.doneAt = performance.now();
  }
  const alpha = b.s.done ? 1 : Math.min(1, b.acc / H_TICK);
  const vdt = dt * (b.s.done ? b.slow : Math.max(0.35, b.slow));
  let danger = 0;
  for (let i = 0; i < 2; i++) {
    const p = b.s.pets[i], v = b.views[i];
    if (!v.fly) {
      const x = b.prev[i].x + (p.x - b.prev[i].x) * alpha, y = b.prev[i].y + (p.y - b.prev[i].y) * alpha;
      v.root.position.set(x, 0, y);
      if (p.facing.x || p.facing.y) v.setYaw(Math.atan2(p.facing.x, p.facing.y));
    } else if (!b.flyDone[i] && v.hop.position.y < -3.5) {
      b.flyDone[i] = true; const wp = v.root.position; fx.poof(wp.x, -2.6, wp.z); v.root.visible = false; audio.sfx('poof', { volume: 0.6 });
    }
    const rr = Math.hypot(p.x, p.y);
    danger = Math.max(danger, (rr - (EDGE_ZONE - 2)) / 2.4);
    let mood = 'idle';
    const th = b.s.think[i];
    if (p.act === 'stun') mood = 'dizzy';
    else if (rr > EDGE_ZONE - 0.4 && !p.out) mood = 'scared';
    else if (b.s.done) mood = b.s.winner === i ? 'joy' : 'sad';
    else if (th) mood = MOOD_FACE[th.mood] || 'idle';
    else if (p.act === 'dash' || p.act === 'brace' || Math.hypot(p.vx, p.vy) > 2) mood = 'determined';
    v.update(vdt, { speed: Math.hypot(p.vx, p.vy) / VMAX, act: b.s.done ? 'idle' : p.act, mood, edge: Math.max(0, (rr - EDGE_ZONE + 1) / 2) });
    if (p.act === 'dash' && !b.s.done && (frameN & 3) === 0) { const fl = Math.hypot(p.vx, p.vy) || 1; fx.streak(v.root.position.x, 1.1, v.root.position.z, p.vx / fl, p.vy / fl); }
  }
  stage.setDanger(b.s.done ? 0 : Math.max(0, Math.min(1, danger)));
}
function boutOverlays(b, showBubbles) {
  for (let i = 0; i < 2; i++) {
    const th = b.s.think[i], v = b.views[i], arrow = stage.arrows[i];
    const p = b.s.pets[i];
    const show = showBubbles && th && !b.s.done && !v.fly;
    if (!show) { ui.bubble(i, false); arrow.visible = false; continue; }
    const wx = th.want.x, wy = th.want.y, wl = Math.hypot(wx, wy);
    tmpV.set(v.root.position.x, 2.75, v.root.position.z).project(camera);
    const sx = (tmpV.x + 1) / 2 * W, sy = (1 - tmpV.y) / 2 * Hh;
    tmpV.set(v.root.position.x, 0, v.root.position.z).project(camera);
    tmpV2.set(v.root.position.x + (wl > 1e-6 ? wx / wl : 0) * 2.5, 0, v.root.position.z + (wl > 1e-6 ? wy / wl : 0) * 2.5).project(camera);
    const ang = Math.atan2(-(tmpV2.y - tmpV.y) * Hh, (tmpV2.x - tmpV.x) * W);
    ui.bubble(i, tmpV.z < 1, sx, sy, th.mood, ang, wl);
    if (wl > 0.12) {
      arrow.visible = true;
      const nx = wx / wl, nz = wy / wl;
      arrow.position.set(v.root.position.x + nx * 1.35, 0.05, v.root.position.z + nz * 1.35);
      arrow.rotation.y = Math.atan2(-nz, nx);
      arrow.scale.setScalar(0.55 + Math.min(1, wl) * 0.75);
      arrow.material.color.set(i === 0 ? 0xe9f4a4 : 0x8f9cff);
      arrow.material.opacity = p.act === 'stun' ? 0.25 : 0.8;
    } else arrow.visible = false;
  }
}
function hideOverlays() { ui.bubble(0, false); ui.bubble(1, false); stage.arrows[0].visible = false; stage.arrows[1].visible = false; }

/* ---------------- modes ---------------- */
let mode = 'boot';
function setMode(m) {
  mode = m; ui.setMode(m); meta.setMode(m);
  audio.music(m === 'home' ? 'home' : m === 'train' ? 'train' : (m === 'match' || m === 'versus') ? 'match' : 'none');
}

/* ---- hatch ---- */
function startHatch() {
  setMode('hatch');
  egg = new Egg(1.45); scene.add(egg.root);
  ui.hatchHint(true);
  cam.snap = true;
}
let hatching = false;
function tapEgg() {
  if (!egg || hatching) return;
  const n = egg.tap();
  audio.sfx('crack', { pitch: 0.9 + n * 0.12 });
  fx.dust(0, 0, 3, 0.6); shake(0.05);
  if (n >= 3) { hatching = true; setTimeout(hatch, 380); }
}
function hatch() {
  ui.hatchHint(false);
  egg.burst(scene);
  const seed = rand32();
  const look = makeLook(seed);
  const genome = P.newGenome(seed);
  st.pet = { name: look.name, color: look.color, ears: look.ears, tail: look.tail, seed, genome, gen: 0, trainSeed: (seed ^ 0x5bd1e995) >>> 0, style: 'brave', skills: [], level: 0, born: Date.now() };
  st.guide = 1;
  meta.record('hatch', look.name + '，大脑 ' + P.genomeHash(genome));
  buildHomePet();
  homePet.root.position.set(0, 0, 0); homePet.jump(7); homePet.flash('joy', 2.2); homePet.celebrate = 1.6;
  homePet.setYaw(Math.atan2(cam.pos.x, cam.pos.z));
  fx.confetti(0, 2, 0, 80); fx.sparkle(0, 1.5, 0, 16); audio.sfx('hatch'); shake(0.15); stage.cheer(1);
  meta.flush();
  setTimeout(() => { if (egg) { egg.dispose(); egg = null; } hatching = false; goHome(); ui.toast(st.pet.name); }, 1700);
}

/* ---- home ---- */
function goHome(react) {
  dropOther(); if (humanView) { humanView.dispose(); humanView = null; }
  bout = null; hideOverlays(); stage.setDanger(0);
  if (!homePet) buildHomePet();
  homePet.resetFly(); homePet.root.visible = true; homePet.root.position.set(0, 0, 0);
  homePet.setYaw(Math.atan2(cam.pos.x, cam.pos.z));
  if (react === 'win') { homePet.celebrate = 3; homePet.flash('joy', 3); }
  else if (react === 'lose') { homePet.sulk = 3; homePet.flash('sad', 3); }
  setMode('home');
  ui.setHome(homeData());
}
let idleT = 0;
function homeTick(dt) {
  if (!homePet) return;
  idleT -= dt;
  if (idleT < 0) {
    idleT = 2.5 + Math.random() * 3;
    const r = Math.random();
    if (r < 0.35) homePet.setYaw(Math.atan2(cam.pos.x, cam.pos.z) + (Math.random() - 0.5) * 1.6);
    else if (r < 0.55) { homePet.jump(3.5); }
    else homePet.setYaw(Math.atan2(cam.pos.x, cam.pos.z));
  }
  homePet.update(dt, { speed: 0, act: 'idle', mood: 'idle', edge: 0 });
}
function setStyle(id) {
  const s = P.STYLES.find((x) => x.id === id); if (!s || !st.pet) return;
  st.pet.style = id;
  if (s.goals) st.pet.prompt = { text: s.prompt, goals: s.goals, preset: id }; else delete st.pet.prompt;
  meta.record('style', s.name + '：“' + s.prompt + '”'); meta.save();
  audio.sfx('uiSelect'); ui.setHome(homeData());
  if (homePet) { homePet.jump(4); homePet.flash(id === 'brave' ? 'determined' : id === 'steady' ? 'idle' : 'happy', 1.2); }
}
function petScreen() {
  const p = homePet ? homePet.root.position : { x: 0, z: 0 };
  tmpV.set(p.x, 2.9, p.z).project(camera);
  return { x: (tmpV.x + 1) / 2 * W, y: (1 - tmpV.y) / 2 * Hh };
}
function onPrompt(text) {
  if (!canPrompt() || !st.pet || !homePet) return { ok: false };
  let r = null;
  try { r = P.parsePrompt(text); } catch (e) { r = null; }
  const und = r && Array.isArray(r.understood) ? r.understood : [];
  const pos = petScreen();
  if (!und.length || !r.goals) {
    homePet.tilt = 1.6; homePet.flash('surprised', 1.6); ui.question(pos.x, pos.y); audio.sfx('squeak', { pitch: 0.8 });
    return { ok: false };
  }
  const t = String(text);
  st.pet.prompt = { text: t, goals: r.goals };
  meta.record('prompt', '“' + (t.length > 24 ? t.slice(0, 24) + '…' : t) + '”：' + und.map((u) => u.effect).join('、'));
  meta.save();
  homePet.perk = 1.2; homePet.jump(4.5); homePet.kick(-4); homePet.flash('happy', 2);
  setTimeout(() => homePet && homePet.kick(-3), 350);
  ui.flyChips(und.map((u) => String(u.effect)), pos.x, pos.y);
  audio.sfx('uiSelect'); setTimeout(() => audio.sfx('squeak'), 300);
  ui.setHome(homeData());
  return { ok: true };
}
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
canvas.addEventListener('pointerdown', (e) => {
  if (mode === 'hatch') { tapEgg(); return; }
  if (mode === 'home' && homePet) {
    ndc.set(e.clientX / W * 2 - 1, -(e.clientY / Hh) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    if (ray.intersectObject(homePet.root, true).length) {
      homePet.poke(); audio.sfx(Math.random() < 0.5 ? 'giggle' : 'boing', { pitch: 0.9 + Math.random() * 0.3 });
      fx.sparkle(0, 2, 0, 8); fx.dust(0, 0, 3, 0.5);
    }
  }
});

/* ---- training ---- */
let session = null;
function makeTrainer(genome, skills, style, seed, onReady) {
  const goals = trainGoals();
  // Prefer a Worker (no main-thread hitches); fall back to the main thread.
  const t = { worker: null, local: null, pending: false, onResult: null, dead: false };
  if (!AUTOTEST && !SHOT && typeof Worker !== 'undefined') {
    try {
      const w = new Worker('train-worker.js');
      w.onmessage = (e) => {
        const m = e.data || {};
        if (m.type === 'ready') onReady && onReady(m.level);
        else if (m.type === 'step') { t.pending = false; t.onResult && t.onResult(m, m.genome); }
        else if (m.type === 'error') { t.worker = null; w.terminate(); startLocal(); }
      };
      w.onerror = () => { t.worker = null; try { w.terminate(); } catch (err) { /* ignore */ } startLocal(); };
      w.postMessage({ cmd: 'start', genome, style, skills, seed, goals });
      t.worker = w;
    } catch (err) { t.worker = null; }
  }
  function startLocal() {
    if (t.local) return;
    const o = { style, skills, seed }; if (goals) o.goals = goals;
    t.local = P.newTrainer(genome, o);
    t.pending = false;
    onReady && onReady(t.local.level);
  }
  if (!t.worker) startLocal();
  t.request = () => {
    if (t.pending || t.dead) return;
    t.pending = true;
    if (t.worker) t.worker.postMessage({ cmd: 'step' });
    else { const r = P.trainStep(t.local); t.pending = false; t.onResult && t.onResult(r, t.local.genome); }
  };
  t.stop = () => { t.dead = true; if (t.worker) t.worker.terminate(); t.worker = null; };
  return t;
}
function startTraining() {
  if (!st.pet || mode !== 'home') return;
  if (meta.energy() <= 0) { audio.sfx('nope'); meta.openPanel('energy'); return; }
  meta.spendEnergy();
  const pet = st.pet;
  const s = session = {
    gens: 0, startLevel: pet.level, trainerLevel: pet.level, lastReq: 0, stop: false, endAt: 0, pauseUntil: 0,
    newBrain: pet.genome.slice(), boutGenome: pet.genome.slice(), startGen: pet.gen, finished: false,
  };
  const seed = (pet.trainSeed + pet.gen * 7919 + 1) >>> 0;
  s.trainer = makeTrainer(pet.genome.slice(), pet.skills.slice(), pet.style, seed, (lv) => { s.trainerLevel = lv; });
  s.trainer.onResult = (r, genome) => onTrainResult(s, r, genome);
  setMode('train');
  hideOverlays();
  trainBout(s);
  ui.trainStart({ level: pet.level, botLook: botLook(s.botId), botCss: colorOf(botLook(s.botId).color).css, botName: P.BOTS.find((b) => b.id === s.botId).name });
  audio.sfx('uiSelect');
}
function trainBout(s) {
  const N = P.BOTS.length;
  const bot = P.BOTS[Math.min(s.trainerLevel, N - 1)];
  const changed = s.botId !== bot.id;
  s.botId = bot.id;
  if (!other || changed) { dropOther(); other = new Pet(botLook(bot.id), PR); scene.add(other.root); if (changed && mode === 'train') ui.trainBot({ botLook: botLook(bot.id), botCss: colorOf(botLook(bot.id).color).css, botName: bot.name }); }
  homePet.root.visible = true; other.root.visible = true;
  s.boutGenome = s.newBrain.slice();
  bout = newBout({ kind: 'net', genome: s.boutGenome, skills: st.pet.skills.slice() }, { kind: 'bot', id: bot.id }, rand32(), homePet, other, { speed: TRAIN_SPEED, quiet: true });
}
function onTrainResult(s, r, genome) {
  if (s !== session || s.finished) return;
  const pet = st.pet;
  s.gens++;
  s.trainerLevel = r.level;
  if (r.improved) s.newBrain = genome.slice();
  let levelUp = false;
  if (r.level > pet.level) {
    pet.level = r.level; pet.genome = genome.slice(); levelUp = true;
  } else if (r.level === pet.level && r.improved) pet.genome = genome.slice();
  ui.trainUpdate({ gen: s.gens, fitness: r.fitness, level: pet.level, levelUp });
  audio.sfx(r.improved ? 'improve' : 'gen', { pitch: 0.8 + Math.min(1.2, s.gens / 30) });
  if (r.improved && homePet) { homePet.kick(-2); fx.sparkle(homePet.root.position.x, 2.2, homePet.root.position.z, 3); }
  if (levelUp) doLevelUp(s);
  meta.save();
}
function doLevelUp(s) {
  const pet = st.pet;
  const learned = [];
  for (const sk of P.SKILLS) if ((SKILL_UNLOCK[sk.id] || 1) <= pet.level && !pet.skills.includes(sk.id)) { pet.skills.push(sk.id); learned.push(sk); meta.record('skill', pet.name + ' 学会「' + sk.name + '」（Lv' + pet.level + '）'); }
  s.pauseUntil = performance.now() + (AUTOTEST ? 500 : (learned.length ? 3000 : 2300));
  audio.sfx('levelup'); stage.cheer(1);
  const hp = homePet.root.position;
  fx.confetti(hp.x, 2.5, hp.z, 110); fx.sparkle(hp.x, 2, hp.z, 20);
  homePet.celebrate = 2.5; homePet.flash('joy', 2.5);
  ui.levelUp(pet.level, learned[0] ? { id: learned[0].id, name: learned[0].name } : null);
  if (learned.length) {
    // the new move is used from now on: restart the trainer with the new skill set
    s.trainer.stop();
    s.trainer = makeTrainer(pet.genome.slice(), pet.skills.slice(), pet.style, (pet.trainSeed + pet.gen * 7919 + s.gens * 31 + 7) >>> 0, (lv) => { s.trainerLevel = lv; });
    s.trainer.onResult = (r, g) => onTrainResult(s, r, g);
    s.newBrain = pet.genome.slice();
  }
}
function trainTick(dt, now) {
  const s = session; if (!s || !bout) return;
  stepBout(bout, dt, null);
  boutOverlays(bout, true);
  ui.drawTrainBrain(s.boutGenome, bout.s.think[0], now / 1000);
  const busy = now < s.pauseUntil;
  if (!s.stop && s.gens < TRAIN_GENS && !busy && now - s.lastReq > GEN_MS) { s.lastReq = now; s.trainer.request(); }
  // keep the ring lively: replace the sparring bout when it ends or runs long, using the newest brain
  const age = now - bout.started;
  if ((bout.s.done && now - bout.doneAt > 900) || age > 9000) {
    if ((s.gens >= TRAIN_GENS || s.stop) && !s.endAt) s.endAt = now;
    if (!s.endAt) trainBout(s);
  }
  if ((s.gens >= TRAIN_GENS || s.stop) && !s.endAt && now - s.lastReq > 2500) s.endAt = now;
  if (s.endAt && !s.finished && !busy) endTraining(s);
}
async function endTraining(s) {
  s.finished = true; s.trainer.stop();
  const pet = st.pet;
  pet.gen += s.gens;
  const up = pet.level - s.startLevel;
  meta.record('train', pet.name + ' 训练 ' + s.gens + ' 代（共 ' + pet.gen + ' 代），Lv ' + s.startLevel + ' → ' + pet.level + '，大脑 ' + P.genomeHash(pet.genome) + '，能量 -1');
  if (st.guide === 1) st.guide = 2;
  meta.flush();
  lastTrain = { gens: s.gens, level: pet.level, up, n: (lastTrain ? lastTrain.n : 0) + 1 };
  hideOverlays();
  await ui.trainDone({ level: pet.level, up, gens: s.gens });
  session = null;
  goHome(up > 0 ? 'win' : null);
}
let lastTrain = null;

/* ---- arena ---- */
function ladderEntries() {
  const list = rivalList();
  let nextFound = false;
  return list.map((r) => {
    const beaten = !!st.ladder.beaten[r.id];
    let state = beaten ? 'beaten' : 'locked';
    if (!beaten && !nextFound) { state = 'next'; nextFound = true; }
    const look = lookFor(r.id, r.name);
    return { id: r.id, name: r.name, level: r.level, look, css: colorOf(look.color).css, state, prize: state === 'locked' ? 0 : prizeFor(r), rival: r };
  });
}
function openArena() {
  if (!st.pet || mode !== 'home') return;
  ui.ladder(ladderEntries(), (e) => startMatch({ rival: e.rival, look: e.look, human: false }));
}
function openTry() {
  if (!st.pet || mode !== 'home') return;
  const mine = { id: '__mine', name: st.pet.name, level: st.pet.level, look: myLook(), css: colorOf(st.pet.color).css, state: 'next', prize: 1, rival: { id: '__mine', name: st.pet.name, level: st.pet.level, fighter: myFighter() } };
  const rest = ladderEntries().filter((e) => e.state !== 'locked').map((e) => Object.assign({}, e, { state: e.state === 'beaten' ? 'beaten' : 'open', prize: 1 }));
  ui.tryPick([mine].concat(rest), (e) => startMatch({ rival: e.rival, look: e.look, human: true, mine: e.id === '__mine' }));
}
let matchInfo = null;
async function startMatch(o) {
  if (mode !== 'home') return;
  const seed = rand32();
  const opp = o.rival;
  const human = !!o.human;
  const fa = human ? { kind: 'human' } : myFighter();
  const fb = o.mine ? myFighter() : opp.fighter;
  let endTick = 0;
  if (!human) { try { endTick = P.runMatch(fa, fb, seed).ticks; } catch (e) { endTick = 0; } }
  // views
  dropOther();
  let v0 = homePet;
  if (human) {
    const avoid = o.look.color;
    const col = (PET_COLORS.find((c) => c.id === 'snow' && c.id !== avoid) || PET_COLORS.find((c) => c.id !== avoid)).id;
    humanView = new Pet({ name: '你', color: col, ears: 'none', tail: 'none' }, PR); scene.add(humanView.root); v0 = humanView;
    homePet.root.visible = false;
  }
  other = new Pet(o.look, PR); scene.add(other.root);
  const L = human ? { name: '你', look: { color: humanView.look.color, ears: 'none' }, css: colorOf(humanView.look.color).css, level: null, human: true } : { name: st.pet.name, look: myLook(), css: colorOf(st.pet.color).css, level: st.pet.level };
  const Rr = { name: opp.name, look: o.look, css: colorOf(o.look.color).css, level: opp.level };
  meta.record('enter', L.name + ' 对 ' + Rr.name + (human ? '（亲自上）' : '') + '，种子 ' + seed);
  bout = newBout(fa, fb, seed, v0, other, { speed: MATCH_SPEED, human, endTick });
  matchInfo = { opp, human, mine: !!o.mine, L, R: Rr, seed, done: false, settled: false, win: false, reward: 0 };
  // versus intro: both pets drop in
  setMode('versus');
  cam.az = human ? 0 : cam.az;
  for (let i = 0; i < 2; i++) { const v = bout.views[i]; v.hop.position.y = 14 + i * 3; v.jumpY = 14 + i * 3; v.jumpV = -2; }
  audio.sfx('drum');
  setTimeout(() => { audio.sfx('drum', { pitch: 1.2 }); fx.dust(bout.views[0].root.position.x, bout.views[0].root.position.z, 8, 1.2); shake(0.25); }, 520);
  setTimeout(() => { if (!bout) return; audio.sfx('drum', { pitch: 1.4 }); fx.dust(bout.views[1].root.position.x, bout.views[1].root.position.z, 8, 1.2); shake(0.25); stage.cheer(0.8); }, 820);
  ui.matchStart({ left: L, right: Rr, human, brain: !human });
  await ui.versus(L, Rr);
  audio.sfx('gong');
  await ui.countdown();
  setMode('match');
  bout.started = performance.now();
}
function matchTick(dt, now) {
  const b = bout; if (!b) return;
  if (mode === 'versus') {
    for (let i = 0; i < 2; i++) b.views[i].update(dt, { speed: 0, act: 'idle', mood: 'determined', edge: 0 });
    return;
  }
  const input = b.human && !b.s.done ? toWorldInput(ui.getInput()) : null;
  stepBout(b, dt, input);
  boutOverlays(b, true);
  if (!b.human) ui.drawMiniBrain(b.fa.genome, b.s.think[0], now / 1000);
  ui.matchUpdate({ s0: b.s.pets[0].stamina, s1: b.s.pets[1].stamina, left: Math.max(0, (P.MAX_TICKS - b.s.t) / P.TICK_HZ) });
  if (b.s.done && !matchInfo.done && now - b.doneAt > (b.loser >= 0 ? 1500 : 500)) finishMatch();
}
const inp = { ax: 0, ay: 0, btn: 0 };
function toWorldInput(i) {
  // screen stick -> world direction, relative to the camera's ground heading
  const fx_ = cam.look.x - camera.position.x, fz = cam.look.z - camera.position.z, fl = Math.hypot(fx_, fz) || 1;
  const fwx = fx_ / fl, fwz = fz / fl, rx = -fwz, rz = fwx;
  let ax = rx * i.ax + fwx * -i.ay, ay = rz * i.ax + fwz * -i.ay;
  const l = Math.hypot(ax, ay); if (l > 1) { ax /= l; ay /= l; }
  inp.ax = ax; inp.ay = ay; inp.btn = i.btn; return inp;
}
async function finishMatch() {
  const m = matchInfo, b = bout; m.done = true;
  hideOverlays();
  const s = b.s;
  const rec = { a: m.human ? { kind: 'tape', inputs: s.tape.slice() } : b.fa, b: b.fb, seed: b.seed, winner: s.winner, ticks: s.t, digest: P.digest(s) };
  const win = s.winner === 0;
  const first = !m.human && !st.ladder.beaten[m.opp.id];
  const reward = win ? (m.human ? 1 : (first ? 5 + 3 * m.opp.level : 1)) : 0;
  m.win = win; m.reward = reward;
  meta.record('result', (win ? '胜' : '负') + '：' + m.L.name + ' 对 ' + m.R.name + '，' + s.t + ' 帧' + (s.reason === 'time' ? '（时间到）' : '') + '，摘要 ' + rec.digest, { rec });
  at('matchDone win=' + (win ? 1 : 0));
  const winnerView = b.views[s.winner];
  winnerView.celebrate = 4; winnerView.flash('joy', 4);
  if (b.loser < 0) b.views[1 - s.winner].sulk = 4;
  fx.confetti(winnerView.root.position.x, 2.5, winnerView.root.position.z, win ? 120 : 40);
  audio.sfx(win ? 'win' : 'lose'); stage.cheer(1);
  setMode('result');
  await ui.result(win, m.human ? '' : (win && first ? '首胜' : ''));
  const res = await meta.settleMatch(rec, { reward, win, label: m.human ? '亲自上' : (first && win ? '首次击败 ' + m.R.name : '') });
  m.settled = true; m.reward = res.reward; m.verified = res.verified;
  if (res.verified && win && !m.human) st.ladder.beaten[m.opp.id] = true;
  st.matches++;
  if (st.guide === 2) st.guide = 3;
  meta.flush();
  at('settled reward=' + res.reward + (res.verified ? '' : ' unverified'));
  goHome(m.human ? (win ? null : null) : (win ? 'win' : 'lose'));
}
function cheer(x, y) {
  stage.cheer(0.35);
  const a = Math.random() * Math.PI * 2;
  fx.sparkle(Math.cos(a) * (R + 3), 1 + Math.random() * 2, Math.sin(a) * (R + 3), 10, undefined);
  audio.sfx('cheer', { volume: 0.5 });
  void x; void y;
}

/* ---------------- autonomous agent (自动托管) ---------------- */
let agent = null;
function onAgent() {
  if (agent) { stopAgent(); return; }
  if (!st.pet || mode !== 'home') return;
  const pr = st.agentPrefs || {};
  ui.agentSheet({ allowSpend: !!pr.allowSpend, cap: pr.cap || 4, max: AGENT_MAX }, (o) => { st.agentPrefs = o; meta.save(); runAgent(o); });
}
function stopAgent() { if (!agent) return; agent.on = false; if (session) session.stop = true; ui.agent(true, 'Agent：收工中…'); }
function feed(t) { if (agent) ui.agent(true, 'Agent：' + t); }
function agentTarget() {
  const list = ladderEntries();
  const next = list.find((e) => e.state === 'next');
  if (next && next.level <= st.pet.level) return { e: next, first: true };
  const beaten = list.filter((e) => e.state === 'beaten');
  if (beaten.length) return { e: beaten[beaten.length - 1], first: false };
  return null;
}
async function agentTrain() {
  const n0 = lastTrain ? lastTrain.n : 0, lv0 = st.pet.level;
  feed('去训练');
  startTraining();
  if (mode !== 'train') return false;
  agent.steps++;
  await waitFor(() => mode === 'home' && lastTrain && lastTrain.n > n0, 120000, 'agent train');
  feed('训练 ' + lastTrain.gens + ' 代，' + (st.pet.level > lv0 ? '升到 Lv.' + st.pet.level : '还是 Lv.' + st.pet.level));
  return true;
}
async function agentFight(t) {
  feed('挑战 ' + t.e.name);
  startMatch({ rival: t.e.rival, look: t.e.look, human: false });
  agent.steps++; agent.matches++;
  await waitFor(() => matchInfo && matchInfo.settled && mode === 'home', 120000, 'agent match');
  if (matchInfo.win) agent.wins++;
  agent.earned += matchInfo.reward;
  feed('挑战 ' + t.e.name + '，' + (matchInfo.win ? '赢了，+' + matchInfo.reward + ' pbUSD' : '输了'));
}
async function runAgent(o) {
  agent = { on: true, steps: 0, matches: 0, wins: 0, earned: 0, spent: 0, allowSpend: !!o.allowSpend, cap: o.cap || 4 };
  meta.setAgent(true); ui.agent(true, 'Agent：开工');
  try {
    while (agent.on && agent.steps < AGENT_MAX) {
      await waitFor(() => mode === 'home' || !agent.on, 120000, 'agent home');
      if (!agent.on) break;
      await wait(AUTOTEST ? 300 : 1400);
      if (!agent.on) break;
      let acted = false;
      if (meta.energy() > 0) { acted = await agentTrain(); await wait(AUTOTEST ? 200 : 1200); }
      if (!agent.on || agent.steps >= AGENT_MAX) break;
      const t = agentTarget();
      if (t) { await agentFight(t); acted = true; await wait(AUTOTEST ? 200 : 1200); }
      if (!agent.on || agent.steps >= AGENT_MAX) break;
      if (meta.energy() <= 0) {
        const price = 2;
        if (agent.allowSpend && agent.spent + price <= agent.cap && meta.balance >= price && meta.buyEnergy()) {
          agent.spent += price; agent.steps++; feed('花 ' + price + ' pbUSD 补满能量');
        } else if (!acted) {
          if (AUTOTEST) break;
          while (agent.on && meta.energy() <= 0) { const ms = meta.energyNextMs(); feed('等能量 ' + Math.floor(ms / 60000) + ':' + String(Math.floor(ms / 1000) % 60).padStart(2, '0')); await wait(1000); }
        }
      }
    }
  } catch (err) {
    feed('出错停下');
    if (AUTOTEST) document.title = 'ERR:agent ' + (err && err.message || err);
  }
  const sum = { steps: agent.steps, matches: agent.matches, wins: agent.wins, earned: agent.earned, spent: agent.spent };
  agent = null; meta.setAgent(false); ui.agent(false);
  lastAgent = sum;
  if (mode === 'home') ui.setHome(homeData());
  await ui.agentSummary(sum);
}
let lastAgent = null;

/* ---------------- pose (screenshots) ---------------- */
const POSE_EXPR = ['idle', 'happy', 'determined', 'scared', 'dizzy', 'sad', 'surprised', 'joy', 'sleepy'];
let poseList = [];
function startPose(n) {
  setMode('pose');
  document.getElementById('ui-root').style.display = 'none';
  document.getElementById('meta-root').style.display = 'none';
  for (let k = 0; k < 5; k++) {
    const look = makeLook(n * 5 + k + 1); look.color = PET_COLORS[(n + k) % PET_COLORS.length].id;
    const p = new Pet(look, PR); p.root.position.set((k - 2) * 3.1, 0, 0); p.setYaw(0); p.root.rotation.y = 0; scene.add(p.root);
    p.expr0 = POSE_EXPR[(n + k) % POSE_EXPR.length];
    poseList.push(p);
  }
  cam.tPos.set(0, 4.2, portrait ? 22 : 13); cam.tLook.set(0, 1.2, 0); cam.snap = true;
  document.title = 'POSE:' + n;
}

/* ---------------- main loop ---------------- */
let last = performance.now(), frameN = 0, ema = 16, slowFor = 0, lastFrameAt = 0;
function frame(now) {
  lastFrameAt = performance.now();
  if (SHOT && frameN % 10 === 0 && !String(document.title).startsWith('ERR')) document.title = 'SHOT:' + mode + ' f=' + frameN + ' gens=' + (session ? session.gens : '-') + ' rt=' + Math.round(performance.now());
  if (AUTOTEST && window.__at && frameN % 20 === 0 && !String(document.title).startsWith('ERR')) document.title = 'AT:' + window.__at + ' f=' + frameN + ' rt=' + Math.round(performance.now());
  const dt = Math.min(0.05, Math.max(0, (now - last) / 1000)); last = now; frameN++;
  try {
    if (mode === 'hatch' && egg) egg.update(dt);
    if (mode === 'hatch' && homePet) homePet.update(dt, { speed: 0, act: 'idle', mood: 'joy', edge: 0 });
    else if (mode === 'home') homeTick(dt);
    else if (mode === 'train') trainTick(dt, now);
    else if (mode === 'match' || mode === 'versus' || mode === 'result') matchTick(dt, now);
    else if (mode === 'pose') for (const p of poseList) p.update(dt, { speed: 0, act: p.expr0 === 'dizzy' ? 'stun' : 'idle', mood: p.expr0, edge: 0 });
    if (egg && egg.halves) egg.update(dt);
    updateCamera(dt);
    fx.update(dt);
    stage.update(dt, frameN);
    if (frameN % (AUTOTEST ? 6 : SHOT ? 15 : 1) === 0) { if (useBloom) composer.render(); else renderer.render(scene, camera); }
  } catch (e) {
    document.title = 'ERR:' + (e && e.message || e) + ' @frame';
    console.error(e);
  }
  // adaptive quality
  ema += ((dt * 1000) - ema) * 0.05;
  if (!AUTOTEST && !SHOT && ema > 30 && frameN > 120) { slowFor += dt; if (slowFor > 2) degrade(); } else slowFor = Math.max(0, slowFor - dt);
  requestAnimationFrame(frame);
}
let degradeLevel = 0;
function degrade() {
  slowFor = 0; ema = 20;
  if (degradeLevel === 0) { useBloom = false; renderer.toneMapping = THREE.ACESFilmicToneMapping; fx.setBudget(0.6); }
  else if (degradeLevel === 1) { dpr = 1; renderer.setPixelRatio(1); resize(); fx.setBudget(0.4); }
  degradeLevel++;
}
// headless / background-throttled browsers may not deliver rAF; keep the sim alive with a timer fallback
setInterval(() => { if (performance.now() - lastFrameAt > 250) frame(performance.now()); }, 50);
if (isTouch || dpr > 1.5) { /* start without bloom on small GPUs if the first frames are slow; degrade() handles it */ }

/* ---------------- boot ---------------- */
function boot() {
  const bootEl = document.getElementById('boot'); if (bootEl) { bootEl.style.opacity = '0'; setTimeout(() => bootEl.remove(), 600); }
  if (POSE !== null) { startPose(POSE); }
  else if (SHOT) { shotSetup(SHOT); }
  else if (!st.pet) startHatch();
  else { buildHomePet(); cam.snap = true; goHome(); }
  requestAnimationFrame(frame);
  setInterval(() => { if (mode === 'home' && st.pet) ui.setHome(homeData()); }, 5000);
  if (AUTOTEST) autotest();
}

/* ---------------- ?shot=<screen>: jump straight to a screen for screenshots ---------------- */
function shotSetup(k) {
  const seed = 20261213, look = makeLook(seed);
  const tr = P.newTrainer(P.newGenome(seed), { style: 'brave', skills: ['dash'], seed: 3 });
  for (let i = 0; i < 12; i++) P.trainStep(tr);
  st.pet = { name: look.name, color: look.color, ears: look.ears, tail: look.tail, seed, genome: tr.genome.slice(), gen: 12, trainSeed: 9, style: 'brave', skills: ['dash'], level: Math.max(1, tr.level), born: Date.now() };
  st.guide = k === 'home' ? 2 : 3; st.cents = 1250;
  meta.record('hatch', look.name); meta.record('train', look.name + ' 训练 12 代'); meta.topup('card', 10);
  if (k === 'hatch') { st.pet = null; startHatch(); return; }
  buildHomePet(); cam.snap = true; goHome();
  setTimeout(() => {
    if (k === 'brain') ui.brainSheet(brainData());
    else if (k === 'ladder') openArena();
    else if (k === 'wallet') meta.openPanel('wallet');
    else if (k === 'ledger') { const e = ladderEntries()[0]; const fa = myFighter(), fb = e.rival.fighter; const r = P.runMatch(fa, fb, 5); meta.record('result', '测试', { rec: { a: fa, b: fb, seed: 5, winner: r.winner, ticks: r.ticks, digest: r.digest } }); meta.openPanel('ledger'); }
    else if (k === 'agent') { st.ladder.beaten[ladderEntries()[0].id] = true; runAgent({ allowSpend: false }); }
    else if (k === 'train') startTraining();
    else if (k === 'match') { const e = ladderEntries()[1]; startMatch({ rival: e.rival, look: e.look, human: false }); }
    else if (k === 'try') { const e = ladderEntries()[0]; startMatch({ rival: e.rival, look: e.look, human: true }); }
    else if (k === 'settle') { const e = ladderEntries()[0]; const fa = myFighter(), fb = e.rival.fighter; const r = P.runMatch(fa, fb, 11); meta.settleMatch({ a: fa, b: fb, seed: 11, winner: r.winner, ticks: r.ticks, digest: r.digest }, { reward: 8, win: true, label: '首次击败 ' + e.name }); }
    else if (k === 'prompt') { onPrompt('多用冲撞，别靠近边缘'); }
    else if (k === 'confused') { onPrompt('今天天气不错'); }
  }, 300);
}

/* ---------------- autotest: hatch -> train -> ladder match -> settlement ---------------- */
async function waitFor(fn, ms, what) {
  const t0 = performance.now();
  while (!fn()) { if (performance.now() - t0 > ms) throw new Error('timeout ' + what); await wait(50); }
}
async function autotest() {
  try {
    at('boot');
    await wait(400);
    await waitFor(() => mode === 'hatch', 3000, 'hatch');
    for (let i = 0; i < 3; i++) { tapEgg(); await wait(220); }
    await waitFor(() => mode === 'home', 6000, 'home');
    at('hatched');
    await wait(300);
    if (AUTOTEST_AGENT) {
      runAgent({ allowSpend: false });
      await waitFor(() => lastAgent, 120000, 'agent');
      at('agentDone steps=' + lastAgent.steps + ' matches=' + lastAgent.matches + ' wins=' + lastAgent.wins + ' earned=' + lastAgent.earned + ' level=' + st.pet.level + ' agentRows=' + st.ledger.filter((r) => r.agent).length);
      return;
    }
    startTraining();
    await waitFor(() => mode === 'train', 2000, 'train');
    at('training');
    await waitFor(() => mode === 'home' && lastTrain, 30000, 'trained');
    at('trained gen=' + lastTrain.gens + ' level=' + lastTrain.level);
    await wait(400);
    const e = ladderEntries()[0];
    startMatch({ rival: e.rival, look: e.look, human: false });
    await waitFor(() => matchInfo && matchInfo.done, 30000, 'match');
    await waitFor(() => matchInfo.settled, 12000, 'settle');
    await wait(500);
    at('settled reward=' + matchInfo.reward + ' verified=' + (matchInfo.verified ? 1 : 0) + ' win=' + (matchInfo.win ? 1 : 0) + ' level=' + st.pet.level + ' ledger=' + st.ledger.length);
  } catch (err) {
    document.title = 'ERR:' + (err && err.message || err);
  }
}

boot();
