// 破壁 Breaker — procedural WebAudio. No files. Contract: INTERFACE.md. Never throws.

const NAMES = new Set(['swing', 'swingHeavy', 'hit', 'hitHeavy', 'dodge', 'hurt', 'enemyDie', 'step', 'rune', 'runeFail',
  'shieldCrack', 'breakBoom', 'bossRoar', 'bossSlam', 'uiMove', 'uiSelect', 'pickup', 'victory', 'defeat']);
const MAX_VOICES = 14;           // concurrent sfx
const MIN_GAP = { step: 0.06, hit: 0.025, swing: 0.03, uiMove: 0.03, rune: 0.04 };

export function createAudio() {
  let ctx = null, master = null, sfxBus = null, musicBus = null, comp = null, noiseBuf = null, verb = null;
  let muted = false;
  let voices = 0;
  const lastAt = Object.create(null);
  let musicState = 'none';
  let current = null;              // { state, gain, step, nextTime }
  let timer = null;
  const AC = typeof window !== 'undefined' ? (window.AudioContext || window.webkitAudioContext) : null;

  const safe = (fn) => (...a) => { try { return fn(...a); } catch (e) { /* audio must never break the game */ } };

  function build() {
    if (ctx || !AC) return;
    ctx = new AC();
    comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.knee.value = 10; comp.ratio.value = 6; comp.attack.value = 0.003; comp.release.value = 0.2;
    master = ctx.createGain(); master.gain.value = muted ? 0 : 0.8;
    sfxBus = ctx.createGain(); sfxBus.gain.value = 0.9;
    musicBus = ctx.createGain(); musicBus.gain.value = 0.42;
    sfxBus.connect(comp); musicBus.connect(comp); comp.connect(master); master.connect(ctx.destination);
    // noise buffer
    const len = ctx.sampleRate * 2;
    noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    // small synthetic hall reverb
    const rl = Math.floor(ctx.sampleRate * 2.4);
    const ir = ctx.createBuffer(2, rl, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const ch = ir.getChannelData(c);
      for (let i = 0; i < rl; i++) ch[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / rl, 3.2);
    }
    verb = ctx.createConvolver(); verb.buffer = ir;
    const vg = ctx.createGain(); vg.gain.value = 0.28;
    verb.connect(vg); vg.connect(comp);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', safe(() => {
        if (!ctx) return;
        if (document.hidden) { stopScheduler(); ctx.suspend && ctx.suspend(); }
        else if (!muted) { ctx.resume && ctx.resume(); startScheduler(); }
      }));
    }
  }
  const ready = () => ctx && ctx.state === 'running' && !muted;

  // ---------- primitives ----------
  function env(g, t, a, peak, dec, sus = 0.0001) {
    g.gain.cancelScheduledValues(t);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + a);
    g.gain.exponentialRampToValueAtTime(Math.max(sus, 0.0001), t + a + dec);
  }
  function out(dest, wet = 0) {
    const g = ctx.createGain();
    g.connect(dest || sfxBus);
    if (wet > 0) { const w = ctx.createGain(); w.gain.value = wet; g.connect(w); w.connect(verb); }
    return g;
  }
  function tone(t, { type = 'sine', f = 440, f2 = null, a = 0.005, d = 0.2, v = 0.3, dest, wet = 0, detune = 0 }) {
    const o = ctx.createOscillator(); o.type = type; o.frequency.setValueAtTime(f, t); o.detune.value = detune;
    if (f2) o.frequency.exponentialRampToValueAtTime(Math.max(1, f2), t + a + d);
    const g = out(dest, wet); env(g, t, a, v, d);
    o.connect(g); o.start(t); o.stop(t + a + d + 0.05);
    return o;
  }
  function noise(t, { type = 'bandpass', f = 1000, f2 = null, q = 1, a = 0.005, d = 0.2, v = 0.3, dest, wet = 0, rate = 1 }) {
    const s = ctx.createBufferSource(); s.buffer = noiseBuf; s.playbackRate.value = rate;
    const fl = ctx.createBiquadFilter(); fl.type = type; fl.Q.value = q; fl.frequency.setValueAtTime(f, t);
    if (f2) fl.frequency.exponentialRampToValueAtTime(Math.max(20, f2), t + a + d);
    const g = out(dest, wet); env(g, t, a, v, d);
    s.connect(fl); fl.connect(g);
    s.start(t, Math.random() * 1.5); s.stop(t + a + d + 0.05);
  }
  function swell(t, { f = 1000, f2 = 3000, dur = 0.6, v = 0.3, type = 'highpass', dest, wet = 0.4 }) {
    const s = ctx.createBufferSource(); s.buffer = noiseBuf;
    const fl = ctx.createBiquadFilter(); fl.type = type; fl.frequency.setValueAtTime(f, t); fl.frequency.exponentialRampToValueAtTime(f2, t + dur);
    const g = out(dest, wet);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(v, t + dur); g.gain.linearRampToValueAtTime(0.0001, t + dur + 0.03);
    s.connect(fl); fl.connect(g); s.start(t); s.stop(t + dur + 0.1);
  }

  // ---------- sfx library ----------
  const LIB = {
    swing(t, p, v) { noise(t, { f: 900 * p, f2: 3200 * p, q: 1.6, a: 0.04, d: 0.16, v: 0.32 * v }); },
    swingHeavy(t, p, v) {
      noise(t, { f: 380 * p, f2: 1500 * p, q: 1.2, a: 0.09, d: 0.3, v: 0.42 * v });
      tone(t, { type: 'sine', f: 110 * p, f2: 60 * p, a: 0.05, d: 0.25, v: 0.15 * v });
    },
    hit(t, p, v) {
      tone(t, { type: 'sine', f: 180 * p, f2: 55 * p, a: 0.002, d: 0.12, v: 0.7 * v });
      noise(t, { type: 'highpass', f: 2500, a: 0.001, d: 0.03, v: 0.4 * v });
      noise(t, { f: 900 * p, q: 0.8, a: 0.002, d: 0.08, v: 0.3 * v });
    },
    hitHeavy(t, p, v) {
      tone(t, { type: 'sine', f: 140 * p, f2: 32 * p, a: 0.002, d: 0.38, v: 0.9 * v, wet: 0.15 });
      tone(t, { type: 'triangle', f: 320 * p, f2: 90 * p, a: 0.002, d: 0.12, v: 0.35 * v });
      noise(t, { type: 'lowpass', f: 3000, f2: 300, a: 0.002, d: 0.22, v: 0.55 * v, wet: 0.2 });
      noise(t, { type: 'highpass', f: 3500, a: 0.001, d: 0.04, v: 0.4 * v });
    },
    dodge(t, p, v) {
      noise(t, { f: 2400 * p, f2: 700 * p, q: 2.2, a: 0.02, d: 0.22, v: 0.28 * v });
      noise(t + 0.18, { type: 'lowpass', f: 400, a: 0.005, d: 0.08, v: 0.18 * v });
    },
    hurt(t, p, v) {
      tone(t, { type: 'sawtooth', f: 220 * p, f2: 90 * p, a: 0.004, d: 0.22, v: 0.22 * v });
      tone(t, { type: 'sine', f: 120 * p, f2: 40 * p, a: 0.002, d: 0.2, v: 0.6 * v });
      noise(t, { type: 'lowpass', f: 1600, a: 0.002, d: 0.12, v: 0.35 * v });
    },
    enemyDie(t, p, v) {
      tone(t, { type: 'sawtooth', f: 300 * p, f2: 40 * p, a: 0.01, d: 0.6, v: 0.2 * v, wet: 0.3 });
      noise(t, { type: 'lowpass', f: 2400, f2: 120, a: 0.01, d: 0.7, v: 0.35 * v, wet: 0.3 });
    },
    step(t, p, v) { noise(t, { type: 'lowpass', f: 260 * p, a: 0.003, d: 0.05, v: 0.07 * v }); },
    rune(t, p, v) {
      const base = 880 * p;
      [1, 1.5, 2].forEach((m, i) => {
        const tt = t + i * 0.045;
        tone(tt, { type: 'sine', f: base * m, a: 0.003, d: 0.9, v: 0.16 * v, wet: 0.5 });
        tone(tt, { type: 'sine', f: base * m * 2.76, a: 0.002, d: 0.3, v: 0.05 * v, wet: 0.5 });
      });
      tone(t, { type: 'triangle', f: base / 2, f2: base, a: 0.01, d: 0.18, v: 0.08 * v });
    },
    runeFail(t, p, v) {
      tone(t, { type: 'square', f: 140 * p, a: 0.005, d: 0.32, v: 0.11 * v });
      tone(t, { type: 'square', f: 148 * p, a: 0.005, d: 0.32, v: 0.11 * v });
      tone(t, { type: 'sawtooth', f: 211 * p, f2: 180 * p, a: 0.005, d: 0.3, v: 0.08 * v });
    },
    shieldCrack(t, p, v) {
      noise(t, { type: 'highpass', f: 4000, a: 0.001, d: 0.05, v: 0.5 * v });
      for (let i = 0; i < 5; i++) {
        tone(t + i * 0.025 + Math.random() * 0.015, { type: 'sine', f: (2200 + Math.random() * 2600) * p, a: 0.001, d: 0.25, v: 0.07 * v, wet: 0.5 });
      }
      tone(t, { type: 'sine', f: 90 * p, f2: 50 * p, a: 0.002, d: 0.25, v: 0.4 * v });
    },
    breakBoom(t, p, v) {
      // reverse-ish swell leading in
      swell(t, { f: 600, f2: 6000, dur: 0.45, v: 0.35 * v, wet: 0.5 });
      const h = t + 0.45;
      tone(h, { type: 'sine', f: 90 * p, f2: 24 * p, a: 0.003, d: 1.6, v: 1.0 * v, wet: 0.2 });
      tone(h, { type: 'triangle', f: 220 * p, f2: 40 * p, a: 0.003, d: 0.5, v: 0.4 * v });
      noise(h, { type: 'lowpass', f: 5000, f2: 120, a: 0.002, d: 1.2, v: 0.7 * v, wet: 0.6 });
      for (let i = 0; i < 14; i++) {
        const tt = h + 0.01 + i * 0.03 + Math.random() * 0.06;
        tone(tt, { type: 'sine', f: (1800 + Math.random() * 5200) * p, a: 0.001, d: 0.4 + Math.random() * 0.5, v: 0.06 * v, wet: 0.7 });
      }
      noise(h, { type: 'highpass', f: 5000, a: 0.001, d: 0.6, v: 0.25 * v, wet: 0.7 });
    },
    bossRoar(t, p, v) {
      const o1 = tone(t, { type: 'sawtooth', f: 70 * p, f2: 48 * p, a: 0.25, d: 1.4, v: 0.3 * v, wet: 0.4 });
      tone(t, { type: 'sawtooth', f: 73 * p, f2: 46 * p, a: 0.25, d: 1.4, v: 0.25 * v, wet: 0.4, detune: 14 });
      noise(t, { type: 'bandpass', f: 500, f2: 260, q: 2, a: 0.25, d: 1.4, v: 0.45 * v, wet: 0.4, rate: 0.6 });
      // growl LFO
      const lfo = ctx.createOscillator(); lfo.frequency.value = 23; const lg = ctx.createGain(); lg.gain.value = 9;
      lfo.connect(lg); lg.connect(o1.frequency); lfo.start(t); lfo.stop(t + 1.7);
    },
    bossSlam(t, p, v) {
      tone(t, { type: 'sine', f: 70 * p, f2: 22 * p, a: 0.003, d: 0.9, v: 1.0 * v, wet: 0.25 });
      noise(t, { type: 'lowpass', f: 1800, f2: 80, a: 0.003, d: 0.7, v: 0.7 * v, wet: 0.4 });
      noise(t + 0.05, { type: 'bandpass', f: 300, q: 0.7, a: 0.05, d: 0.9, v: 0.25 * v, wet: 0.5, rate: 0.5 });
    },
    uiMove(t, p, v) { tone(t, { type: 'triangle', f: 1200 * p, a: 0.002, d: 0.05, v: 0.08 * v }); },
    uiSelect(t, p, v) {
      tone(t, { type: 'triangle', f: 660 * p, a: 0.002, d: 0.12, v: 0.14 * v });
      tone(t + 0.06, { type: 'triangle', f: 990 * p, a: 0.002, d: 0.22, v: 0.14 * v, wet: 0.3 });
    },
    pickup(t, p, v) {
      [784, 988, 1319].forEach((f, i) => tone(t + i * 0.05, { type: 'sine', f: f * p, a: 0.002, d: 0.3, v: 0.13 * v, wet: 0.4 }));
    },
    victory(t, p, v) {
      [[261.6, 0], [329.6, 0.12], [392, 0.24], [523.3, 0.4]].forEach(([f, dt]) => {
        tone(t + dt, { type: 'triangle', f: f * p, a: 0.01, d: 1.8, v: 0.16 * v, wet: 0.6 });
        tone(t + dt, { type: 'sine', f: f * 2 * p, a: 0.01, d: 1.2, v: 0.05 * v, wet: 0.6 });
      });
    },
    defeat(t, p, v) {
      [[392, 0], [349.2, 0.3], [311.1, 0.6], [196, 0.95]].forEach(([f, dt], i) => {
        tone(t + dt, { type: 'sawtooth', f: f * p, f2: i === 3 ? f * 0.7 * p : null, a: 0.02, d: i === 3 ? 1.8 : 0.4, v: 0.1 * v, wet: 0.6 });
      });
    },
  };
  const VOICE_LEN = { breakBoom: 2.4, bossRoar: 1.8, victory: 2.4, defeat: 2.8, enemyDie: 0.8, bossSlam: 1.0 };

  // ---------- music ----------
  const N = (semi) => 55 * Math.pow(2, semi / 12);      // A1 based
  const STATES = {
    menu: { bpm: 52, steps: 16 },
    combat: { bpm: 112, steps: 16 },
    boss: { bpm: 138, steps: 16 },
    vulnerable: { bpm: 150, steps: 16 },
    victory: { bpm: 70, steps: 16, once: 32 },
    defeat: { bpm: 60, steps: 16, once: 16 },
  };
  function kick(t, dest, v = 0.6) { tone(t, { type: 'sine', f: 120, f2: 38, a: 0.002, d: 0.22, v, dest }); }
  function hat(t, dest, v = 0.07) { noise(t, { type: 'highpass', f: 7000, a: 0.001, d: 0.04, v, dest }); }
  function snare(t, dest, v = 0.18) { noise(t, { f: 1800, q: 0.7, a: 0.002, d: 0.14, v, dest }); tone(t, { type: 'triangle', f: 200, f2: 140, a: 0.002, d: 0.08, v: v * 0.6, dest }); }
  function bass(t, semi, dur, dest, v = 0.22, type = 'sawtooth') {
    const o = ctx.createOscillator(); o.type = type; o.frequency.value = N(semi);
    const fl = ctx.createBiquadFilter(); fl.type = 'lowpass'; fl.Q.value = 6;
    fl.frequency.setValueAtTime(900, t); fl.frequency.exponentialRampToValueAtTime(140, t + dur);
    const g = ctx.createGain(); env(g, t, 0.005, v, dur);
    o.connect(fl); fl.connect(g); g.connect(dest); o.start(t); o.stop(t + dur + 0.05);
  }
  function pad(t, semis, dur, dest, v = 0.06, type = 'sawtooth') {
    for (const s of semis) {
      for (const dt of [-7, 7]) {
        const o = ctx.createOscillator(); o.type = type; o.frequency.value = N(s); o.detune.value = dt;
        const fl = ctx.createBiquadFilter(); fl.type = 'lowpass'; fl.frequency.value = 700;
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(v, t + dur * 0.4); g.gain.linearRampToValueAtTime(0.0001, t + dur);
        o.connect(fl); fl.connect(g); g.connect(dest); o.start(t); o.stop(t + dur + 0.05);
      }
    }
  }
  function bell(t, semi, dest, v = 0.06) {
    tone(t, { type: 'sine', f: N(semi), a: 0.003, d: 1.6, v, dest, wet: 0.6 });
    tone(t, { type: 'sine', f: N(semi) * 2.76, a: 0.002, d: 0.5, v: v * 0.3, dest, wet: 0.6 });
  }
  // phrygian-ish minor: 0 1 3 5 7 8
  const OST = [0, 0, 12, 0, 1, 0, 10, 0, 0, 0, 12, 0, 8, 7, 3, 1];
  function playStep(m, i, t, sp) {
    const d = m.gain;
    const s = i % 16, bar = Math.floor(i / 16);
    switch (m.state) {
      case 'menu':
        if (s === 0) pad(t, bar % 2 ? [-12, -4, 1] : [-12, -5, 0], sp * 16, d, 0.05);
        if (s === 0 || s === 8) tone(t, { type: 'sine', f: N(-12), a: 0.4, d: sp * 7, v: 0.12, dest: d });
        if (s === 6 && Math.random() < 0.6) bell(t, [24, 27, 31, 32][Math.floor(Math.random() * 4)], d, 0.035);
        break;
      case 'combat':
        bass(t, OST[s] - 12, sp * 0.9, d, 0.18);
        if (s % 4 === 0) kick(t, d, 0.5);
        if (s % 8 === 4) snare(t, d, 0.12);
        if (s % 2 === 1) hat(t, d, 0.04);
        if (s === 0 && bar % 2 === 0) pad(t, [0, 3, 7], sp * 32, d, 0.025);
        break;
      case 'boss':
        bass(t, (bar % 2 ? OST[s] + 1 : OST[s]) - 12, sp * 0.85, d, 0.22);
        if (s % 4 === 0 || s === 14) kick(t, d, 0.65);
        if (s % 8 === 4) snare(t, d, 0.2);
        hat(t, d, s % 2 ? 0.035 : 0.06);
        if (s === 0) tone(t, { type: 'sawtooth', f: N(-24), a: 0.05, d: sp * 15, v: 0.08, dest: d });
        if (s === 8 && bar % 2) bell(t, 25, d, 0.04);
        break;
      case 'vulnerable':
        bass(t, [0, 12, 7, 12, 3, 12, 7, 15][s % 8] - 12 + (bar % 2 ? 5 : 0), sp * 0.8, d, 0.2, 'square');
        if (s % 4 === 0) kick(t, d, 0.6);
        if (s % 4 === 2) snare(t, d, 0.1);
        hat(t, d, 0.05);
        if (s % 4 === 0) bell(t, [24, 31, 27, 36][(s / 4) | 0], d, 0.05);
        break;
      case 'victory':
        if (i === 0) { pad(t, [0, 4, 7, 12], sp * 16, d, 0.06, 'triangle'); bell(t, 24, d, 0.08); bell(t + sp * 2, 28, d, 0.07); bell(t + sp * 4, 31, d, 0.07); }
        if (i === 16) pad(t, [5, 9, 12, 16], sp * 16, d, 0.035, 'triangle');
        break;
      case 'defeat':
        if (s % 4 === 0 && i < 16) tone(t, { type: 'sawtooth', f: N([12, 10, 8, 7][s / 4]), f2: s === 12 ? N(0) : null, a: 0.05, d: sp * 4, v: 0.07, dest: d, wet: 0.5 });
        if (i === 0) pad(t, [-12, -9, -5], sp * 16, d, 0.04);
        break;
    }
  }
  function tick() {
    if (!ctx || !current || muted) return;
    const now = ctx.currentTime;
    for (const m of [current, ...fading]) {
      const cfg = STATES[m.state];
      if (!cfg) continue;
      const sp = 60 / cfg.bpm / 4;
      while (m.nextTime < now + 0.15) {
        if (m.nextTime < now - 0.2) m.nextTime = now;           // after a stall, do not burst-play the backlog
        if (cfg.once && m.step >= cfg.once) { m.nextTime = Infinity; break; }
        if (m.nextTime > m.until) break;
        try { playStep(m, m.step, m.nextTime, sp); } catch (e) { /* ignore */ }
        m.step++; m.nextTime += sp;
      }
    }
    for (let i = fading.length - 1; i >= 0; i--) if (fading[i].until < now) { try { fading[i].gain.disconnect(); } catch (e) {} fading.splice(i, 1); }
  }
  const fading = [];
  function startScheduler() { if (!timer && ctx) timer = setInterval(safe(tick), 40); }
  function stopScheduler() { if (timer) { clearInterval(timer); timer = null; } }
  function switchMusic(state) {
    if (!ctx) return;
    const now = ctx.currentTime;
    if (current) {
      const g = current.gain.gain;
      g.cancelScheduledValues(now); g.setValueAtTime(g.value, now); g.linearRampToValueAtTime(0.0001, now + 1);
      current.until = now + 1.05;
      fading.push(current);
      current = null;
    }
    if (!STATES[state]) return;
    const gain = ctx.createGain(); gain.gain.setValueAtTime(0.0001, now); gain.gain.linearRampToValueAtTime(1, now + 1);
    gain.connect(musicBus);
    current = { state, gain, step: 0, nextTime: now + 0.06, until: Infinity };
    startScheduler();
  }

  // ---------- public ----------
  return {
    unlock: safe(() => {
      build();
      if (ctx && ctx.state !== 'running' && ctx.resume) ctx.resume().then(safe(() => { if (musicState !== 'none' && !current) switchMusic(musicState); }), () => {});
      if (ctx && musicState !== 'none' && !current) switchMusic(musicState);
    }),
    sfx: safe((name, opts) => {
      if (!NAMES.has(name) || !ready()) return;
      const now = ctx.currentTime;
      const gap = MIN_GAP[name] || 0.015;
      if (lastAt[name] && now - lastAt[name] < gap) return;
      if (voices >= MAX_VOICES) return;
      lastAt[name] = now;
      const v = Math.max(0, Math.min(2, opts && Number.isFinite(opts.volume) ? opts.volume : 1));
      const p = Math.max(0.25, Math.min(4, opts && Number.isFinite(opts.pitch) ? opts.pitch : 1));
      voices++;
      setTimeout(() => { voices--; }, (VOICE_LEN[name] || 0.45) * 1000);
      LIB[name](now + 0.005, p, v);
    }),
    music: safe((state) => {
      const s = STATES[state] ? state : 'none';
      if (s === musicState && (current || s === 'none')) return;
      musicState = s;
      if (ctx && !muted) switchMusic(s);
    }),
    setMuted: safe((m) => {
      muted = !!m;
      if (!ctx) return;
      const now = ctx.currentTime;
      master.gain.cancelScheduledValues(now);
      master.gain.setValueAtTime(master.gain.value, now);
      master.gain.linearRampToValueAtTime(muted ? 0 : 0.8, now + 0.08);
      if (muted) {
        stopScheduler();
        if (current) { try { current.gain.disconnect(); } catch (e) {} current = null; }
        for (const f of fading.splice(0)) { try { f.gain.disconnect(); } catch (e) {} }
      } else {
        if (ctx.resume) ctx.resume().catch(() => {});
        if (musicState !== 'none') switchMusic(musicState);
      }
    }),
    get muted() { return muted; },
  };
}
