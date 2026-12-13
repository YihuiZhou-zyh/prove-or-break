// 智宠擂台 — procedural WebAudio: cute sfx + light looping music. No files. Never throws.
// createAudio() -> { unlock(), sfx(name, {volume, pitch}), music(state), setMuted(b), muted }
// music states: 'none' | 'home' | 'train' | 'match'

const MAX_VOICES = 18;
const MIN_GAP = { tap: 0.03, bump: 0.05, step: 0.07, gen: 0.05, uiMove: 0.03, edge: 0.25, cheer: 0.6, dash: 0.08 };

export function createAudio() {
  let ctx = null, master = null, sfxBus = null, musicBus = null, comp = null, noiseBuf = null, verb = null;
  let muted = false, voices = 0, musicState = 'none', timer = null, nextBeat = 0, beat = 0;
  const lastAt = Object.create(null);
  const AC = typeof window !== 'undefined' ? (window.AudioContext || window.webkitAudioContext) : null;
  const safe = (fn) => (...a) => { try { return fn(...a); } catch (e) { /* audio never breaks the game */ } };

  function build() {
    if (ctx || !AC) return;
    ctx = new AC();
    comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16; comp.knee.value = 10; comp.ratio.value = 5; comp.attack.value = 0.003; comp.release.value = 0.2;
    master = ctx.createGain(); master.gain.value = muted ? 0 : 0.75;
    sfxBus = ctx.createGain(); sfxBus.gain.value = 0.9;
    musicBus = ctx.createGain(); musicBus.gain.value = 0.3;
    sfxBus.connect(comp); musicBus.connect(comp); comp.connect(master); master.connect(ctx.destination);
    const len = ctx.sampleRate * 2;
    noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const rl = Math.floor(ctx.sampleRate * 1.6);
    const ir = ctx.createBuffer(2, rl, ctx.sampleRate);
    for (let c = 0; c < 2; c++) { const ch = ir.getChannelData(c); for (let i = 0; i < rl; i++) ch[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / rl, 3); }
    verb = ctx.createConvolver(); verb.buffer = ir;
    const vg = ctx.createGain(); vg.gain.value = 0.22; verb.connect(vg); vg.connect(comp);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', safe(() => {
        if (!ctx) return;
        if (document.hidden) { stopSched(); ctx.suspend && ctx.suspend(); }
        else if (!muted) { ctx.resume && ctx.resume(); startSched(); }
      }));
    }
  }
  const ready = () => ctx && ctx.state === 'running' && !muted;

  function env(g, t, a, peak, dec) {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + dec);
  }
  function out(dest, wet) {
    const g = ctx.createGain(); g.connect(dest || sfxBus);
    if (wet > 0) { const w = ctx.createGain(); w.gain.value = wet; g.connect(w); w.connect(verb); }
    return g;
  }
  function tone(t, { type = 'sine', f = 440, f2 = 0, a = 0.005, d = 0.2, v = 0.3, dest = null, wet = 0 }) {
    const o = ctx.createOscillator(); o.type = type; o.frequency.setValueAtTime(f, t);
    if (f2) o.frequency.exponentialRampToValueAtTime(Math.max(1, f2), t + a + d);
    const g = out(dest, wet); env(g, t, a, v, d); o.connect(g); o.start(t); o.stop(t + a + d + 0.05);
  }
  function noise(t, { type = 'bandpass', f = 1000, f2 = 0, q = 1, a = 0.005, d = 0.2, v = 0.3, dest = null, wet = 0 }) {
    const s = ctx.createBufferSource(); s.buffer = noiseBuf;
    const fl = ctx.createBiquadFilter(); fl.type = type; fl.Q.value = q; fl.frequency.setValueAtTime(f, t);
    if (f2) fl.frequency.exponentialRampToValueAtTime(Math.max(20, f2), t + a + d);
    const g = out(dest, wet); env(g, t, a, v, d); s.connect(fl); fl.connect(g);
    s.start(t, Math.random() * 1.5); s.stop(t + a + d + 0.05);
  }
  const N = (semi) => 261.63 * Math.pow(2, semi / 12);

  const LIB = {
    tap(t, p, v) { tone(t, { type: 'triangle', f: 900 * p, f2: 1300 * p, a: 0.002, d: 0.06, v: 0.12 * v }); },
    uiMove(t, p, v) { tone(t, { type: 'triangle', f: 1100 * p, a: 0.002, d: 0.05, v: 0.07 * v }); },
    uiSelect(t, p, v) { tone(t, { type: 'triangle', f: 660 * p, a: 0.002, d: 0.1, v: 0.12 * v }); tone(t + 0.06, { type: 'triangle', f: 990 * p, a: 0.002, d: 0.18, v: 0.12 * v, wet: 0.3 }); },
    nope(t, p, v) { tone(t, { type: 'square', f: 220 * p, a: 0.004, d: 0.09, v: 0.06 * v }); tone(t + 0.1, { type: 'square', f: 180 * p, a: 0.004, d: 0.14, v: 0.06 * v }); },
    boing(t, p, v) { tone(t, { type: 'sine', f: 220 * p, f2: 660 * p, a: 0.004, d: 0.18, v: 0.3 * v }); tone(t + 0.04, { type: 'sine', f: 660 * p, f2: 330 * p, a: 0.004, d: 0.2, v: 0.15 * v }); },
    squeak(t, p, v) { tone(t, { type: 'sine', f: 1200 * p, f2: 1900 * p, a: 0.01, d: 0.09, v: 0.16 * v }); tone(t + 0.09, { type: 'sine', f: 1700 * p, f2: 1300 * p, a: 0.01, d: 0.1, v: 0.12 * v }); },
    giggle(t, p, v) { for (let i = 0; i < 4; i++) tone(t + i * 0.07, { type: 'sine', f: (1100 + i * 90) * p, f2: (1400 + i * 60) * p, a: 0.005, d: 0.05, v: 0.12 * v }); },
    crack(t, p, v) { noise(t, { type: 'highpass', f: 2400 * p, a: 0.001, d: 0.05, v: 0.45 * v }); tone(t, { type: 'triangle', f: 500 * p, f2: 200 * p, a: 0.001, d: 0.06, v: 0.2 * v }); },
    hatch(t, p, v) {
      noise(t, { type: 'highpass', f: 1800, a: 0.001, d: 0.15, v: 0.5 * v, wet: 0.3 });
      [0, 4, 7, 12, 16].forEach((s, i) => tone(t + 0.08 + i * 0.07, { type: 'triangle', f: N(s + 12) * p, a: 0.004, d: 0.4, v: 0.13 * v, wet: 0.5 }));
      tone(t + 0.45, { type: 'sine', f: 1400, f2: 2100, a: 0.01, d: 0.12, v: 0.15 * v });
    },
    step(t, p, v) { noise(t, { type: 'lowpass', f: 300 * p, a: 0.003, d: 0.04, v: 0.06 * v }); },
    bump(t, p, v) { tone(t, { type: 'sine', f: 160 * p, f2: 70 * p, a: 0.002, d: 0.12, v: 0.55 * v }); tone(t, { type: 'sine', f: 420 * p, f2: 260 * p, a: 0.002, d: 0.08, v: 0.18 * v }); noise(t, { type: 'lowpass', f: 900, a: 0.002, d: 0.06, v: 0.2 * v }); },
    dash(t, p, v) { noise(t, { f: 700 * p, f2: 3200 * p, q: 1.4, a: 0.03, d: 0.18, v: 0.3 * v }); tone(t, { type: 'sine', f: 300 * p, f2: 700 * p, a: 0.01, d: 0.12, v: 0.1 * v }); },
    brace(t, p, v) { tone(t, { type: 'sine', f: 90 * p, f2: 45 * p, a: 0.002, d: 0.25, v: 0.6 * v }); noise(t, { type: 'lowpass', f: 600, f2: 120, a: 0.003, d: 0.25, v: 0.35 * v }); },
    feint(t, p, v) { noise(t, { f: 3000 * p, f2: 800 * p, q: 2, a: 0.02, d: 0.2, v: 0.22 * v }); tone(t, { type: 'triangle', f: 1300 * p, f2: 500 * p, a: 0.01, d: 0.2, v: 0.08 * v }); },
    edge(t, p, v) { tone(t, { type: 'triangle', f: 1500 * p, a: 0.002, d: 0.05, v: 0.08 * v }); tone(t + 0.08, { type: 'triangle', f: 1500 * p, a: 0.002, d: 0.05, v: 0.08 * v }); },
    out(t, p, v) {
      tone(t, { type: 'sine', f: 1400 * p, f2: 260 * p, a: 0.01, d: 0.7, v: 0.22 * v, wet: 0.3 });
      noise(t + 0.75, { type: 'lowpass', f: 1800, f2: 200, a: 0.005, d: 0.4, v: 0.45 * v, wet: 0.4 });
      tone(t + 0.75, { type: 'sine', f: 120, f2: 50, a: 0.002, d: 0.3, v: 0.5 * v });
    },
    poof(t, p, v) { noise(t, { type: 'lowpass', f: 2000 * p, f2: 200, a: 0.005, d: 0.35, v: 0.4 * v, wet: 0.3 }); },
    drum(t, p, v) {
      tone(t, { type: 'sine', f: 110 * p, f2: 40 * p, a: 0.002, d: 0.6, v: 0.9 * v, wet: 0.35 });
      noise(t, { type: 'lowpass', f: 1600, f2: 100, a: 0.002, d: 0.4, v: 0.5 * v, wet: 0.4 });
    },
    gong(t, p, v) { [1, 2.76, 5.4].forEach((m, i) => tone(t, { type: 'sine', f: 180 * m * p, a: 0.004, d: 1.6 - i * 0.4, v: (0.25 - i * 0.07) * v, wet: 0.6 })); },
    cheer(t, p, v) {
      noise(t, { f: 1100, q: 0.6, a: 0.25, d: 1.2, v: 0.32 * v, wet: 0.5 });
      noise(t + 0.05, { f: 2300, q: 0.9, a: 0.3, d: 1.0, v: 0.16 * v, wet: 0.5 });
      for (let i = 0; i < 5; i++) tone(t + Math.random() * 0.6, { type: 'sine', f: (900 + Math.random() * 600), f2: (1300 + Math.random() * 500), a: 0.04, d: 0.18, v: 0.04 * v, wet: 0.4 });
    },
    coin(t, p, v) { tone(t, { type: 'square', f: 988 * p, a: 0.002, d: 0.07, v: 0.07 * v }); tone(t + 0.07, { type: 'square', f: 1319 * p, a: 0.002, d: 0.25, v: 0.07 * v, wet: 0.3 }); },
    stamp(t, p, v) { tone(t, { type: 'sine', f: 220 * p, f2: 110 * p, a: 0.002, d: 0.1, v: 0.4 * v }); tone(t + 0.03, { type: 'triangle', f: 1320 * p, a: 0.002, d: 0.16, v: 0.1 * v, wet: 0.3 }); },
    gen(t, p, v) { tone(t, { type: 'triangle', f: 700 * p, a: 0.002, d: 0.05, v: 0.05 * v }); },
    improve(t, p, v) { tone(t, { type: 'triangle', f: 880 * p, a: 0.003, d: 0.08, v: 0.08 * v }); tone(t + 0.06, { type: 'triangle', f: 1320 * p, a: 0.003, d: 0.12, v: 0.08 * v, wet: 0.3 }); },
    levelup(t, p, v) {
      [0, 4, 7, 12, 7, 12, 16, 19].forEach((s, i) => tone(t + i * 0.085, { type: 'triangle', f: N(s + 12) * p, a: 0.004, d: i === 7 ? 1.0 : 0.22, v: 0.14 * v, wet: 0.5 }));
      [0, 4, 7].forEach((s) => tone(t + 0.68, { type: 'sine', f: N(s) * p, a: 0.02, d: 1.4, v: 0.08 * v, wet: 0.5 }));
    },
    win(t, p, v) {
      [0, 4, 7, 12].forEach((s, i) => tone(t + i * 0.12, { type: 'triangle', f: N(s + 7) * p, a: 0.01, d: i === 3 ? 1.4 : 0.3, v: 0.16 * v, wet: 0.5 }));
    },
    lose(t, p, v) { [7, 6, 5, 0].forEach((s, i) => tone(t + i * 0.22, { type: 'triangle', f: N(s) * p, f2: i === 3 ? N(s) * 0.85 * p : 0, a: 0.01, d: i === 3 ? 1.0 : 0.25, v: 0.13 * v, wet: 0.4 })); },
  };

  // ---------- music: a tiny step sequencer ----------
  const SONGS = {
    home: { bpm: 92, bass: [0, -1, -1, -1, -5, -1, -1, -1, -3, -1, -1, -1, -5, -1, 2, -1], lead: [12, -1, 16, -1, 19, -1, 16, -1, 14, -1, 17, -1, 19, -1, 21, -1], kick: [1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0], hat: 0.03, leadV: 0.035 },
    train: { bpm: 128, bass: [0, -1, 12, -1, 0, -1, 12, -1, 5, -1, 17, -1, 7, -1, 19, -1], lead: [24, 19, 16, 19, 24, 19, 16, 19, 26, 21, 17, 21, 26, 23, 19, 23], kick: [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], hat: 0.04, leadV: 0.022 },
    match: { bpm: 138, bass: [0, 0, -1, 0, 3, -1, 0, -1, 5, 5, -1, 5, 3, -1, -2, -1], lead: [-1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1], kick: [1, 0, 0, 1, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 1, 0], hat: 0.05, leadV: 0, snare: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0] },
  };
  function tickMusic() {
    if (!ctx || musicState === 'none' || muted) return;
    const song = SONGS[musicState]; if (!song) return;
    const spb = 60 / song.bpm / 4;
    while (nextBeat < ctx.currentTime + 0.15) {
      const i = beat % 16, t = Math.max(nextBeat, ctx.currentTime);
      const b = song.bass[i];
      if (b >= -12 && b !== -1) tone(t, { type: 'triangle', f: N(b - 12), a: 0.005, d: spb * 1.6, v: 0.16, dest: musicBus });
      const l = song.lead[i];
      if (l !== -1 && song.leadV) tone(t, { type: 'sine', f: N(l), a: 0.004, d: spb * 1.4, v: song.leadV, dest: musicBus, wet: 0.4 });
      if (song.kick[i]) tone(t, { type: 'sine', f: 110, f2: 40, a: 0.002, d: 0.14, v: 0.35, dest: musicBus });
      if (song.snare && song.snare[i]) noise(t, { f: 1700, q: 0.7, a: 0.002, d: 0.1, v: 0.14, dest: musicBus });
      if (i % 2 === 1) noise(t, { type: 'highpass', f: 7000, a: 0.001, d: 0.03, v: song.hat, dest: musicBus });
      nextBeat += spb; beat++;
    }
  }
  function startSched() { if (!timer) timer = setInterval(safe(tickMusic), 50); }
  function stopSched() { if (timer) { clearInterval(timer); timer = null; } }

  return {
    unlock: safe(() => {
      build(); if (!ctx) return;
      if (ctx.state !== 'running' && ctx.resume) ctx.resume();
      nextBeat = ctx.currentTime + 0.05; startSched();
    }),
    sfx: safe((name, opts) => {
      if (!ready()) return;
      const fn = LIB[name]; if (!fn) return;
      const now = ctx.currentTime;
      if (MIN_GAP[name] && lastAt[name] && now - lastAt[name] < MIN_GAP[name]) return;
      if (voices >= MAX_VOICES) return;
      lastAt[name] = now; voices++; setTimeout(() => { voices--; }, 600);
      fn(now + 0.005, (opts && opts.pitch) || 1, Math.max(0, Math.min(2, (opts && opts.volume != null) ? opts.volume : 1)));
    }),
    music: safe((s) => { if (s === musicState) return; musicState = s; beat = 0; if (ctx) nextBeat = ctx.currentTime + 0.1; }),
    setMuted: safe((m) => {
      muted = !!m;
      if (master && ctx) master.gain.setTargetAtTime(muted ? 0 : 0.75, ctx.currentTime, 0.05);
    }),
    get muted() { return muted; },
  };
}
