/* 智宠擂台 Pet Arena: deterministic simulation + training core.
 * UMD: window.PetSim in browsers, module.exports in Node. No DOM, no imports.
 *
 * DETERMINISM CONTRACT (a Python port must reproduce results bit for bit):
 *  - Only + - * / on IEEE doubles, Math.sqrt, Math.abs, Math.min, Math.max, Math.floor, comparisons,
 *    and 32-bit integer ops (Math.imul, ^, |, &, >>>) for RNG / hashing.
 *  - Every expression is written left to right, one operation at a time; sums are accumulated sequentially
 *    (s = s + a*b, in index order). Port with plain Python floats, never numpy dot / fsum / FMA.
 *  - No object key iteration order is relied upon; all lists are plain arrays.
 *
 * RNG = mulberry32 (Python mirror, M = 0xFFFFFFFF):
 *    a = (a + 0x6D2B79F5) & M
 *    t = a
 *    t = imul(t ^ (t >> 15), t | 1)                     # imul(x,y) = (x*y) & M  (operands as uint32)
 *    t = (t ^ ((t + imul(t ^ (t >> 7), t | 61)) & M)) & M
 *    return ((t ^ (t >> 14)) & M) / 4294967296
 *  (JS Math.imul returns int32; we always reduce with >>> 0 so values are the same uint32 bit patterns.)
 * hash = FNV-1a 32-bit over UTF-16 code units (all hashed strings here are ASCII): h = 0x811C9DC5;
 *    for each char c: h = ((h ^ c) * 16777619) & M ; result = 8 lowercase hex digits, zero padded.
 * subSeed(seed, k) = (seed ^ imul(k + 1, 0x9E3779B1)) & M   (seed already reduced to uint32)
 * gauss(r) = (r() + r() + r() + r() - 2) * 1.7320508075688772   (Irwin-Hall approximation; left-to-right sum)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PetSim = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var VERSION = 'petsim-1.1.0';
  var TICK_HZ = 30;
  var MAX_TICKS = 900;
  var DT = 1 / 30;
  var RING_R = 10;
  var PET_R = 1.2;
  var CONTACT = 2 * PET_R;

  // ---- physics constants ----
  var ACC = 13;            // thrust acceleration (units/s^2) at full stick, mass 1
  var DAMP = 0.92;         // per-tick velocity retention (ground friction)
  var EDGE_ZONE = RING_R - PET_R;
  var EDGE_GRIP = 0.97;    // extra per-tick retention of OUTWARD velocity inside the edge zone (straw bales)
  var RESTITUTION = 0.35;
  var CONTACT_MU = 0.5;
  var STAMINA_REGEN = 0.005;
  var SLIP_V = 2.5, FOOT_MIN = 0.35;
  var PUSH_COST = 0.0;    // stamina per tick spent pushing at full stick while in contact
  var STUN_MASS = 0.8, STUN_DAMP = 0.95; // off balance: light and slippery
  var BUMP_MIN = 1.2;      // min impact speed for a 'bump' event
  var STUN_POWER = 4.0;    // impact speed of a dash that stuns an unbraced target
  var HIT_STUN = 10;

  // ---- skills (windup ticks are readable telegraphs) ----
  var SKILLS = [
    { id: 'dash', name: '冲撞', desc: '蓄力后猛冲, 撞得更狠', cost: 0.34, cooldown: 45, windup: 6, active: 8, whiffStun: 18 },
    { id: 'brace', name: '稳住', desc: '扎稳马步, 变重变稳', cost: 0.25, cooldown: 40, windup: 3, active: 18 },
    { id: 'feint', name: '闪身', desc: '快速侧闪, 让对手扑空', cost: 0.2, cooldown: 30, windup: 2, active: 8 }
  ];
  var SK_DASH = SKILLS[0], SK_BRACE = SKILLS[1], SK_FEINT = SKILLS[2];
  var DASH_ACC = 60;       // extra acceleration during dash active phase
  var DASH_MASS = 1.4;
  var BRACE_MASS = 3.2;
  var BRACE_DAMP = 0.7;
  var FEINT_V = 7;         // lateral impulse (units/s)

  var STYLES = [
    { id: 'brave', name: '勇往直前', prompt: '猛冲上去，速战速决，多用冲撞！' },
    { id: 'steady', name: '稳扎稳打', prompt: '稳一点，守住中间，小心边缘，被撞就稳住。' },
    { id: 'tricky', name: '灵活走位', prompt: '灵活走位，绕到侧面，多用闪身让它扑空。' }
  ];
  // =================================================================== free-text prompt -> training goals
  // Transparent keyword / intent parser (no LLM). Pure string operations, deterministic.
  // goals: aggression (fast wins, closing in), center (hold the middle), caution (keep off the edge, don't lose),
  //        evasion (circle, make the opponent overshoot), dash / brace / feint (skill preference). Each in [-1, 1].
  var GOAL_KEYS = ['aggression', 'center', 'caution', 'evasion', 'dash', 'brace', 'feint'];
  var GOAL_NAMES = { aggression: '进攻', center: '守中间', caution: '小心边缘', evasion: '灵活走位', dash: '冲撞', brace: '稳住', feint: '闪身' };
  // Traditional -> Simplified for the characters the vocabulary uses
  var T2S = { '衝': '冲', '邊': '边', '閃': '闪', '穩': '稳', '間': '间', '別': '别', '繞': '绕', '後': '后', '點': '点', '擊': '击',
    '禦': '御', '離': '离', '遠': '远', '謹': '谨', '慎': '慎', '戰': '战', '決': '决', '讓': '让', '進': '进', '護': '护', '對': '对',
    '險': '险', '撲': '扑', '轉': '转', '圈': '圈', '側': '侧', '騙': '骗', '馬': '马', '紮': '扎', '頂': '顶', '來': '来', '準': '准',
    '這': '这', '樣': '样', '們': '们', '還': '还', '貼': '贴', '靠': '靠', '掉': '掉', '躲': '躲', '開': '开', '過': '过', '頭': '头',
    '個': '个', '時': '时', '並': '并', '盡': '尽', '量': '量', '經': '经', '常': '常', '總': '总', '傷': '伤', '動': '动', '勁': '劲',
    '慢': '慢', '撐': '撑', '擋': '挡', '壓': '压', '場': '场', '圍': '围', '環': '环', '機': '机', '會': '会', '專': '专', '厲': '厉',
    '強': '强', '彈': '弹', '拚': '拼', '儘': '尽', '緊': '紧', '趕': '赶', '鬆': '松', '節': '节', '奏': '奏' };
  // rule: [patterns, deltas {key: d}, effect, negated effect]
  var PROMPT_RULES = [
    [['速战速决', '越快赢越好', '快点赢', '快攻', '先下手', 'win fast', 'finish fast', 'quick win'], { aggression: 0.8 }, '赢得更快', '不急着赢'],
    [['猛冲', '冲上去', '冲过去', '冲啊', '冲鸭', '撞过去', '撞飞', 'rush', 'charge'], { aggression: 0.6, dash: 0.5 }, '猛冲猛撞', '不乱冲'],
    [['冲撞', '冲刺', '撞人', '撞它', '冲', '撞', 'dash', 'ram', 'slam'], { dash: 0.7 }, '多用冲撞', '少用冲撞'],
    [['闪身', '侧闪', '闪避', '闪开', '闪', 'feint', 'sidestep'], { feint: 0.7, evasion: 0.2 }, '多用闪身', '少用闪身'],
    [['被撞', '被冲', '挨撞', 'when hit'], { brace: 0.3 }, '被撞时站稳', '被撞时不硬扛'],
    [['扎马步', '马步', '稳住', '顶住', '扛住', '撑住', '挡住', 'brace', 'block', 'tank'], { brace: 0.7, caution: 0.2 }, '多用稳住', '少用稳住'],
    [['守住中间', '守中间', '守中', '占中间', '站中间', '中间', '中心', '中央', '场中', 'center', 'centre', 'middle'], { center: 0.8, aggression: -0.2 }, '守住中间', '不死守中间'],
    [['远离边缘', '离边远', '离边缘远', '小心边', '注意边', '别掉下去', '不掉下去', '掉下去', 'stay away from the edge', 'off the edge'], { caution: 0.8 }, '更小心边缘', '不在乎边缘'],
    [['靠近边缘', '靠近边', '贴边', '去边上', '到边上', '边缘', '边上', 'edge'], { caution: -0.6 }, '敢贴着边缘打', '更小心边缘'],
    [['小心啲', '小心', '谨慎', '安全', '保守', '别冒险', '稳妥', 'careful', 'cautious', 'safe', 'safely'], { caution: 0.7, aggression: -0.2 }, '更小心', '不那么小心'],
    [['冒险', '拼命', '豁出去', '拼', 'risky', 'reckless', 'all in'], { caution: -0.6, aggression: 0.4 }, '敢冒险', '不冒险'],
    [['稳一点', '稳一些', '稳啲', '稳扎稳打', '稳', 'steady', 'calm'], { aggression: -0.4, caution: 0.4, center: 0.2 }, '更稳重', '不求稳'],
    [['耐心', '别急', '不急', '慢慢来', '慢啲', '慢慢', '慢', '等待', '等', 'patient', 'patience', 'slow', 'wait'], { aggression: -0.6 }, '更有耐心', '更积极'],
    [['防守', '防御', '守', 'defend', 'defense', 'defence', 'defensive'], { aggression: -0.4, caution: 0.4, center: 0.2 }, '更重防守', '少防守'],
    [['进攻', '攻击', '主动', '压上', '压迫', '追着', '追', '勇敢', '勇', '大胆', '凶', '狠', '快啲', '快点', '快', '赶紧', 'attack', 'aggressive', 'offense', 'brave', 'bold', 'fast', 'quick', 'hurry', 'chase'], { aggression: 0.6 }, '更主动进攻', '少主动进攻'],
    [['推出去', '推下去', '推', '顶出去', 'push', 'shove'], { aggression: 0.4 }, '多推对手', '少推对手'],
    [['它的冲撞', '对手的冲撞', '让它扑空', '扑空', '骗', '绕到背后', '绕到后面', '绕到侧面', '绕圈', '绕', '转圈', '背后', '后面', '侧面', '走位', '灵活', '躲开', '避开', '躲',
      'circle', 'behind', 'flank', 'dodge', 'evade', 'agile', 'tricky', 'trick', 'sneaky', 'around'], { evasion: 0.7, feint: 0.2 }, '更灵活, 让对手扑空', '少绕圈']
  ];
  var NEG_STRONG = ['不要', '不用', '不准', '禁止', '别', '唔好', '唔使', '勿', '莫', '不', '唔', "don't", 'dont', 'do not', 'never', 'no ', 'not ', 'avoid', 'stop', 'without'];
  var NEG_MILD = ['别太', '不要太', '少用', '少', '减少', 'less', 'fewer'];
  var MORE = ['多用', '多啲', '多', '更', '经常', '一直', '总是', '尽量', '非常', '很', '超', 'more', 'always', 'lots of', 'very'];
  var CLAUSE = '，,。.!！?？;；、\n';
  var PROMPT_ITEMS = [];
  (function () {
    for (var i = 0; i < PROMPT_RULES.length; i++) for (var j = 0; j < PROMPT_RULES[i][0].length; j++) PROMPT_ITEMS.push([PROMPT_RULES[i][0][j], i]);
    // longest pattern first; ties keep rule order (stable, explicit comparison)
    PROMPT_ITEMS.sort(function (a, b) { return b[0].length - a[0].length || a[1] - b[1] || (a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0)); });
  })();
  function isAsciiLetter(c) { return (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9'); }
  function endsWithAny(s, list) {
    for (var i = 0; i < list.length; i++) { var w = list[i]; if (s.length >= w.length && s.substr(s.length - w.length) === w) return w; }
    return null;
  }
  function containsAny(s, list) { for (var i = 0; i < list.length; i++) if (s.indexOf(list[i]) >= 0) return list[i]; return null; }

  function parsePrompt(text) {
    var raw = String(text === undefined || text === null ? '' : text);
    var s = '';
    for (var i = 0; i < raw.length; i++) { var ch = raw.charAt(i); s += T2S[ch] !== undefined ? T2S[ch] : ch.toLowerCase(); }
    var goals = {}, k;
    for (k = 0; k < GOAL_KEYS.length; k++) goals[GOAL_KEYS[k]] = 0;
    var understood = [];
    var clauseStart = 0, pos = 0, lastEnd = 0;
    while (pos < s.length) {
      if (CLAUSE.indexOf(s.charAt(pos)) >= 0) { pos++; clauseStart = pos; continue; }
      var hit = null;
      for (var m = 0; m < PROMPT_ITEMS.length; m++) {
        var w = PROMPT_ITEMS[m][0];
        if (s.substr(pos, w.length) !== w) continue;
        if (isAsciiLetter(w.charAt(0))) { // english: whole words only
          if (pos > 0 && isAsciiLetter(s.charAt(pos - 1))) continue;
          if (pos + w.length < s.length && isAsciiLetter(s.charAt(pos + w.length))) continue;
        }
        hit = PROMPT_ITEMS[m]; break;
      }
      if (!hit) { pos++; continue; }
      var word = hit[0], rule = PROMPT_RULES[hit[1]];
      var english = isAsciiLetter(word.charAt(0));
      var winStart = Math.max(clauseStart, lastEnd, pos - (english ? 14 : 4));
      var before = s.substring(winStart, pos);
      var mild = english ? containsAny(before, NEG_MILD) : endsWithAny(before, NEG_MILD) || containsAny(before, ['别太', '不要太', '少用']);
      var strong = mild ? null : (english ? containsAny(before, NEG_STRONG) : containsAny(before, NEG_STRONG));
      var more = (mild || strong) ? null : (english ? containsAny(before, MORE) : endsWithAny(before, MORE) || containsAny(before, ['多用', '多啲', '尽量']));
      var f = 1, prefix = '';
      if (strong) { f = -1.4; prefix = strong; } else if (mild) { f = -0.6; prefix = mild; } else if (more) { f = 1.4; prefix = more; }
      var shown = prefix ? raw.substring(winStart + before.lastIndexOf(prefix), pos + word.length) : raw.substring(pos, pos + word.length);
      var eff = f < 0 ? rule[3] : rule[2];
      var dk = rule[1], entry = null, all = {};
      for (k = 0; k < GOAL_KEYS.length; k++) {
        var key = GOAL_KEYS[k];
        if (dk[key] === undefined) continue;
        var d = dk[key] * f;
        // "don't use X" on a skill: strong push down
        if (f < -1 && (key === 'dash' || key === 'brace' || key === 'feint')) d = -1.5;
        goals[key] = goals[key] + d;
        var dr = Math.floor(d * 100 + 0.5) / 100;
        all[key] = dr;
        if (entry === null || Math.abs(dr) > Math.abs(entry.delta)) entry = { words: shown, effect: eff, key: key, delta: dr, all: all };
      }
      understood.push(entry);
      pos = pos + word.length;
      lastEnd = pos;
    }
    for (k = 0; k < GOAL_KEYS.length; k++) {
      var g = goals[GOAL_KEYS[k]];
      goals[GOAL_KEYS[k]] = Math.floor(Math.max(-1, Math.min(1, g)) * 100 + 0.5) / 100;
    }
    return { goals: goals, understood: understood, unknown: understood.length === 0 };
  }
  function normGoals(g) {
    var out = {};
    for (var k = 0; k < GOAL_KEYS.length; k++) {
      var v = g && typeof g[GOAL_KEYS[k]] === 'number' && g[GOAL_KEYS[k]] === g[GOAL_KEYS[k]] ? g[GOAL_KEYS[k]] : 0;
      out[GOAL_KEYS[k]] = Math.max(-1, Math.min(1, v));
    }
    return out;
  }
  for (var si = 0; si < STYLES.length; si++) STYLES[si].goals = parsePrompt(STYLES[si].prompt).goals;
  var PROMPT_EXAMPLES = ['猛冲！速战速决', '稳一点，守住中间', '灵活点，多绕到背后', '多用冲撞，别靠近边缘', '不要用闪身，被撞就稳住',
    '小心啲，唔好冒险', '先躲开它的冲撞，再从侧面推', 'Be brave, charge and push!'];

  // ---- brain topology ----
  var NI = 14, NH = 10, NO = 5;
  var GENOME_LEN = NI * NH + (NH + 1) * NO; // 195
  var VSCALE = 8;

  // =================================================================== utils
  function rng(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1) >>> 0;
      t = (t ^ (t + Math.imul(t ^ (t >>> 7), t | 61))) >>> 0;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function hash(str) {
    var h = 0x811C9DC5;
    for (var i = 0; i < str.length; i++) {
      h = (h ^ str.charCodeAt(i)) >>> 0;
      h = Math.imul(h, 16777619) >>> 0;
    }
    var s = h.toString(16);
    while (s.length < 8) s = '0' + s;
    return s;
  }
  function subSeed(seed, k) { return ((seed >>> 0) ^ Math.imul(k + 1, 0x9E3779B1)) >>> 0; }
  function gauss(r) { return (r() + r() + r() + r() - 2) * 1.7320508075688772; }
  function softsign(x) { return x / (1 + Math.abs(x)); }
  function fix(x) { return Math.floor(x * 1e6); } // canonical integer encoding of a double

  function newGenome(seed) {
    var r = rng(subSeed(seed >>> 0, 77));
    var g = new Array(GENOME_LEN);
    for (var i = 0; i < GENOME_LEN; i++) g[i] = gauss(r) * 0.25;
    // newborns do not know their skills yet: skill-trigger output biases start negative
    for (var o = 2; o < NO; o++) g[NI * NH + o * (NH + 1)] = -0.6 + g[NI * NH + o * (NH + 1)];
    return g;
  }
  function genomeHash(genome) {
    var parts = new Array(genome.length);
    for (var i = 0; i < genome.length; i++) parts[i] = String(fix(genome[i]));
    return hash(parts.join(','));
  }

  // =================================================================== bots
  var BOTS = [
    { id: 'sleepy', name: '瞌睡团子', level: 1, desc: '迷迷糊糊到处晃' },
    { id: 'slow', name: '慢吞吞', level: 2, desc: '慢慢追着你' },
    { id: 'keeper', name: '守中团团', level: 3, desc: '守在中间往外推' },
    { id: 'bracer', name: '铁墩墩', level: 4, desc: '会稳住, 不怕撞, 懂得避开边缘' },
    { id: 'dasher', name: '冲冲', level: 5, desc: '看准了就冲撞, 力气很大' },
    { id: 'fox', name: '狐狸军师', level: 6, desc: '会闪身, 会反击, 很狡猾' },
    { id: 'bear', name: '大力熊', level: 7, desc: '狐狸的招数, 熊的力气' },
    { id: 'king', name: '擂台王', level: 8, desc: '又大又聪明的擂台霸主' }
  ];
  // body size of the sparring partners (pets are 1 / 1): higher bots are a bit bigger and stronger
  var BOT_BODY = { sleepy: [1, 1], slow: [1, 1], keeper: [1, 1], bracer: [1.05, 1.05], dasher: [1.1, 1.1], fox: [1.3, 1.2], bear: [1.6, 1.3], king: [1.95, 1.45] };
  function bodyPower(f) { return f.kind === 'bot' ? BOT_BODY[f.id][0] : 1; }
  function bodyMass(f) { return f.kind === 'bot' ? BOT_BODY[f.id][1] : 1; }
  var BOT_INDEX = {};
  for (var bi = 0; bi < BOTS.length; bi++) BOT_INDEX[BOTS[bi].id] = bi;

  // =================================================================== match
  function makePet(x, y, fx) {
    return {
      x: x, y: y, vx: 0, vy: 0, facing: { x: fx, y: 0 }, stamina: 1, mass: 1, act: 'idle', actT: 0, out: false,
      phase: 'none', cdDash: 0, cdBrace: 0, cdFeint: 0, actLen: 0, dirX: fx, dirY: 0, hit: false, side: 1, edge: false
    };
  }
  function newStats() {
    return { dash: 0, brace: 0, feint: 0, whiffCaused: 0, hits: 0, dashHits: 0, braceGood: 0, feintGood: 0, edgeT: 0, sumR: 0, sumD: 0, sumTan: 0, n: 0 };
  }
  function cloneFighter(f) {
    if (!f) throw new Error('fighter required');
    if (f.kind === 'net') return { kind: 'net', genome: f.genome.slice(), skills: (f.skills || []).slice() };
    if (f.kind === 'bot') { if (BOT_INDEX[f.id] === undefined) throw new Error('unknown bot ' + f.id); return { kind: 'bot', id: f.id }; }
    if (f.kind === 'human') return { kind: 'human' };
    if (f.kind === 'tape') return { kind: 'tape', inputs: f.inputs };
    throw new Error('unknown fighter kind ' + f.kind);
  }
  function skillMask(f) {
    if (f.kind === 'bot') return 7;
    if (f.kind === 'human' || f.kind === 'tape') return 7;
    var m = 0, s = f.skills || [];
    for (var i = 0; i < s.length; i++) {
      if (s[i] === 'dash') m = m | 1; else if (s[i] === 'brace') m = m | 2; else if (s[i] === 'feint') m = m | 4;
    }
    return m;
  }

  // opts (optional, not in the base spec): {mirror:true} point-reflects the start (swaps the per-slot jitter and
  // rng streams), so newMatch(B, A, s, {mirror:true}) is the exact mirror image of newMatch(A, B, s).
  function newMatch(fighterA, fighterB, seed, opts) {
    var s = seed >>> 0;
    var mirror = opts && opts.mirror ? 1 : 0;
    var jr = rng(subSeed(s, 1));
    var j = [jr() - 0.5, jr() - 0.5, jr() - 0.5, jr() - 0.5]; // stream 0: (j0,j1), stream 1: (j2,j3)
    var pets = [null, null];
    for (var i = 0; i < 2; i++) {
      var stream = i ^ mirror;
      var jx = j[stream * 2] * 1.2, jy = j[stream * 2 + 1] * 1.6;
      var sgn = i === 0 ? -1 : 1;
      // slot 0 starts on the left (-x), slot 1 on the right (+x); jitter is applied in the pet's own frame
      // (x toward the centre-outward axis), so the mirror image is an exact point reflection.
      pets[i] = makePet(sgn * (4 + jx), sgn * jy, -sgn);
    }
    var fa = cloneFighter(fighterA), fb = cloneFighter(fighterB);
    var st = {
      version: VERSION, seed: seed, mirror: mirror, t: 0, done: false, winner: -1, reason: '',
      fighters: [fa, fb], pets: pets, events: [], think: [null, null], tape: [],
      stats: [newStats(), newStats()],
      _mask: [skillMask(fa), skillMask(fb)],
      _pw: [bodyPower(fa), bodyPower(fb)], _ms: [bodyMass(fa), bodyMass(fb)],
      _rng: [rng(subSeed(s, 10 + (0 ^ mirror))), rng(subSeed(s, 10 + (1 ^ mirror)))],
      _bot: [{ seg: 0, dx: 0, dy: 0, p: 0, mem: 0 }, { seg: 0, dx: 0, dy: 0, p: 0, mem: 0 }],
      _headless: false,
      _inp: [new Array(NI), new Array(NI)], _hid: new Array(NH), _out: [new Array(NO), new Array(NO)]
    };
    return st;
  }

  // ------------------------------------------------------------- perception
  // Build the brain input vector for pet i into arr. Frame: u = unit vector from me to the opponent,
  // w = u rotated +90 degrees. Everything is relative, so the brain is rotation / reflection invariant.
  function perceive(st, i, arr) {
    var me = st.pets[i], op = st.pets[1 - i];
    var dx = op.x - me.x, dy = op.y - me.y;
    var d = Math.sqrt(dx * dx + dy * dy);
    var ux = 1, uy = 0;
    if (d > 1e-9) { ux = dx / d; uy = dy / d; }
    var wx = -uy, wy = ux;
    var rm = Math.sqrt(me.x * me.x + me.y * me.y);
    var ro = Math.sqrt(op.x * op.x + op.y * op.y);
    arr[0] = 1;
    arr[1] = d / RING_R;
    arr[2] = (me.x * ux + me.y * uy) / RING_R;
    arr[3] = (me.x * wx + me.y * wy) / RING_R;
    arr[4] = (me.vx * ux + me.vy * uy) / VSCALE;
    arr[5] = (me.vx * wx + me.vy * wy) / VSCALE;
    arr[6] = (op.vx * ux + op.vy * uy) / VSCALE;
    arr[7] = (op.vx * wx + op.vy * wy) / VSCALE;
    arr[8] = (RING_R - rm) / RING_R;
    arr[9] = (RING_R - ro) / RING_R;
    arr[10] = me.stamina;
    arr[11] = op.stamina;
    arr[12] = op.act === 'dash' ? 1 : (op.act === 'stun' ? -1 : 0);
    arr[13] = op.act === 'brace' ? 1 : (op.act === 'feint' ? -1 : 0);
    return d;
  }

  function netForward(g, inp, hid, out) {
    var k = 0, h, i, o, s;
    for (h = 0; h < NH; h++) {
      s = 0;
      for (i = 0; i < NI; i++) { s = s + g[k] * inp[i]; k++; }
      hid[h] = s / (1 + Math.abs(s));
    }
    for (o = 0; o < NO; o++) {
      s = g[k]; k++;
      for (h = 0; h < NH; h++) { s = s + g[k] * hid[h]; k++; }
      out[o] = s / (1 + Math.abs(s));
    }
  }

  // control = {tx, ty (world, |t|<=1), b: bitmask 1 dash 2 brace 4 feint}
  function netControl(st, i, ctl) {
    var inp = st._inp[i], out = st._out[i];
    var me = st.pets[i], op = st.pets[1 - i];
    perceive(st, i, inp);
    netForward(st.fighters[i].genome, inp, st._hid, out);
    var dx = op.x - me.x, dy = op.y - me.y;
    var d = Math.sqrt(dx * dx + dy * dy);
    var ux = 1, uy = 0;
    if (d > 1e-9) { ux = dx / d; uy = dy / d; }
    var tx = out[0] * ux - out[1] * uy;
    var ty = out[0] * uy + out[1] * ux;
    ctl.tx = tx; ctl.ty = ty;
    // trigger: the strongest positive skill output above 0.2 fires
    var b = 0, best = 0.2;
    if (out[2] > best) { b = 1; best = out[2]; }
    if (out[3] > best) { b = 2; best = out[3]; }
    if (out[4] > best) { b = 4; best = out[4]; }
    ctl.b = b;
    ctl.side = out[1] >= 0 ? 1 : -1;
    if (!st._headless) {
      var mood = moodOf(st, i, tx, ty, ux, uy, d);
      var tl = Math.sqrt(tx * tx + ty * ty);
      st.think[i] = {
        inputs: inp.slice(), outputs: out.slice(),
        want: { x: tl > 1 ? tx / tl : tx, y: tl > 1 ? ty / tl : ty }, mood: mood
      };
    }
  }

  function moodOf(st, i, tx, ty, ux, uy, d) {
    var me = st.pets[i], op = st.pets[1 - i];
    var rm = Math.sqrt(me.x * me.x + me.y * me.y);
    var tu = tx * ux + ty * uy;
    var away = me.vx * ux + me.vy * uy;
    if (me.act === 'feint' || (op.act === 'dash' && away < -0.5)) return 'dodge';
    if (rm > RING_R - 2.2 * PET_R && rm > 1e-9 && (tx * me.x + ty * me.y) < 0) return 'recover';
    if (d < CONTACT + 0.4 && tu > 0.3) return 'push';
    if (tu > 0.3) return 'chase';
    return 'center';
  }

  // ------------------------------------------------------------------ bots
  function botControl(st, i, ctl) {
    var id = st.fighters[i].id;
    if (id === 'bear' || id === 'king') id = 'fox';
    var me = st.pets[i], op = st.pets[1 - i], mem = st._bot[i], r = st._rng[i];
    var dx = op.x - me.x, dy = op.y - me.y;
    var d = Math.sqrt(dx * dx + dy * dy);
    var ux = 1, uy = 0;
    if (d > 1e-9) { ux = dx / d; uy = dy / d; }
    var rm = Math.sqrt(me.x * me.x + me.y * me.y);
    var ro = Math.sqrt(op.x * op.x + op.y * op.y);
    var mx = 0, my = 0, ox = 0, oy = 0; // outward unit vectors for me / opponent
    if (rm > 1e-9) { mx = me.x / rm; my = me.y / rm; }
    if (ro > 1e-9) { ox = op.x / ro; oy = op.y / ro; }
    var tx = 0, ty = 0, b = 0, p, ax, ay, al;
    ctl.side = 1;
    if (id === 'sleepy') {
      if (st.t >= mem.seg) {
        mem.seg = st.t + 45 + Math.floor(r() * 45);
        var a1 = r() * 2 - 1, a2 = r() * 2 - 1;
        al = Math.sqrt(a1 * a1 + a2 * a2);
        if (al < 1e-6) { a1 = 1; a2 = 0; al = 1; }
        // expressed in the slot's own frame (slot 1 is point-reflected) so the mirror match is exact
        var fs = i === 0 ? 1 : -1;
        mem.dx = a1 / al * fs; mem.dy = a2 / al * fs;
        mem.p = r() < 0.3 ? 0 : 0.35;
      }
      tx = mem.dx * mem.p; ty = mem.dy * mem.p;
      if (d < 4.5 && mem.p > 0) { tx = ux * 0.45; ty = uy * 0.45; } // bumps into you when awake and close
      if (rm > RING_R - 3) { tx = -mx * 0.3; ty = -my * 0.3; }
    } else if (id === 'slow') {
      tx = ux * 0.5; ty = uy * 0.5;
      if (rm > RING_R - 1.8 && (tx * mx + ty * my) > 0) { tx = -mx * 0.5; ty = -my * 0.5; }
    } else {
      // keeper / dasher / bracer / fox: aim to push the opponent outward from the centre side
      // keeper / dasher / bracer / fox: get to the centre side of the opponent, then push it outward
      p = id === 'keeper' ? 0.7 : (id === 'dasher' ? 0.85 : 1);
      var hx = ox, hy = oy;                 // push direction = outward through the opponent
      if (ro < 1.5) { hx = ux; hy = uy; }    // opponent near the centre: just push straight
      var align = ux * hx + uy * hy;          // 1 when I am exactly on the centre side of the opponent
      var sneak = id === 'keeper' ? 0.3 : 0.75;
      if (align > sneak || d > 6.5) { ax = ux + hx * 0.4; ay = uy + hy * 0.4; }
      else {
        var bx = op.x - hx * (CONTACT + 0.8), by = op.y - hy * (CONTACT + 0.8);
        ax = bx - me.x; ay = by - me.y;
      }
      al = Math.sqrt(ax * ax + ay * ay);
      if (al > 1e-9) { ax = ax / al; ay = ay / al; } else { ax = ux; ay = uy; }
      tx = ax * p; ty = ay * p;
      // edge recovery: near the edge, steer back inward
      var lim = id === 'keeper' ? 1.8 : 2.6;
      if (rm > RING_R - lim && (tx * mx + ty * my) > -0.2) {
        var inward = id === 'keeper' ? 0.7 : 1.0;
        tx = tx - mx * inward; ty = ty - my * inward;
        al = Math.sqrt(tx * tx + ty * ty);
        if (al > 1e-9) { tx = tx / al * p; ty = ty / al * p; }
      }
      var opDashing = op.act === 'dash' && (op.dirX * -ux + op.dirY * -uy) > 0.6 && d < 7;
      if (id === 'dasher') {
        if (d < 5 && align > 0.1 && me.stamina > 0.5) b = 1;
      } else if (id === 'bracer') {
        if (opDashing) b = 2;
        else if (rm > RING_R - 3 && d < CONTACT + 1.2) b = 2;
        else if (d < 4.5 && align > 0.3 && me.stamina > 0.6) b = 1;
      } else if (id === 'fox') {
        if (opDashing && op.actT < SK_DASH.windup + 2) { b = 4; }
        else if (opDashing) b = 2;
        else if (op.act === 'stun' && d < 7) b = 1;
        else if (ro > RING_R - 3.5 && d < 5 && align > 0.2) b = 1;
        else if (rm > RING_R - 3 && d < CONTACT + 1.0) b = 2;
        else if (d < CONTACT + 0.15 && me.stamina > 0.5 && (me.vx * me.vx + me.vy * me.vy) < 1) b = 4; // break a lock
        else if (d < 4 && align > 0.5 && me.stamina > 0.75) b = 1;
        ctl.side = (me.x * -uy + me.y * ux) > 0 ? -1 : 1; // feint toward the centre side
      }
    }
    ctl.tx = tx; ctl.ty = ty; ctl.b = b;
  }

  function quant(v) {
    if (!(v === v)) v = 0; // NaN guard
    if (v > 1) v = 1; else if (v < -1) v = -1;
    return Math.floor(v * 1000 + 0.5) / 1000;
  }

  // ------------------------------------------------------------------ step
  var _ctlLen = [0, 0];
  var _ctl = [{ tx: 0, ty: 0, b: 0, side: 1 }, { tx: 0, ty: 0, b: 0, side: 1 }];

  function startSkill(st, i, pet, sk, ctl) {
    var op = st.pets[1 - i];
    pet.act = sk.id; pet.actT = 0; pet.actLen = sk.windup + sk.active;
    pet.stamina = pet.stamina - sk.cost;
    pet.hit = false;
    if (sk === SK_DASH) {
      pet.cdDash = sk.cooldown;
      var tl = Math.sqrt(ctl.tx * ctl.tx + ctl.ty * ctl.ty);
      if (tl > 0.05) { pet.dirX = ctl.tx / tl; pet.dirY = ctl.ty / tl; }
      else {
        var dx = op.x - pet.x, dy = op.y - pet.y, d = Math.sqrt(dx * dx + dy * dy);
        if (d > 1e-9) { pet.dirX = dx / d; pet.dirY = dy / d; }
      }
      st.stats[i].dash = st.stats[i].dash + 1;
    } else if (sk === SK_BRACE) {
      pet.cdBrace = sk.cooldown;
      st.stats[i].brace = st.stats[i].brace + 1;
    } else {
      pet.cdFeint = sk.cooldown;
      pet.side = ctl.side;
      if (op.act === 'dash') st.stats[i].feintGood = st.stats[i].feintGood + 1;
      st.stats[i].feint = st.stats[i].feint + 1;
    }
    if (!st._headless) st.events.push({ type: sk.id, i: i, power: 0, x: pet.x, y: pet.y });
  }

  function step(st, humanInput) {
    if (st.done) return st;
    if (!st._headless) st.events = [];
    var i, pet, ctl, f;
    // 1. decide (both pets read the same pre-tick state)
    for (i = 0; i < 2; i++) {
      f = st.fighters[i]; ctl = _ctl[i];
      ctl.side = 1;
      if (f.kind === 'net') netControl(st, i, ctl);
      else if (f.kind === 'bot') { botControl(st, i, ctl); st.think[i] = null; }
      else {
        var ax = 0, ay = 0, btn = 0;
        if (f.kind === 'human') {
          if (humanInput) { ax = quant(+humanInput.ax || 0); ay = quant(+humanInput.ay || 0); btn = (humanInput.btn | 0) & 7; }
          st.tape.push([ax, ay, btn]);
        } else {
          var rec = f.inputs[st.t];
          if (rec) { ax = quant(+rec[0] || 0); ay = quant(+rec[1] || 0); btn = (rec[2] | 0) & 7; }
        }
        ctl.tx = ax; ctl.ty = ay;
        ctl.b = (btn & 1) ? 1 : ((btn & 2) ? 2 : ((btn & 4) ? 4 : 0));
        // human feint side: to the left of the stick direction relative to the opponent
        var me = st.pets[i], op = st.pets[1 - i];
        var cr = (op.x - me.x) * ay - (op.y - me.y) * ax;
        ctl.side = cr >= 0 ? 1 : -1;
        st.think[i] = null;
      }
    }
    // 2. actions + thrust -> velocity
    for (i = 0; i < 2; i++) {
      pet = st.pets[i]; ctl = _ctl[i];
      var mask = st._mask[i];
      if (pet.cdDash > 0) pet.cdDash = pet.cdDash - 1;
      if (pet.cdBrace > 0) pet.cdBrace = pet.cdBrace - 1;
      if (pet.cdFeint > 0) pet.cdFeint = pet.cdFeint - 1;
      if (pet.act === 'idle' && ctl.b !== 0) {
        if (ctl.b === 1 && (mask & 1) && pet.cdDash === 0 && pet.stamina >= SK_DASH.cost) startSkill(st, i, pet, SK_DASH, ctl);
        else if (ctl.b === 2 && (mask & 2) && pet.cdBrace === 0 && pet.stamina >= SK_BRACE.cost) startSkill(st, i, pet, SK_BRACE, ctl);
        else if (ctl.b === 4 && (mask & 4) && pet.cdFeint === 0 && pet.stamina >= SK_FEINT.cost) startSkill(st, i, pet, SK_FEINT, ctl);
      }
      var tx = ctl.tx, ty = ctl.ty;
      var tl = Math.sqrt(tx * tx + ty * ty);
      if (tl > 1) { tx = tx / tl; ty = ty / tl; tl = 1; }
      _ctlLen[i] = tl;
      var thrustMul = 1, mass = 1, damp = DAMP, extraX = 0, extraY = 0;
      if (pet.act === 'dash') {
        if (pet.actT < SK_DASH.windup) { thrustMul = 0.2; }
        else { thrustMul = 0.3; mass = DASH_MASS; extraX = pet.dirX * DASH_ACC; extraY = pet.dirY * DASH_ACC; }
      } else if (pet.act === 'brace') {
        thrustMul = 0.25;
        if (pet.actT >= SK_BRACE.windup) { mass = BRACE_MASS; damp = BRACE_DAMP; }
      } else if (pet.act === 'feint') {
        thrustMul = 0.5;
        if (pet.actT === SK_FEINT.windup) {
          var op2 = st.pets[1 - i];
          var fdx = op2.x - pet.x, fdy = op2.y - pet.y, fd = Math.sqrt(fdx * fdx + fdy * fdy);
          var fux = 1, fuy = 0;
          if (fd > 1e-9) { fux = fdx / fd; fuy = fdy / fd; }
          // sidestep perpendicular to the opponent direction, plus a little backwards
          pet.vx = pet.vx + (-fuy * pet.side - fux * 0.3) * FEINT_V;
          pet.vy = pet.vy + (fux * pet.side - fuy * 0.3) * FEINT_V;
        }
      } else if (pet.act === 'stun') {
        thrustMul = 0; mass = STUN_MASS; damp = STUN_DAMP;
      }
      mass = mass * st._ms[i];
      pet.mass = mass;
      // fatigue: a tired pet pushes weaker
      thrustMul = thrustMul * (0.55 + 0.45 * pet.stamina);
      // footing: a pet being driven backwards (moving against its own thrust) loses traction
      if (tl > 0.05 && pet.act !== 'brace') {
        var back = (pet.vx * tx + pet.vy * ty) / tl;
        if (back < 0) thrustMul = thrustMul * Math.max(FOOT_MIN, 1 + back / SLIP_V);
      }
      var pw = st._pw[i];
      pet.vx = pet.vx * damp + (tx * ACC * thrustMul + extraX) * pw / mass * DT;
      pet.vy = pet.vy * damp + (ty * ACC * thrustMul + extraY) * pw / mass * DT;
      if (pet.act === 'dash' && pet.actT >= SK_DASH.windup) { pet.facing.x = pet.dirX; pet.facing.y = pet.dirY; }
      else if (tl > 0.1) { pet.facing.x = tx / tl; pet.facing.y = ty / tl; }
    }
    // 3. integrate + edge grip
    for (i = 0; i < 2; i++) {
      pet = st.pets[i];
      var r = Math.sqrt(pet.x * pet.x + pet.y * pet.y);
      if (r > EDGE_ZONE) {
        var vo = (pet.vx * pet.x + pet.vy * pet.y) / r;
        if (vo > 0) {
          var cut = vo * (1 - EDGE_GRIP);
          pet.vx = pet.vx - cut * pet.x / r;
          pet.vy = pet.vy - cut * pet.y / r;
        }
      }
      pet.x = pet.x + pet.vx * DT;
      pet.y = pet.y + pet.vy * DT;
    }
    // 4. collision
    var a = st.pets[0], bq = st.pets[1];
    var cdx = bq.x - a.x, cdy = bq.y - a.y;
    var d2 = cdx * cdx + cdy * cdy;
    if (d2 < CONTACT * CONTACT) {
      var dd = Math.sqrt(d2), nx = 1, ny = 0;
      if (dd > 1e-9) { nx = cdx / dd; ny = cdy / dd; }
      var ima = 1 / a.mass, imb = 1 / bq.mass, ims = ima + imb;
      var vrel = (bq.vx - a.vx) * nx + (bq.vy - a.vy) * ny;
      if (vrel < 0) {
        var jimp = -(1 + RESTITUTION) * vrel / ims;
        a.vx = a.vx - jimp * ima * nx; a.vy = a.vy - jimp * ima * ny;
        bq.vx = bq.vx + jimp * imb * nx; bq.vy = bq.vy + jimp * imb * ny;
        // contact friction: tangential impulse limited by mu * normal impulse (pushes grip instead of sliding)
        var tnx = -ny, tny = nx;
        var vt = (bq.vx - a.vx) * tnx + (bq.vy - a.vy) * tny;
        var jt = -vt / ims;
        var jmax = CONTACT_MU * jimp;
        if (jt > jmax) jt = jmax; else if (jt < -jmax) jt = -jmax;
        a.vx = a.vx - jt * ima * tnx; a.vy = a.vy - jt * ima * tny;
        bq.vx = bq.vx + jt * imb * tnx; bq.vy = bq.vy + jt * imb * tny;
        var power = -vrel;
        var dashA = a.act === 'dash' && a.actT >= SK_DASH.windup;
        var dashB = bq.act === 'dash' && bq.actT >= SK_DASH.windup;
        if (dashA && !a.hit) st.stats[0].dashHits = st.stats[0].dashHits + 1;
        if (dashB && !bq.hit) st.stats[1].dashHits = st.stats[1].dashHits + 1;
        if (dashA) { a.hit = true; }
        if (dashB) { bq.hit = true; }
        if (power > 2.5 && a.act === 'brace' && a.actT >= SK_BRACE.windup) st.stats[0].braceGood = st.stats[0].braceGood + 1;
        if (power > 2.5 && bq.act === 'brace' && bq.actT >= SK_BRACE.windup) st.stats[1].braceGood = st.stats[1].braceGood + 1;
        var stunB = dashA && !dashB && power > STUN_POWER && bq.act !== 'brace';
        var stunA = dashB && !dashA && power > STUN_POWER && a.act !== 'brace';
        if (stunB) { bq.act = 'stun'; bq.actT = 0; bq.actLen = HIT_STUN; st.stats[0].hits = st.stats[0].hits + 1; }
        if (stunA) { a.act = 'stun'; a.actT = 0; a.actLen = HIT_STUN; st.stats[1].hits = st.stats[1].hits + 1; }
        if (!st._headless && power > BUMP_MIN) {
          var appA = a.vx * nx + a.vy * ny, appB = -(bq.vx * nx + bq.vy * ny);
          st.events.push({ type: 'bump', i: appA >= appB ? 0 : 1, power: power,
            x: (a.x + bq.x) / 2, y: (a.y + bq.y) / 2 });
        }
      }
      var ov = CONTACT - dd;
      a.x = a.x - nx * ov * (ima / ims); a.y = a.y - ny * ov * (ima / ims);
      bq.x = bq.x + nx * ov * (imb / ims); bq.y = bq.y + ny * ov * (imb / ims);
    }
    // 5. action timers, stamina, stats, edge / out
    var st0 = st.stats;
    for (i = 0; i < 2; i++) {
      pet = st.pets[i];
      if (pet.act !== 'idle') {
        pet.actT = pet.actT + 1;
        if (pet.actT >= pet.actLen) {
          if (pet.act === 'dash' && !pet.hit) {
            pet.act = 'stun'; pet.actT = 0; pet.actLen = SK_DASH.whiffStun;
            st0[1 - i].whiffCaused = st0[1 - i].whiffCaused + 1;
          } else { pet.act = 'idle'; pet.actT = 0; pet.actLen = 0; }
        }
      }
      pet.stamina = Math.min(1, pet.stamina + STAMINA_REGEN);
      var r2 = pet.x * pet.x + pet.y * pet.y;
      var rr = Math.sqrt(r2);
      var sx = st.stats[i];
      var op3 = st.pets[1 - i];
      var ddx = op3.x - pet.x, ddy = op3.y - pet.y;
      var dist = Math.sqrt(ddx * ddx + ddy * ddy);
      if (dist < CONTACT + 0.05) pet.stamina = Math.max(0, pet.stamina - PUSH_COST * _ctlLen[i]);
      sx.sumR = sx.sumR + rr;
      sx.sumD = sx.sumD + dist;
      if (dist > 1e-9) sx.sumTan = sx.sumTan + Math.abs((pet.vx * ddy - pet.vy * ddx) / dist);
      sx.n = sx.n + 1;
      var inEdge = rr > EDGE_ZONE;
      if (inEdge) sx.edgeT = sx.edgeT + 1;
      if (inEdge && !pet.edge && !st._headless) st.events.push({ type: 'edge', i: i, power: rr - EDGE_ZONE, x: pet.x, y: pet.y });
      pet.edge = inEdge;
      if (rr > RING_R) pet.out = true;
    }
    st.t = st.t + 1;
    var A = st.pets[0], B = st.pets[1];
    if (A.out || B.out) {
      var ra = A.x * A.x + A.y * A.y, rb = B.x * B.x + B.y * B.y;
      var loser;
      if (A.out && !B.out) loser = 0;
      else if (B.out && !A.out) loser = 1;
      else loser = ra > rb ? 0 : (rb > ra ? 1 : (1 ^ st.mirror));
      st.winner = 1 - loser; st.done = true; st.reason = 'out';
      if (!st._headless) st.events.push({ type: 'out', i: loser, power: 0, x: st.pets[loser].x, y: st.pets[loser].y });
    } else if (st.t >= MAX_TICKS) {
      var qa = A.x * A.x + A.y * A.y, qb = B.x * B.x + B.y * B.y;
      st.winner = qa < qb ? 0 : (qb < qa ? 1 : (0 ^ st.mirror));
      st.done = true; st.reason = 'time';
    }
    return st;
  }

  function digestOf(st) {
    var p = [String(st.winner), String(st.t)];
    for (var i = 0; i < 2; i++) {
      var q = st.pets[i];
      p.push(String(fix(q.x)), String(fix(q.y)), String(fix(q.vx)), String(fix(q.vy)));
    }
    return hash(p.join('|'));
  }

  function playHeadless(fa, fb, seed, opts) {
    var st = newMatch(fa, fb, seed, opts);
    st._headless = true;
    while (!st.done) step(st);
    return st;
  }
  function runMatch(fighterA, fighterB, seed, opts) {
    var st = playHeadless(fighterA, fighterB, seed, opts);
    return { winner: st.winner, ticks: st.t, digest: digestOf(st) };
  }
  function verify(rec) {
    if (!rec || !rec.a || !rec.b) return false;
    try {
      var r = runMatch(rec.a, rec.b, rec.seed, rec.mirror ? { mirror: true } : undefined);
      return r.winner === rec.winner && r.ticks === rec.ticks && r.digest === rec.digest;
    } catch (e) { return false; }
  }

  // =================================================================== level
  var LEVEL_GAMES = 5;      // best of 5 per ladder bot
  var levelCache = {};
  function fighterKey(f) {
    if (f.kind === 'net') return 'n' + genomeHash(f.genome) + ':' + skillMask(f);
    if (f.kind === 'bot') return 'b' + f.id;
    return null;
  }
  function levelSeed(k, j) { return 1000 + k * 37 + j * 7919; }
  function beatsBot(f, k) {
    var bot = { kind: 'bot', id: BOTS[k].id }, wins = 0;
    for (var j = 0; j < LEVEL_GAMES; j++) {
      var s = levelSeed(k, j);
      var w = (j & 1) === 0 ? playHeadless(f, bot, s).winner === 0 : playHeadless(bot, f, s).winner === 1;
      if (w) wins = wins + 1;
      if (wins * 2 > LEVEL_GAMES) return true;
      if ((j + 1 - wins) * 2 > LEVEL_GAMES) return false;
    }
    return wins * 2 > LEVEL_GAMES;
  }
  function level(f) {
    var key = fighterKey(f);
    if (key !== null && levelCache[key] !== undefined) return levelCache[key];
    var lv = 0;
    for (var k = 0; k < BOTS.length; k++) {
      if (f.kind === 'bot' && BOTS[k].id === f.id) break;
      if (!beatsBot(f, k)) break;
      lv = k + 1;
    }
    if (key !== null) levelCache[key] = lv;
    return lv;
  }

  // =================================================================== trainer
  var LAMBDA = 6;
  function styleIndex(id) { for (var i = 0; i < STYLES.length; i++) if (STYLES[i].id === id) return i; return 0; }
  function styleOf(id) { for (var i = 0; i < STYLES.length; i++) if (STYLES[i].id === id) return id; return 'brave'; }

  // fitness of slot `me` in a finished (headless) match
  var GOAL_W = 2; // weight of the owner's goals relative to winning
  function skillPref(w, good, used) {
    if (w > 0) return w * (4 * Math.min(good, 3) + 3 * Math.min(used, 4) - 2 * Math.max(0, used - 8));
    if (w < 0) return w * 8 * Math.min(used, 5);
    return 0;
  }
  function matchScore(st, me, goals) {
    var won = st.winner === me;
    var s = st.stats[me], o = st.stats[1 - me];
    var p = st.pets[me], q = st.pets[1 - me];
    var rp = Math.sqrt(p.x * p.x + p.y * p.y), rq = Math.sqrt(q.x * q.x + q.y * q.y);
    var n = s.n > 0 ? s.n : 1;
    var avgR = s.sumR / n / RING_R;          // 0 centre .. 1 edge
    var avgD = s.sumD / n / (2 * RING_R);    // closeness
    var tFrac = st.t / MAX_TICKS;
    var sc = 0;
    if (won) sc = sc + 100; else sc = sc + 30 * tFrac; // losing slowly is better than losing fast
    sc = sc + 10 * (Math.min(rq, RING_R) - Math.min(rp, RING_R)) / RING_R;
    var G = goals, base = sc;
    sc = 0;
    // aggression: fast wins and closing distance (negative: patient, keeps its distance)
    if (won) sc = sc + 80 * G.aggression * (1 - tFrac);
    sc = sc + 15 * G.aggression * (1 - avgD);
    // center: hold the middle
    sc = sc + 150 * G.center * (0.5 - avgR);
    // caution: stay off the edge, losing hurts more
    sc = sc - 40 * G.caution * s.edgeT / n;
    if (!won) sc = sc - 15 * G.caution;
    // evasion: make the opponent overshoot, move sideways around it
    sc = sc + G.evasion * (10 * Math.min(s.whiffCaused, 3) + 12 * Math.min(s.sumTan / n / VSCALE * 2, 1));
    // skill preferences: reward EFFECTIVE use when positive, penalise any use when negative
    sc = sc + skillPref(G.dash, s.dashHits, s.dash);
    sc = sc + skillPref(G.brace, s.braceGood, s.brace);
    sc = sc + skillPref(G.feint, s.feintGood + s.whiffCaused, s.feint);
    sc = base + GOAL_W * sc;
    return sc;
  }

  function evalGenome(tr, g, seeds, opps) {
    var f = { kind: 'net', genome: g, skills: tr.skills };
    var tot = 0;
    for (var j = 0; j < seeds.length; j++) {
      // opps[j] >= 0: ladder bot index; opps[j] < 0: hall-of-fame entry -(opps[j]+1) (the pet's former self)
      var bot = opps[j] >= 0 ? { kind: 'bot', id: BOTS[opps[j]].id } : { kind: 'net', genome: tr.fame[-(opps[j] + 1)], skills: tr.skills };
      var st, me;
      if ((j & 1) === 0) { st = playHeadless(f, bot, seeds[j]); me = 0; }
      else { st = playHeadless(bot, f, seeds[j]); me = 1; }
      tot = tot + matchScore(st, me, tr.goals);
    }
    return tot / seeds.length;
  }

  function newTrainer(genome, opts) {
    opts = opts || {};
    var g = (genome && genome.length === GENOME_LEN) ? genome.slice() : newGenome(opts.seed | 0);
    var skills = (opts.skills || ['dash', 'brace', 'feint']).slice();
    var tr = {
      genome: g, gen: 0, style: opts.goals ? 'custom' : styleOf(opts.style), skills: skills, seed: (opts.seed | 0) >>> 0,
      sigma: 0.25, stall: 0, fitness: 0, level: 0
    };
    tr.goals = normGoals(opts.goals ? opts.goals : STYLES[styleIndex(tr.style)].goals);
    tr._rng = rng(subSeed(tr.seed, 500));
    tr.level = level({ kind: 'net', genome: g, skills: skills });
    tr.fame = [g.slice()];
    return tr;
  }

  function trainStep(tr) {
    var r = tr._rng;
    var N = BOTS.length;
    var target = tr.level < N ? tr.level : N - 1; // index of the next bot to beat
    var seeds = [], opps = [];
    var base = Math.floor(r() * 1000000000);
    // 8 matches with common random numbers: 4 vs the next ladder bot, 2 vs bots below it,
    // 2 vs the pet's own former selves (hall of fame) so it stays good against other pets, not just bots
    var nf = tr.fame.length;
    for (var j = 0; j < 8; j++) {
      seeds.push((base + j * 101) >>> 0);
      var o = target;
      if (j === 4) o = target > 0 ? target - 1 : target;
      if (j === 5) o = target >= 2 ? target - 2 : (target > 0 ? target - 1 : target);
      if (j === 6) o = -nf;                                  // latest snapshot
      if (j === 7) o = -(1 + Math.floor(r() * nf));          // a random older snapshot
      opps.push(o);
    }
    var parentFit = evalGenome(tr, tr.genome, seeds, opps);
    var best = null, bestFit = parentFit;
    for (var c = 0; c < LAMBDA; c++) {
      var sig = tr.sigma * (c < LAMBDA / 2 ? 1 : 0.4);
      var child = tr.genome.slice();
      var sparse = (c & 1) === 1;
      for (var k = 0; k < GENOME_LEN; k++) {
        var z = gauss(r);
        if (sparse) { if (r() < 0.1) child[k] = child[k] + z * sig * 2.5; }
        else child[k] = child[k] + z * sig;
      }
      var fit = evalGenome(tr, child, seeds, opps);
      if (fit > bestFit) { bestFit = fit; best = child; }
    }
    var improved = false;
    if (best !== null) {
      // never accept a child that falls down the ladder: visible progress is monotone
      var lv = level({ kind: 'net', genome: best, skills: tr.skills });
      if (lv >= tr.level) {
        improved = true;
        if (lv > tr.level) { tr.fame.push(best.slice()); if (tr.fame.length > 4) tr.fame.shift(); }
        tr.genome = best; tr.level = lv;
      }
      else bestFit = parentFit;
    }
    if (improved) {
      tr.sigma = Math.min(0.6, tr.sigma * 1.1);
      tr.stall = 0;
    } else {
      tr.sigma = Math.max(0.08, tr.sigma * 0.96);
      tr.stall = tr.stall + 1;
      if (tr.stall >= 15) { tr.sigma = 0.5; tr.stall = 0; } // stuck on a plateau: explore boldly
    }
    tr.gen = tr.gen + 1;
    tr.fitness = bestFit;
    return { gen: tr.gen, fitness: bestFit, improved: improved, level: tr.level };
  }

  // =================================================================== rivals
  // Pre-trained pets (trained offline with this same trainer; genomes rounded to 4 decimals).
  var RIVAL_DATA = [
    { id: 'mochi', name: '糯米团', level: 1, style: 'tricky', skills: ['dash', 'brace', 'feint'],
      genome: [0.1369, 0.0996, -0.548, 0.237, 0.3473, 0.0631, 0.2046, -0.0894, -0.0165, -0.1291, -0.6301, -0.5219, -0.1407, -0.1931, 0.3939, 0.7497, -0.4964, -0.2621, -0.4071, -0.3423, -0.2355, 0.4855, 0.278, 0.588, 0.8722, -0.4055, -0.2641, 0.2324, -0.1261, -0.3178, -0.2334, -0.3062, -0.1119, 0.424, -0.3142, -0.2254, -0.2192, -0.0961, 0.0715, -0.1845, 0.4873, 0.4231, -0.2966, 0.261, -0.3501, -0.0868, -0.0513, -0.1364, 0.1691, 0.0911, 0.3037, -0.2954, 0.5774, -0.6262, -0.7206, -0.0032, 0.5204, -0.7452, 0.546, -0.2725, 0.0015, -0.3321, -0.3055, -0.2244, -0.2764, -0.154, -0.3117, -0.3778, -0.0723, 0.2743, 0.3166, 0.0435, -0.0156, -0.0764, 0.4223, -0.2169, -0.1659, -0.4592, 0.3527, -0.2183, -0.4314, 0.2856, -0.3094, -0.0746, 0.1009, 0.3234, -0.4151, 1.3018, -0.211, 0.0102, 0.5499, 0.0935, -0.692, -0.2729, -0.1431, -0.11, -0.9148, -0.2089, 0.1091, -0.2222, 0.2081, -0.6296, -0.1374, -0.3877, -0.1638, -0.2878, 0.3702, 0.452, -0.2209, 0.3288, 0.5026, 0.0901, -0.3925, -0.0129, 0.2341, -0.1271, 0.0578, -0.3685, -0.6618, 0.361, 0.8661, 0.2152, 0.7175, 0.0442, 0.2968, 0.3982, 0.2437, 0.4568, 0.0816, -0.3511, -0.0074, -0.0359, 0.9701, -0.3418, -0.0132, 0.1076, 0.4887, -0.4573, -0.2268, 0.0291, 0.6877, 0.3713, -0.4695, -0.4973, 0.1389, -0.1994, -0.3023, 0.0764, -0.1539, 0.4048, 0.0826, -0.2629, -0.4982, 0.2169, -0.2022, -0.3084, 0.2617, -0.4216, -0.4075, -0.224, -0.2289, 0.6352, -0.5966, -0.4443, 0.2075, 0.9152, -0.2475, 0.0247, -0.0594, 0.1763, 0.3625, -0.0177, 0.2746, -1.2703, 0.4095, -0.2916, -0.1348, -0.6607, 0.1442, -0.3097, -0.059, 0.241, -0.2462, -0.1413, -1.5195, -0.3202, -0.0211, 0.0916, -0.2445, -0.007, 0.5491, -0.5051, 0.835, 0.0869, 0.0079] },
    { id: 'bean', name: '豆豆', level: 2, style: 'brave', skills: ['dash', 'brace', 'feint'],
      genome: [-1.0287, 0.5735, 1.1137, -0.1049, 1.3703, 0.5149, -0.9237, 1.6223, -1.0189, -0.0958, 0.4435, -0.7291, 0.0304, -0.2067, -0.3185, -0.3678, 0.4684, -1.292, 1.0177, -0.5577, 0.0044, 0.0372, -0.0362, 0.465, -0.6347, -0.6954, 0.3263, -0.5984, 0.0044, -0.4357, -0.4133, -0.0625, 0.2157, -0.1616, -0.497, 0.5207, 0.5274, 0.2223, -0.4774, 0.198, 0.0189, 0.2838, -0.2309, -0.1601, 0.3305, 0.8452, 0.051, -0.0163, 0.2129, -0.3622, 0.1506, -0.0644, -0.068, -0.4378, -1.4865, -0.0255, 0.0238, -0.6118, -0.3758, 0.151, -0.61, 1.5994, 0.1852, 0.3332, 0.4852, -0.3548, 0.5859, -0.8548, 0.6838, -0.4443, -0.0092, -0.5269, 0.4788, 0.2607, -0.4962, 0.9828, 0.2759, -0.6841, -0.4645, 1.2264, -0.5105, -0.3527, -0.1294, -0.6951, 0.0094, -0.1413, -0.107, -0.19, -0.03, -0.1583, -0.9035, 0.3489, -0.4119, -0.1112, -0.1173, 0.9777, -0.4628, 0.5102, 0.0839, 0.0527, -0.6279, -0.0084, -0.8863, -0.3112, 0.3352, -0.2025, 1.1147, 0.2444, 0.053, 0.1994, -0.4656, -0.0256, -0.1662, 0.6646, 0.092, -0.2837, 0.6193, -0.319, -0.6574, -0.0858, 0.059, 0.0495, -0.4015, -0.7173, -0.0554, 0.0626, -0.8805, -0.3749, -0.0578, -0.4524, -0.6121, 0.2142, -0.0241, 0.0432, 0.1679, 0.3547, -0.5476, -0.0289, -0.4876, 0.193, 0.3065, -0.3289, 0.0798, -1.1925, -0.1499, 0.2085, 0.2389, 0.8462, -0.3897, 0.1777, -1.0462, 0.4436, 0.7827, -0.0688, 0.8282, -0.042, 0.7252, 0.2436, 0.5497, 0.0676, 0.1178, -0.1912, -1.0123, -0.335, 0.352, 0.0977, 0.2288, 0.3785, -0.6936, -0.0243, -0.7763, 0.2835, -0.1563, -1.9164, -0.4072, 0.4009, 0.1769, 0.6075, -0.161, -0.5622, -0.4075, 0.2211, 0.839, -0.4333, -1.7903, 0.8614, 0.0662, -0.0966, 0.3185, 0.0727, -0.4942, -0.4206, -0.369, -0.1756, -0.3968] },
    { id: 'pudding', name: '布丁', level: 3, style: 'brave', skills: ['dash', 'brace', 'feint'],
      genome: [-1.0287, 0.5735, 1.1137, -0.1049, 0.4444, 0.5149, -1.1192, 1.6223, -1.0189, -0.0049, 0.0427, -0.7291, 0.0304, -0.2067, -0.3185, -0.3678, 0.4684, -1.292, 1.0177, -0.5577, 0.0044, 0.0372, -0.0362, 0.465, -0.6347, -0.6954, 0.0223, -0.5984, 0.0044, -0.4962, -0.4133, -0.0636, 0.2157, -0.1616, -0.497, 0.5207, 0.5274, 0.2223, -0.4774, 0.198, 0.0189, 0.3115, -0.2309, -0.1601, 0.3305, 0.8452, 0.4572, -0.0163, -0.4687, -0.3622, 0.1506, -0.0644, -0.7593, -0.2391, -1.4865, -0.0255, 0.0238, -0.6118, -0.3758, -0.1186, -0.61, 1.7595, 0.1852, 0.3332, 0.4852, -0.3548, 0.5859, -0.8548, 0.6838, -0.4443, -0.2906, -0.5269, 0.4788, 0.2607, -0.4962, 1.1426, 0.2759, -0.6841, -0.4645, 1.2264, -0.5105, -0.0867, -0.1294, -0.6951, 0.0094, -0.1413, -0.1909, -0.19, -0.03, 0.2488, -0.9035, 0.3489, -0.1861, -0.1112, -0.0684, 0.9777, -0.4628, 0.5102, 0.0839, 0.0527, -0.6279, -0.0084, -0.8863, -0.0328, 0.3352, -0.2025, 1.1147, 0.2444, 0.3074, -0.0088, -0.4656, -0.1588, -0.4158, 0.6646, 0.092, -0.2837, 0.1232, -0.319, -0.6574, -0.0858, 0.059, 0.0495, -0.4015, -0.7173, -0.0554, 0.0626, -0.8805, -0.3749, -0.0578, -0.4524, -0.6121, 0.2142, 0.18, -0.0375, 0.1079, 0.3547, -0.5476, -0.0289, -0.4876, 0.193, 0.3065, -0.3289, 0.0798, -1.3752, -0.5097, 0.2085, 0.2389, 0.8462, -0.3897, 0.1777, -1.6251, 0.4436, 0.7827, -0.0332, 0.8282, 0.079, 0.7252, 0.2436, 0.5497, 0.2152, -0.0415, -0.1912, -1.0123, -0.335, 0.352, 0.0977, 0.2288, 0.3482, -0.6936, 0.3486, -0.7763, 0.2835, -0.1563, -1.9164, -0.4072, 0.8036, 0.1769, 0.6075, 0.198, -0.956, -0.4075, 0.2211, 0.839, -0.6538, -1.7903, 0.8018, 0.0662, -0.0966, 0.3185, 0.0727, -0.4942, -0.4206, -0.369, -0.1756, -1.0373] },
    { id: 'tangyuan', name: '汤圆', level: 4, style: 'brave', skills: ['dash', 'brace', 'feint'],
      genome: [2.6541, 0.8072, 2.9742, -0.4535, -1.8117, -2.3168, 3.3383, -1.0275, -2.9464, 1.2533, 2.1189, -3.887, 0.095, -2.3114, 1.4308, 2.5401, 3.2836, 1.1567, -2.0327, 6.2062, 3.3217, -1.0814, 3.151, 3.6106, 0.6373, 2.3427, 2.7607, -0.6815, -0.1507, -0.7192, -1.1477, -11.6679, -2.2926, -2.5977, -0.6284, 0.8668, 0.1669, -4.7312, -0.5457, -1.7701, -0.2397, -0.1296, 4.3887, -1.7079, -5.5189, 1.1149, -0.8043, -1.2485, -3.8709, -0.5095, -0.0917, 3.4148, -0.1232, -1.8085, -4.5819, 1.4066, 0.1107, -0.4463, 1.3337, -1.475, -1.8995, -4.1991, 3.0387, 1.7655, 2.7727, -3.0956, 0.9743, -1.6512, -3.4269, 1.9115, -0.8146, 3.01, 0.0033, 1.5295, -2.1042, -2.7801, -5.4436, 0.266, -1.6806, 2.9504, -6.2573, -1.9667, -2.2636, 0.4817, -3.1156, -3.7365, 2.2919, -1.097, -2.9512, -0.8349, 1.5304, -2.3718, 0.6272, 0.762, -0.6979, 0.9643, -0.3351, 0.2746, -0.9573, 2.07, 0.2617, -3.7885, -0.1224, 0.8724, -4.1276, 1.8778, 0.5862, 0.2373, -5.0355, -1.9403, -0.9888, -0.3394, 1.6089, 0.2335, 1.2582, -4.3925, -2.8494, 1.4869, 0.479, 2.0683, 0.3175, -2.8906, -0.0841, 0.6503, -1.5393, 1.4183, -1.009, -0.3194, -1.8024, -3.0205, -4.8502, -1.988, 0.9144, -0.4162, 1.5413, 1.2738, 0.878, -2.8184, -1.0951, -1.3801, 1.1289, -2.6257, 0.0663, 0.0672, 0.554, 1.1973, -1.7213, -0.5987, -4.625, -0.1343, -2.0247, -1.3414, 0.5943, 3.0597, 6.488, -0.0313, 1.2124, -1.8893, 3.4018, -0.8363, 1.5799, -2.86, -1.983, -3.7006, 0.1588, -1.2355, 3.4789, 0.731, -4.6253, -1.1085, -1.329, 3.2013, -1.3807, 0.6455, -1.1754, -0.9996, 1.1188, -2.0199, 0.5582, 0.0413, 0.4519, -0.8544, 1.8998, 2.1498, -2.3222, 1.9318, 1.8885, 0.3363, 1.6931, -1.9576, -3.1681, -2.1811, 0.8242, -2.2154, -2.8069] },
    { id: 'taro', name: '芋圆', level: 5, style: 'steady', skills: ['dash', 'brace', 'feint'],
      genome: [-0.6331, 0.7923, 1.6062, 0.8192, -0.6212, -1.8256, -1.4222, -0.2374, -0.0741, -0.107, -0.3, -0.0832, 2.4639, -1.1767, 1.1682, -0.2271, -1.9818, -1.1289, -1.1912, 1.0388, 0.1833, 0.7705, -1.2018, -1.2723, -0.6552, 0.5791, -0.5175, 0.1517, 0.7267, -0.3647, 0.3084, -1.2116, 0.0181, 0.4533, -1.4984, 0.9101, 0.7051, -0.8609, -2.2067, 0.2539, -0.3252, 0.1548, 1.0586, 0.0377, -0.9353, -0.0486, 1.4503, -0.3698, 0.7227, 1.6365, 1.1203, 1.0043, 0.4549, -0.7478, 0.2804, 0.5095, 0.514, -0.0741, -0.5119, -1.8577, -0.6301, -0.1832, -1.6331, -0.078, 0.3464, 0.9853, -1.4895, -0.7439, 0.6689, -0.4625, -0.8086, 0.5594, 0.4941, -0.372, 1.3023, 0.2521, -0.0807, 0.5553, 0.4261, 1.2875, -0.6489, 0.5272, -0.6422, -1.3097, 0.4415, -0.5848, 0.1464, 1.3054, -0.8396, -0.0273, -1.1339, -0.4723, 0.1689, 1.0744, -0.9631, -0.6784, -1.0033, -0.5068, -0.3449, -0.34, -0.9923, -0.5614, 1.0937, -0.4553, 0.9446, 1.2675, -0.2977, 0.0453, 1.6307, 0.2151, -0.8557, 0.5519, 0.4462, 0.5752, 0.6133, -0.3337, 0.6099, 0.3586, -0.8123, 1.4592, -1.9983, 0.598, -0.613, 0.2934, -0.8774, 0.2335, 0.6088, -1.1621, -0.1184, 2.292, -0.1963, -0.8295, -0.2462, -2.3157, 0.3526, 0.2623, 1.0058, -1.8223, -0.4888, -0.6877, -0.5453, -2.8836, -0.6639, -0.3923, 0.3504, 0.1713, 1.2403, -1.5417, 0.5376, -1.1814, -1.2237, 0.2526, 0.1497, 0.7322, 0.0128, -0.4249, 1.0151, 0.059, -1.2283, -0.3423, -0.1496, 0.2709, -0.5143, 0.5498, 0.335, -0.5984, -0.3006, -0.5017, 0.1445, 0.0063, 1.178, -1.2849, 0.517, -1.0307, 0.6813, 1.1501, -0.8313, -0.7337, -0.6622, -1.5076, 0.0961, 1.4111, -0.1008, 0.9709, -0.0363, 0.7372, 0.3985, -0.1196, -0.6746, 0.6363, 0.4592, -1.3582, -0.4516, -0.6121, 0.1241] },
    { id: 'lychee', name: '荔枝', level: 6, style: 'brave', skills: ['dash', 'brace', 'feint'],
      genome: [2.3936, 1.3267, 1.6434, -0.1762, -1.3809, -1.9427, 2.7384, -1.4042, -1.519, 1.5793, 3.0912, -3.5349, -0.1448, -3.5666, 1.0857, 1.868, 3.2046, 0.876, -1.622, 6.7916, 3.6983, -1.2529, 2.7267, 2.5814, -0.2816, 1.6759, 3.3815, -0.9836, 0.0912, 0.8461, -1.6608, -11.297, -1.8252, -2.5004, -0.3362, 1.532, 0.5825, -4.6204, -0.5127, -2.3905, -0.9254, 0.5051, 3.6185, -2.6257, -5.6857, 0.1521, -0.0458, -1.524, -4.1179, -0.2928, -0.6122, 0.9325, -0.1574, -3.2696, -4.2191, 3.8445, -0.7018, -0.7274, 0.3606, -2.4199, -1.4818, -4.2369, 2.1444, 0.9038, 1.9113, -3.6429, 1.1167, -0.7002, -3.2796, 2.0912, 0.9839, 3.5178, -0.5697, 1.329, -3.4503, -3.2441, -4.4503, 0.9137, -0.4019, 3.252, -5.8195, -1.7269, -2.1199, 0.988, -2.9115, -2.5737, 2.8327, 0.1488, -2.8355, -0.271, 0.6362, -3.8461, 0.0345, 1.2503, -1.8917, 2.578, -1.063, 0.4783, -1.6965, 0.8223, -0.5246, -4.2632, 0.7234, 1.2069, -5.0706, 1.102, -0.0168, 1.2348, -5.1412, -1.7304, -0.6159, -1.8119, 0.7, 0.0519, 0.7702, -4.7496, -1.6908, 1.2085, -0.4827, 1.2694, 0.1602, -2.6093, -0.9914, 2.1103, -1.8539, 1.2646, -1.2353, -0.222, -2.5858, -4.2186, -4.2755, -1.4863, 0.3843, -1.5596, 0.4627, 1.7456, 1.2051, -2.9067, -1.0134, -0.8922, 0.7872, -3.2346, 1.2626, -0.3596, 0.2851, 0.6186, -1.2603, -0.7991, -5.9088, 0.2738, -2.1077, -0.7953, 0.6147, 3.3647, 7.5607, 0.6276, 0.8734, -2.2542, 3.0145, -1.5526, 2.1367, -2.8135, -2.4751, -3.9924, 0.7806, -1.1543, 2.4498, 0.3911, -5.4741, -1.9321, -0.5048, 4.7015, -1.8359, 0.4701, -0.779, 0.8778, 1.4135, -2.1447, 0.4465, -0.6169, 0.7753, 0.1262, 2.0619, 2.2352, -3.1221, 1.1591, 1.1771, 0.4821, 1.8231, -2.1176, -3.2362, -2.7896, 0.9339, -0.8349, -3.5395] },
    { id: 'panda', name: '滚滚', level: 7, style: 'brave', skills: ['dash', 'brace', 'feint'],
      genome: [5.0868, -0.7587, 0.9474, 1.6821, 2.1211, 1.5315, 0.843, 3.3703, -0.0113, 1.6592, 2.6814, -1.7846, 2.4279, 0.98, 0.3108, 2.9877, -0.9846, -0.4435, 1.8391, -0.9246, -1.6838, -0.2604, -4.9959, 1.1195, 1.0686, 1.4644, -2.7423, 1.5064, -0.4588, -0.0001, 1.5335, -2.2277, -1.0096, 2.6128, 0.8968, -1.8261, -1.3867, 0.5874, -0.2716, -2.2274, 2.031, -0.4327, 0.3861, -2.3033, 2.1102, 2.1643, -1.202, 2.2635, 0.8577, 0.7098, -1.0881, -1.1031, 0.5848, -2.5666, 1.8219, 1.611, -0.0985, -0.1511, 1.6967, 0.8282, 2.2513, -0.7334, -1.2616, -0.5274, 1.3936, -0.1337, 3.2323, 0.7992, -2.973, 0.4304, 0.9707, -0.1988, -0.7721, 1.4453, -0.0719, 1.6952, 0.8292, -1.9727, -1.5514, 0.3014, 1.295, 1.2086, -2.5912, -0.8022, -1.2457, 5.2681, 1.5882, -2.4588, 0.8963, -0.163, 1.407, 0.7199, -2.1892, 2.6988, -0.1174, 1.5028, -2.1063, -0.7892, -2.2383, 0.7158, -1.0045, 1.2403, -1.3889, 0.6164, 0.938, -1.0131, -1.3907, -0.8401, 2.2484, -1.41, -1.0006, 0.469, -0.6912, -1.9984, -2.0433, 0.8936, 1.7316, 1.4234, -2.515, -0.1379, -1.8306, -1.6519, -0.1167, -1.8111, 0.4322, 1.6123, -0.4992, 1.5396, -0.3172, 0.2478, 1.5092, 0.9424, -1.9188, 2.7022, -0.8687, -1.5861, -2.8954, 0.5196, -2.0245, 2.9964, 0.9665, 0.9533, 0.7445, -1.3285, 1.7344, 0.424, 1.2617, 2.9962, 0.0195, -0.694, -2.717, 0.9795, 0.9569, -1.1835, -0.5936, -1.7197, -0.071, -2.0211, 0.014, -0.6307, 4.7338, -1.6114, -1.3091, 2.4319, -1.3156, -1.6841, 1.6908, -0.1136, 0.3749, -0.3714, 1.305, 2.3422, 0.4722, -0.4004, -2.2033, 0.1461, 3.371, -0.607, 1.6852, -2.5947, -1.2965, -2.3606, -1.7458, 0.6729, -0.4382, -0.6074, -0.3327, -2.2817, 2.0068, -0.6833, -0.9045, 1.2383, 2.4114, -2.2165, -0.2374] },
    { id: 'phoenix', name: '小凤凰', level: 8, style: 'steady', skills: ['dash', 'brace', 'feint'],
      genome: [0.3923, -1.0406, -1.6242, 0.6612, -3.2391, 0.7077, 0.8701, -0.6434, -2.6391, -2.135, 2.1553, -1.6934, 1.0409, -0.0326, -1.3563, 1.1779, -2.597, -0.025, -1.8141, 0.2127, -0.1418, 1.1074, -1.1902, 0.3164, 1.4245, 1.7744, 1.0731, 0.4916, -1.0963, -1.052, 0.4998, -0.7912, -0.7597, 1.4871, -0.2802, -0.3455, 0.7302, 0.8305, -1.3688, 0.5784, -1.5857, -0.4975, 0.4366, 0.2969, 0.9443, 1.4188, 0.6552, 2.1484, 0.9968, -1.491, -2.8281, -2.6682, 1.1705, 1.6623, 0.4602, -0.0582, 1.6412, -1.2459, -1.368, 0.6633, 0.3675, 1.4033, -0.6357, -0.7722, -1.6674, 3.5275, -0.6874, -1.134, -0.3474, -1.116, 1.0783, 0.3158, -0.9885, -0.0994, 1.3272, 0.4345, 0.276, -0.4087, -0.4393, 1.3261, -2.7844, 0.3767, 0.5966, 5.9668, 1.7392, 2.2649, -1.4013, 0.0773, 0.6497, 0.0844, 0.9213, 0.3065, -0.5871, 2.1451, -0.9655, 0.2762, 0.2515, -0.3226, 0.4641, 0.0058, -2.4134, 0.167, 0.8391, -0.0688, 0.2133, 0.207, 0.6544, -0.4469, 1.9611, 2.4736, -0.735, 0.2677, 0.5932, 2.5596, -0.0992, -0.1029, -1.525, 0.5287, 0.9228, -0.6986, 0.9822, 0.7354, -1.2676, -1.4785, 0.7111, 1.0987, 1.1951, 2.9679, -0.4188, 0.1714, 2.341, 0.196, 0.1301, -0.9109, -0.9315, -1.0377, -1.5034, 0.8232, -0.0167, 1.0884, 1.2611, 1.3354, -0.1391, -1.189, -0.8705, -0.3021, 0.5351, 1.6062, 1.338, 1.72, -0.001, 0.4242, -0.8817, 0.0405, 0.2888, -0.4862, -0.6326, -0.5621, -0.5615, -0.3757, -0.4005, -0.2735, 0.1422, 1.3383, 0.3637, -0.3971, -0.6466, -1.3983, 0.6174, -0.609, 0.5426, 1.3567, -1.1804, -1.7616, 0.6412, -0.2816, 0.8076, 0.1449, 0.4668, -1.7507, -0.4605, -0.0059, 1.1401, -0.1705, -1.2866, 0.9849, 1.2603, 0.6961, -0.6993, 1.1285, -0.8972, -1.2103, -0.313, 2.6896, 1.4285] }
  ];
  var rivals = [];
  function buildRivals() {
    rivals.length = 0;
    for (var i = 0; i < RIVAL_DATA.length; i++) {
      var d = RIVAL_DATA[i];
      rivals.push({ id: d.id, name: d.name, level: d.level, style: d.style,
        fighter: { kind: 'net', genome: d.genome.slice(), skills: d.skills.slice() } });
    }
  }
  buildRivals();

  return {
    VERSION: VERSION, TICK_HZ: TICK_HZ, MAX_TICKS: MAX_TICKS, RING_R: RING_R, PET_R: PET_R,
    rng: rng, hash: hash, SKILLS: SKILLS, STYLES: STYLES, BOTS: BOTS, GENOME_LEN: GENOME_LEN,
    newGenome: newGenome, genomeHash: genomeHash,
    newMatch: newMatch, step: step, runMatch: runMatch, verify: verify, digest: digestOf,
    newTrainer: newTrainer, trainStep: trainStep, level: level, rivals: rivals,
    parsePrompt: parsePrompt, PROMPT_EXAMPLES: PROMPT_EXAMPLES, GOAL_KEYS: GOAL_KEYS, GOAL_NAMES: GOAL_NAMES,
    // extras (documented in SPEC "Deviations / additions")
    NET: { inputs: NI, hidden: NH, outputs: NO },
    _internal: { subSeed: subSeed, gauss: gauss, perceive: perceive, netForward: netForward, matchScore: matchScore,
      playHeadless: playHeadless, levelCache: levelCache, RIVAL_DATA: RIVAL_DATA, buildRivals: buildRivals }
  };
});
// SIM_READY
