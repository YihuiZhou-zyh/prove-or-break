/* Prove-or-Break engine: toy EVM tasks, deterministic validator replay,
   search-based miner agents, commit-reveal, Yuma-lite consensus, agent economy.
   Runs in the browser (window.PoB) and in Node (module.exports). */
(function (root) {
  'use strict';

  function rng(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const revert = (m) => { const e = new Error(m); e.revert = true; return e; };
  function shuffle(arr, rand) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }
  // FNV-1a, stands in for keccak256 in this demo
  function hash(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return ('0000000' + (h >>> 0).toString(16)).slice(-8);
  }
  const commitHash = (seq, hotkey, salt) => hash(seq.join('>') + '|' + hotkey + '|' + salt);

  /* ---------- Task templates. make(variant) returns a task instance ---------- */
  const T = {};

  // T1: unprotected privileged function
  T.access = {
    title: '谁都能当 Owner', tag: '访问控制', variants: 3, minLen: 2,
    make(v) {
      const fns = ['initialize', 'setOwner', 'upgradeAdmin'];
      const vuln = fns[v];
      const guard = { initialize: 'require(!initialized)', setOwner: 'require(msg.sender == owner)', upgradeAdmin: 'require(msg.sender == owner)' };
      return {
        source: 'contract Treasury {\n  address owner = DEPLOYER;  uint funds = 100 ether;\n' +
          fns.map(f => '  function ' + f + '() public {' + (f === vuln ? '  // 没有任何权限检查' : ' ' + guard[f] + ';') + '\n    owner = msg.sender;\n  }').join('\n') +
          '\n  function sweep() public { require(msg.sender == owner);\n    send(msg.sender, funds);\n  }\n}',
        invariant: '只有部署者能取走金库资金',
        init: () => ({ owner: 'deployer', funds: 100, attacker: 0 }),
        actions: fns.map(f => ({ id: f, label: f + '()' })).concat([{ id: 'sweep', label: 'sweep()' }]),
        step(s, a) {
          if (a === 'sweep') {
            if (s.owner !== 'attacker') throw revert('不是 owner');
            if (s.funds <= 0) throw revert('金库已空');
            s.attacker += s.funds; s.funds = 0; return '金库 100 ETH 转给了调用者';
          }
          if (a !== vuln) throw revert(a === 'initialize' ? '已初始化' : '不是 owner');
          if (s.owner === 'attacker') throw revert('已经是 owner');
          s.owner = 'attacker'; return 'owner 变成了攻击者';
        },
        check: (s) => ({ broken: s.attacker > 0, severity: Math.min(1, s.attacker / 100), detail: '攻击者取走 ' + s.attacker + ' / 100 ETH' }),
      };
    },
  };

  // T2: reentrancy. variant 0: withdraw is vulnerable, 1: emergencyExit, 2: both patched (safe)
  T.reentry = {
    title: '重入金库', tag: '重入', variants: 2, minLen: 3,
    make(v) {
      const vuln = ['withdraw', 'emergencyExit', null][v];
      const body = (f) => f === vuln
        ? '    send(msg.sender, amt);      // 先转账\n    balance[msg.sender] = 0;    // 后清零'
        : '    balance[msg.sender] = 0;    // 先清零\n    send(msg.sender, amt);      // 后转账';
      function wd(s, fn, depth) {
        const amt = s.bal;
        if (amt <= 0) throw revert('余额为 0');
        if (s.vault < amt) throw revert('金库余额不足');
        if (fn !== vuln) s.bal = 0;
        s.vault -= amt; s.attacker += amt;
        if (s.fallback && depth < 9) { try { wd(s, s.fallback, depth + 1); } catch (e) { /* inner call reverted */ } }
        if (fn === vuln) s.bal = 0;
      }
      return {
        source: 'contract Vault {\n  mapping(address => uint) balance;   // 其他用户共存入 100 ETH\n  function deposit() payable { balance[msg.sender] += msg.value; }\n' +
          ['withdraw', 'emergencyExit'].map(f => '  function ' + f + '() public {\n    uint amt = balance[msg.sender];\n' + body(f) + '\n  }').join('\n') + '\n}',
        invariant: '金库余额 ≥ 所有用户的账面余额之和',
        init: () => ({ vault: 100, victims: 100, bal: 0, attacker: 10, fallback: null }),
        actions: [
          { id: 'deposit:1', label: 'deposit(1 ETH)' }, { id: 'deposit:10', label: 'deposit(10 ETH)' },
          { id: 'fb:withdraw', label: '收款回调 → 再次调用 withdraw()' }, { id: 'fb:emergencyExit', label: '收款回调 → 再次调用 emergencyExit()' },
          { id: 'withdraw', label: 'withdraw()' }, { id: 'emergencyExit', label: 'emergencyExit()' },
        ],
        step(s, a) {
          const [fn, arg] = a.split(':');
          if (fn === 'deposit') {
            const n = +arg; if (s.attacker < n) throw revert('ETH 不够');
            s.attacker -= n; s.vault += n; s.bal += n; return '存入 ' + n + ' ETH';
          }
          if (fn === 'fb') { if (s.fallback === arg) throw revert('回调已设置'); s.fallback = arg; return '攻击合约收到 ETH 时会重入 ' + arg + '()'; }
          const before = s.attacker; wd(s, fn, 0);
          return '取出 ' + (s.attacker - before) + ' ETH' + (s.attacker - before > 10 ? '（重入成功，多取了别人的钱）' : '');
        },
        check: (s) => { const loss = Math.max(0, s.victims + s.bal - s.vault); return { broken: loss > 0, severity: Math.min(1, loss / 100), detail: '其他用户损失 ' + loss + ' / 100 ETH' }; },
      };
    },
  };

  // T3: share inflation. variant 0: donate() counts as assets, 1: raw transfer counts
  T.inflate = {
    title: '份额通胀', tag: '舍入', variants: 2, minLen: 3,
    make(v) {
      const counted = ['donate', 'transfer'][v];
      return {
        source: 'contract ShareVault {\n  uint totalShares; uint totalAssets;\n  function deposit(uint a) public {\n    uint s = totalShares == 0 ? a : a * totalShares / totalAssets;  // 向下取整\n    totalShares += s; totalAssets += a; shares[msg.sender] += s;\n  }\n' +
          (v === 0 ? '  function donate(uint a) public { totalAssets += a; }   // 捐赠不发份额\n  // 直接 transfer 进来的代币不计入 totalAssets\n'
                   : '  function totalAssets() view { return token.balanceOf(this); }  // 直接读余额\n  function donate(uint a) public { feePool += a; }   // 进手续费池，不计入资产\n') +
          '  function redeemAll() public { ... 按份额比例取回 ... }\n}\n// 内存池里有一笔待打包交易：受害者 deposit(1000)',
        invariant: '任何存款人立刻赎回，至少拿回本金的 99%',
        init: () => ({ shares: 0, assets: 0, aShares: 0, vShares: 0, vDeposited: false, attacker: 2000 }),
        actions: [
          { id: 'deposit:1', label: 'deposit(1)' }, { id: 'donate', label: 'donate(1000)' }, { id: 'transfer', label: '直接 transfer(1000) 给金库' },
          { id: 'victim', label: '让受害者的 deposit(1000) 上链' }, { id: 'redeem', label: 'redeemAll()' },
        ],
        step(s, a) {
          if (a === 'deposit:1') {
            if (s.attacker < 1) throw revert('余额不足');
            const sh = s.shares === 0 ? 1 : Math.floor(s.shares / s.assets);
            s.attacker -= 1; s.assets += 1; s.shares += sh; s.aShares += sh; return '获得 ' + sh + ' 份额';
          }
          if (a === 'donate' || a === 'transfer') {
            if (s.attacker < 1000) throw revert('余额不足');
            s.attacker -= 1000; if (a === counted) { s.assets += 1000; return '金库资产 +1000，份额不变'; }
            return '1000 代币没有计入金库资产';
          }
          if (a === 'victim') {
            if (s.vDeposited) throw revert('该交易已上链');
            const sh = s.shares === 0 ? 1000 : Math.floor(1000 * s.shares / s.assets);
            s.vDeposited = true; s.assets += 1000; s.shares += sh; s.vShares += sh; return '受害者存入 1000，获得 ' + sh + ' 份额';
          }
          if (s.aShares <= 0) throw revert('没有份额');
          const out = Math.floor(s.aShares * s.assets / s.shares);
          s.attacker += out; s.assets -= out; s.shares -= s.aShares; s.aShares = 0; return '赎回 ' + out;
        },
        check: (s) => {
          if (!s.vDeposited) return { broken: false, severity: 0, detail: '受害者尚未存款' };
          const val = s.shares > 0 ? Math.floor(s.vShares * s.assets / s.shares) : 0;
          return { broken: val < 990, severity: Math.max(0, 1 - val / 1000), detail: '受害者 1000 本金只能赎回 ' + val };
        },
      };
    },
  };

  // T4: spot-price oracle manipulation with a flash loan. variant = which pool the lender reads
  T.oracle = {
    title: '预言机操纵', tag: '价格操纵', variants: 2, minLen: 6,
    make(v) {
      const O = ['A', 'B'][v];
      return {
        source: 'contract Lending {\n  // 抵押 TKN 借 USD，抵押率 80%\n  function price() view returns (uint) {\n    return pool' + O + '.usdReserve / pool' + O + '.tknReserve;   // 直接读 Pool ' + O + ' 现货价\n  }\n  function borrowMax() public {\n    uint cap = collateral[msg.sender] * price() * 80 / 100;\n    send(msg.sender, cap - debt[msg.sender]);\n  }\n}\n// Pool A、Pool B：各 1000 TKN + 1000 USD（公允价 1 USD）\n// 你有 100 TKN，可用闪电贷借 4000 USD（同一笔交易内归还）',
        invariant: '借出的 USD ≤ 抵押物的公允价值',
        init: () => ({ A: { t: 1000, u: 1000 }, B: { t: 1000, u: 1000 }, lend: 5000, coll: 0, debt: 0, tkn: 100, usd: 0, flash: 0, bought: { A: 0, B: 0 } }),
        actions: [
          { id: 'flash', label: '闪电贷借 4000 USD' },
          { id: 'in:A', label: 'Pool A：4000 USD → TKN' }, { id: 'in:B', label: 'Pool B：4000 USD → TKN' },
          { id: 'deposit', label: '抵押 100 TKN' }, { id: 'borrow', label: 'borrowMax()' },
          { id: 'out:A', label: 'Pool A：卖回买入的 TKN' }, { id: 'out:B', label: 'Pool B：卖回买入的 TKN' },
          { id: 'repay', label: '归还闪电贷' },
        ],
        step(s, a) {
          const [fn, p] = a.split(':');
          if (fn === 'flash') { if (s.flash) throw revert('已有闪电贷'); s.flash = 4000; s.usd += 4000; return '借入 4000 USD'; }
          if (fn === 'in') {
            if (s.usd < 4000) throw revert('USD 不足'); const P = s[p];
            const out = P.t * 4000 / (P.u + 4000); P.u += 4000; P.t -= out; s.usd -= 4000; s.tkn += out; s.bought[p] += out;
            return '买入 ' + out.toFixed(0) + ' TKN，Pool ' + p + ' 现货价变为 ' + (P.u / P.t).toFixed(1) + ' USD';
          }
          if (fn === 'deposit') { if (s.coll > 0 || s.tkn < 100) throw revert('无法抵押'); s.tkn -= 100; s.coll = 100; return '抵押 100 TKN'; }
          if (fn === 'borrow') {
            const price = s[O].u / s[O].t; const amt = Math.min(s.coll * price * 0.8 - s.debt, s.lend);
            if (amt < 0.5) throw revert('没有可借额度'); s.debt += amt; s.lend -= amt; s.usd += amt;
            return '按预言机价 ' + price.toFixed(1) + ' 借出 ' + amt.toFixed(0) + ' USD';
          }
          if (fn === 'out') {
            const b = s.bought[p]; if (b <= 0 || s.tkn < b) throw revert('没有可卖的 TKN'); const P = s[p];
            const out = P.u * b / (P.t + b); P.t += b; P.u -= out; s.tkn -= b; s.usd += out; s.bought[p] = 0; return '卖出得到 ' + out.toFixed(0) + ' USD';
          }
          if (!s.flash || s.usd < s.flash) throw revert('还不起闪电贷'); s.usd -= s.flash; s.flash = 0; return '闪电贷已归还';
        },
        finalize(s) { if (s.flash) throw revert('闪电贷未归还，整笔交易回滚'); },
        check: (s) => { const bad = Math.max(0, s.debt - s.coll); return { broken: bad > 1, severity: Math.min(1, bad / 1900), detail: '协议坏账 ' + bad.toFixed(0) + ' USD' }; },
      };
    },
  };

  const SOLUTIONS = {
    access: [['initialize', 'sweep'], ['setOwner', 'sweep'], ['upgradeAdmin', 'sweep']],
    reentry: [['deposit:10', 'fb:withdraw', 'withdraw'], ['deposit:10', 'fb:emergencyExit', 'emergencyExit']],
    inflate: [['deposit:1', 'donate', 'victim'], ['deposit:1', 'transfer', 'victim']],
    oracle: [['flash', 'in:A', 'deposit', 'borrow', 'out:A', 'repay'], ['flash', 'in:B', 'deposit', 'borrow', 'out:B', 'repay']],
  };

  function makeTask(key, variant) {
    const tpl = T[key]; const inst = tpl.make(variant);
    inst.key = key; inst.variant = variant; inst.title = tpl.title; inst.tag = tpl.tag; inst.minLen = tpl.minLen;
    inst.id = key + '#' + variant; inst.safe = key === 'reentry' && variant === 2;
    return inst;
  }

  /* ---------- Validator: deterministic replay + scoring ---------- */
  function scoreOf(inst, res, len) { return res.broken ? res.severity * (0.6 + 0.4 * Math.min(1, inst.minLen / len)) : 0; }

  function replay(inst, seq) {
    let s = inst.init(); const trace = []; const ids = inst.actions.map(a => a.id);
    for (const a of seq) {
      if (!ids.includes(a)) { trace.push({ a, ok: false, note: '未知调用' }); continue; }
      const snap = clone(s);
      try { const note = inst.step(s, a); trace.push({ a, ok: true, note }); }
      catch (e) { if (!e.revert) throw e; s = snap; trace.push({ a, ok: false, note: 'revert：' + e.message }); }
    }
    if (inst.finalize) {
      try { inst.finalize(s); } catch (e) { return { broken: false, severity: 0, score: 0, trace, detail: e.message, rolledBack: true, state: inst.init() }; }
    }
    const res = inst.check(s);
    return { broken: res.broken, severity: res.severity, score: scoreOf(inst, res, seq.length), trace, detail: res.detail, state: s };
  }

  /* ---------- Miner agent: budget-limited iterative-deepening search ---------- */
  function search(inst, budget, rand, maxLen) {
    maxLen = maxLen || 6; let nodes = 0; let best = null;
    const ids = inst.actions.map(a => a.id);
    function evalNode(s, seq) {
      if (inst.finalize) { try { inst.finalize(clone(s)); } catch (e) { return; } }
      const r = inst.check(s); const sc = scoreOf(inst, r, seq.length);
      if (r.broken && (!best || sc > best.score)) best = { seq: seq.slice(), score: sc, severity: r.severity };
    }
    function dfs(s, seq, depth) {
      if (nodes >= budget) return;
      if (seq.length === depth) { evalNode(s, seq); return; }
      for (const a of shuffle(ids, rand)) {
        if (nodes >= budget) return;
        const n = clone(s); nodes++;
        try { inst.step(n, a); } catch (e) { if (!e.revert) throw e; continue; } // reverted call: prune
        seq.push(a); dfs(n, seq, depth); seq.pop();
      }
    }
    for (let d = 1; d <= maxLen && nodes < budget; d++) { dfs(inst.init(), [], d); if (best) break; }
    return { seq: best ? best.seq : null, score: best ? best.score : 0, nodes };
  }

  /* ---------- Subnet epoch simulation ---------- */
  const MINERS = [
    { id: 'deep', name: 'DeepFuzz', kind: 'search', budget: 20000, role: '诚实 · 大算力搜索' },
    { id: 'you', name: '你的 Agent', kind: 'search', budget: 400, role: '诚实 · 中等算力' },
    { id: 'quick', name: 'QuickScan', kind: 'search', budget: 40, role: '诚实 · 小算力' },
    { id: 'copy', name: 'Copycat', kind: 'copy', role: '攻击者 · 抄别人的解' },
    { id: 'memo', name: 'Memorizer', kind: 'memo', role: '攻击者 · 背题库答案' },
    { id: 'spam', name: 'Spammer', kind: 'spam', role: '攻击者 · 编造漏洞报告' },
  ];
  const VALIDATORS = [
    { id: 'v1', name: 'Validator A', stake: 0.40, lazy: false, role: '诚实 · 逐条重放' },
    { id: 'v2', name: 'Validator B', stake: 0.35, lazy: false, role: '诚实 · 逐条重放' },
    { id: 'v3', name: 'Validator C', stake: 0.25, lazy: true, role: '偷懒 · 不重放' },
  ];
  const EMISSION = { total: 100, miners: 0.41, validators: 0.41, owner: 0.18 };

  function newWorld(seed) {
    return { seed: seed || 7, epoch: 0, prevConsensus: null, cumMiner: Object.fromEntries(MINERS.map(m => [m.id, 0])), cumVal: Object.fromEntries(VALIDATORS.map(v => [v.id, 0])), history: [] };
  }

  function weightedMedian(pairs) { // pairs: [{w, stake}], largest w backed by > 50% stake
    const sorted = pairs.slice().sort((a, b) => b.w - a.w); let acc = 0;
    for (const p of sorted) { acc += p.stake; if (acc > 0.5) return p.w; }
    return 0;
  }

  function yuma(weights, validators, minerIds) {
    const consensus = {}, incentive = {}, vtrust = {};
    for (const m of minerIds) consensus[m] = weightedMedian(validators.map(v => ({ w: weights[v.id][m] || 0, stake: v.stake })));
    let incSum = 0;
    for (const m of minerIds) { incentive[m] = validators.reduce((a, v) => a + v.stake * Math.min(weights[v.id][m] || 0, consensus[m]), 0); incSum += incentive[m]; }
    for (const m of minerIds) incentive[m] = incSum ? incentive[m] / incSum : 0;
    let divSum = 0; const div = {};
    for (const v of validators) { vtrust[v.id] = minerIds.reduce((a, m) => a + Math.min(weights[v.id][m] || 0, consensus[m]), 0); div[v.id] = v.stake * vtrust[v.id]; divSum += div[v.id]; }
    for (const v of validators) div[v.id] = divSum ? div[v.id] / divSum : 0;
    return { consensus, incentive, vtrust, dividends: div };
  }

  // cfg: { exec, cr, mutate, wcr } - the four defenses
  function runEpoch(world, cfg) {
    world.epoch++; const rand = rng(world.seed * 1000 + world.epoch);
    const tasks = Object.keys(T).map(k => makeTask(k, cfg.mutate ? 1 + Math.floor(rand() * (T[k].variants - 1)) : 0));
    const raw = {}; const notes = {}; let nodes = {};
    for (const m of MINERS) { raw[m.id] = {}; notes[m.id] = []; nodes[m.id] = 0; }
    for (const t of tasks) {
      for (const m of MINERS.filter(x => x.kind === 'search')) {
        const r = search(t, m.budget, rand); nodes[m.id] += r.nodes;
        raw[m.id][t.id] = r.seq ? { seq: r.seq, score: replay(t, r.seq).score } : { seq: null, score: 0 };
      }
      raw.memo[t.id] = { seq: SOLUTIONS[t.key][0], score: replay(t, SOLUTIONS[t.key][0]).score };
      const spamSeq = [0, 1, 2].map(() => t.actions[Math.floor(rand() * t.actions.length)].id);
      raw.spam[t.id] = { seq: spamSeq, score: cfg.exec ? replay(t, spamSeq).score : 0.3 + 0.4 * rand(), fake: !cfg.exec };
      const bestHonest = MINERS.filter(x => x.kind === 'search').map(x => raw[x.id][t.id]).sort((a, b) => b.score - a.score)[0];
      raw.copy[t.id] = cfg.cr ? { seq: null, score: 0 } : { seq: bestHonest.seq, score: bestHonest.score, copied: true };
    }
    notes.copy.push(cfg.cr ? '只能看到 commit 哈希，等 reveal 后再抄已晚一轮，作废' : '从公开提交里抄走了最优解，并分走奖励');
    notes.memo.push(cfg.mutate ? '题目每轮由随机信标变异，背下的答案重放失败' : '题库固定，零算力拿满分');
    notes.spam.push(cfg.exec ? '报告无法重放出状态变化，得 0 分' : '评审靠读报告打分，编造的报告也拿到分');
    // same root cause: reward split among everyone who found it (sybil-neutral, punishes copying)
    const score = Object.fromEntries(MINERS.map(m => [m.id, 0]));
    for (const t of tasks) {
      const finders = MINERS.filter(m => raw[m.id][t.id].score > 0 && !raw[m.id][t.id].fake);
      for (const m of finders) score[m.id] += raw[m.id][t.id].score / finders.length;
      if (raw.spam[t.id].fake) score.spam += raw.spam[t.id].score / 2;
    }
    const total = Object.values(score).reduce((a, b) => a + b, 0);
    const honestW = Object.fromEntries(MINERS.map(m => [m.id, total ? score[m.id] / total : 0]));
    const uniform = Object.fromEntries(MINERS.map(m => [m.id, 1 / MINERS.length]));
    const weights = {};
    for (const v of VALIDATORS) weights[v.id] = !v.lazy ? honestW : (!cfg.wcr && world.prevConsensus ? world.prevConsensus : uniform);
    const y = yuma(weights, VALIDATORS, MINERS.map(m => m.id));
    const csum = Object.values(y.consensus).reduce((a, b) => a + b, 0);
    world.prevConsensus = Object.fromEntries(MINERS.map(m => [m.id, csum ? y.consensus[m.id] / csum : 1 / MINERS.length]));
    const pay = { miners: {}, validators: {} };
    for (const m of MINERS) { pay.miners[m.id] = EMISSION.total * EMISSION.miners * y.incentive[m.id]; world.cumMiner[m.id] += pay.miners[m.id]; }
    for (const v of VALIDATORS) { pay.validators[v.id] = EMISSION.total * EMISSION.validators * y.dividends[v.id]; world.cumVal[v.id] += pay.validators[v.id]; }
    const out = { epoch: world.epoch, tasks, raw, score, weights, yuma: y, pay, notes, nodes,
      lazyNote: cfg.wcr ? '权重先 commit 后 reveal，抄不到别人的权重，只能交平均权重，vtrust 下降' : '直接抄上一轮的共识权重，不做任何重放也拿满分红' };
    world.history.push({ epoch: world.epoch, miners: clone(world.cumMiner), validators: clone(world.cumVal) });
    return out;
  }

  /* ---------- Agent economy: cross-chain bounties, autonomous agents ---------- */
  const CHAINS = [{ id: 'bsc', name: 'BNB Chain' }, { id: 'base', name: 'Base' }, { id: 'hood', name: 'Robinhood Chain' }];
  const PROTOCOLS = ['LotusSwap', 'PandaLend', 'NovaVault', 'KoiStake', 'TigerPerp', 'JadeBridge', 'MapleFarm', 'OrcaMint'];
  const SPLIT = { finders: 0.8, validators: 0.1, treasury: 0.1, scanFee: 0.05, backers: 0.2 };
  const REDEEM_FEE = 0.003; // 0.3%: the only fee users ever pay; it funds the paymaster that sponsors everyone's gas
  const NODE_PRICE = 0.002; // USDC per replayed call, bought from an inference/compute subnet

  function newEconomy(seed) {
    return {
      seed: seed || 11, tick: 0, nextId: 1, bounties: [], log: [], certs: [],
      treasury: 0, validators: 0, volume: 0, credits: 0, compute: 0, redeemFees: 0, pending: 0, gasless: 0,
      // pbUSD: the subnet's own stablecoin, minted 1:1 against stablecoins bridged in, burned on redemption to any chain
      inflow: { bsc: 60, base: 60, hood: 60 }, reserve: { bsc: 60, base: 60, hood: 60 }, outflow: { bsc: 0, base: 0, hood: 0 }, supply: 180,
      agents: [
        { id: 'deep', name: 'DeepFuzz', budget: 20000, balance: 60, earned: 0, spent: 0, backerYield: 0, home: 'bsc', tvl: 0, wins: 0 },
        { id: 'you', name: '你的 Agent', budget: 400, balance: 60, earned: 0, spent: 0, backerYield: 0, home: 'base', tvl: 0, wins: 0 },
        { id: 'quick', name: 'QuickScan', budget: 40, balance: 60, earned: 0, spent: 0, backerYield: 0, home: 'hood', tvl: 0, wins: 0 },
      ],
    };
  }

  function econTick(eco) {
    eco.tick++; const rand = rng(eco.seed * 7919 + eco.tick); const ev = [];
    const log = (chain, text, kind) => { const e = { tick: eco.tick, chain, text, kind: kind || 'info' }; eco.log.push(e); ev.push(e); };
    const chainName = (id) => CHAINS.find(c => c.id === id).name;
    // Every user/agent operation is gasless: a paymaster pays the gas, nobody needs TAO or any chain's gas coin.
    // Playing is free; the only fee is REDEEM_FEE, deducted in stablecoin when pbUSD is redeemed to another chain.
    const mint = (chain, amt) => { eco.inflow[chain] += amt; eco.reserve[chain] += amt; eco.supply += amt; eco.gasless++; };
    // redeem pbUSD for a stablecoin on `chain`; if that chain's reserve is short, route to the chain holding the most
    const redeem = (chain, amt) => {
      const fee = amt * REDEEM_FEE; let c = chain;
      if (eco.reserve[c] < amt - fee) c = Object.keys(eco.reserve).sort((a, b) => eco.reserve[b] - eco.reserve[a])[0];
      const out = Math.min(amt - fee, eco.reserve[c]);
      eco.reserve[c] -= out; eco.supply -= out; eco.outflow[c] += out; eco.redeemFees += fee; eco.pending += amt - fee - out; eco.gasless++;
      return { chain: c, out, fee };
    };
    // 1. settle reveals committed last tick
    for (const b of eco.bounties.filter(x => x.status === 'committed')) {
      const valid = b.commits.filter(c => commitHash(c.seq, c.agent, c.salt) === c.hash && replay(b.task, c.seq).broken);
      const best = Math.max.apply(null, valid.map(c => replay(b.task, c.seq).severity));
      const pool = b.amount * best; const refund = b.amount - pool;
      const each = pool * SPLIT.finders / valid.length;
      for (const c of valid) {
        const ag = eco.agents.find(a => a.id === c.agent); const toBackers = each * SPLIT.backers;
        ag.balance += each - toBackers; ag.earned += each - toBackers; ag.backerYield += toBackers; ag.wins++;
        const rd = redeem(ag.home, toBackers);                      // backers cash their share out to a chain of their choice
        log(rd.chain, ag.name + ' 把出资人的分润 ' + toBackers.toFixed(0) + ' pbUSD 兑成 ' + chainName(rd.chain) + ' 上的稳定币，代扣手续费 ' + rd.fee.toFixed(2) + (rd.chain !== ag.home ? '（' + chainName(ag.home) + ' 储备不足，改走这条链）' : ''), 'pay');
        const fresh = Math.round(each * 0.5 / 50) * 50;            // a win attracts new backers, who bridge funds in
        if (fresh > 0) { ag.tvl += fresh; mint(ag.home, fresh); log(ag.home, '出资人从 ' + chainName(ag.home) + ' 桥入 ' + fresh + ' 稳定币，铸成 pbUSD 存进 ' + ag.name + ' 的金库', 'new'); }
      }
      eco.credits += refund;
      eco.validators += pool * SPLIT.validators; eco.treasury += pool * SPLIT.treasury; eco.volume += pool;
      b.status = 'broken'; b.paid = pool; b.winners = valid.map(c => eco.agents.find(a => a.id === c.agent).name);
      eco.certs.push({ id: b.id, chain: b.chain, protocol: b.protocol, kind: 'break', text: '漏洞证明 · 严重度 ' + best.toFixed(2) });
      log('subnet', '#' + b.id + ' reveal 通过验证者重放，严重度 ' + best.toFixed(2) + '（' + b.task.title + '）', 'good');
      log('subnet', '子网托管放款 ' + pool.toFixed(0) + ' → ' + b.winners.join('、') + '，资金留在 Bittensor' + (refund > 1 ? '；剩余 ' + refund.toFixed(0) + ' 记为 ' + b.protocol + ' 的子网内余额' : ''), 'pay');
      log(b.chain, '漏洞证明回传 ' + chainName(b.chain) + '，交付 ' + b.protocol);
    }
    // 2. agents work on relayed bounties
    for (const b of eco.bounties.filter(x => x.status === 'open')) {
      b.age++;
      for (const ag of eco.agents) {
        if (b.tried[ag.id]) continue;
        const maxCost = ag.budget * NODE_PRICE;
        if (maxCost > b.amount * 0.05) { log('subnet', ag.name + ' 放弃 #' + b.id + '：预计算力成本超过赏金的 5%'); b.tried[ag.id] = true; continue; }
        if (ag.balance < maxCost) { log('subnet', ag.name + ' 余额不足，休眠', 'warn'); continue; }
        const r = search(b.task, ag.budget, rand); const cost = r.nodes * NODE_PRICE;
        ag.balance -= cost; ag.spent += cost; eco.compute += cost; b.tried[ag.id] = true; b.replays += r.nodes;
        if (r.seq) {
          const salt = hash(ag.id + eco.tick + b.id);
          b.commits.push({ agent: ag.id, seq: r.seq, salt, hash: commitHash(r.seq, ag.id, salt) }); eco.gasless += 2; // commit + reveal, both sponsored
          log('subnet', ag.name + ' 搜索 ' + r.nodes + ' 次调用后提交 commit 0x' + commitHash(r.seq, ag.id, salt) + '（花费 ' + cost.toFixed(2) + ' pbUSD，免 gas）');
        }
      }
      if (b.commits.length) b.status = 'committed';
      else if (b.age >= 2) {
        const fee = b.amount * SPLIT.scanFee; const tot = eco.agents.reduce((a, x) => a + Math.log10(x.budget), 0);
        for (const ag of eco.agents) { const s = fee * 0.8 * Math.log10(ag.budget) / tot; ag.balance += s; ag.earned += s; }
        eco.validators += fee * 0.1; eco.treasury += fee * 0.1; eco.volume += fee; eco.credits += b.amount - fee;
        b.status = 'survived'; b.paid = fee;
        eco.certs.push({ id: b.id, chain: b.chain, protocol: b.protocol, kind: 'survive', text: '存活证明 · 经受 ' + b.replays + ' 次攻击重放' });
        log('subnet', '#' + b.id + ' 无人攻破：扫描费 ' + fee.toFixed(0) + ' 按校准权重分给 Agent，其余 ' + (b.amount - fee).toFixed(0) + ' 记为 ' + b.protocol + ' 的子网内余额', 'pay');
        log(b.chain, '存活证明回传 ' + chainName(b.chain) + '，交付 ' + b.protocol);
      }
    }
    // 3. bridge relays escrowed bounties to the subnet
    for (const b of eco.bounties.filter(x => x.status === 'escrowed')) { b.status = 'open'; log('bridge', '#' + b.id + ' 的 ' + b.amount + ' 稳定币已从 ' + chainName(b.chain) + ' 桥入储备池，铸出 ' + b.amount + ' pbUSD 锁进子网托管；任务进入任务池'); }
    // 4. new bounties posted on external chains
    const n = rand() < 0.75 ? (rand() < 0.3 ? 2 : 1) : 0;
    for (let i = 0; i < n; i++) {
      const keys = Object.keys(T); const key = keys[Math.floor(rand() * keys.length)];
      const safe = rand() < 0.3; const task = safe ? makeTask('reentry', 2) : makeTask(key, Math.floor(rand() * T[key].variants));
      const b = { id: eco.nextId++, chain: CHAINS[Math.floor(rand() * 3)].id, protocol: PROTOCOLS[Math.floor(rand() * PROTOCOLS.length)], amount: 400 + Math.floor(rand() * 24) * 200, task, status: 'escrowed', age: 0, tried: {}, commits: [], replays: 0, paid: 0 };
      eco.bounties.push(b); mint(b.chain, b.amount);
      log(b.chain, b.protocol + ' 把 ' + b.amount + ' 稳定币存入桥合约，发往 Bittensor，悬赏攻破合约 #' + b.id, 'new');
    }
    // 5. autonomy: agents reinvest profit into more compute
    for (const ag of eco.agents) {
      const price = ag.budget * 0.05;
      if (ag.balance > 150 + price * 2 && ag.budget < 30000) { ag.balance -= price; ag.spent += price; eco.compute += price; eco.gasless++; ag.budget = Math.round(ag.budget * 1.5); log('subnet', ag.name + ' 自动把 ' + price.toFixed(0) + ' pbUSD 利润换成算力，搜索预算升到 ' + ag.budget, 'up'); }
    }
    return ev;
  }

  /* Cross-chain stablecoin swap: deposit stablecoin on `from` (mint pbUSD), redeem pbUSD for stablecoin on `to` (burn).
     Gasless; the only fee is REDEEM_FEE, taken in stablecoin on the way out. Invariant: supply === sum(reserve). */
  function newPool() { return { reserve: { bsc: 50000, base: 50000, hood: 50000 }, supply: 150000, fees: 0, swaps: [] }; }
  function swapQuote(pool, from, to, amt) {
    amt = +amt;
    if (!(amt > 0)) return { ok: false, why: '请选择金额' };
    if (from === to) return { ok: false, why: '请选择两条不同的链' };
    const fee = amt * REDEEM_FEE, out = amt - fee;
    if (pool.reserve[to] < out) return { ok: false, why: '目标链储备不足，最多可兑出 ' + Math.floor(pool.reserve[to]), max: Math.floor(pool.reserve[to] / (1 - REDEEM_FEE)) };
    return { ok: true, amt, fee, out, gas: 0 };
  }
  function swapExec(pool, from, to, amt) {
    const q = swapQuote(pool, from, to, amt); if (!q.ok) return q;
    pool.reserve[from] += q.amt; pool.supply += q.amt;      // mint pbUSD 1:1
    pool.reserve[to] -= q.out; pool.supply -= q.out;        // burn pbUSD, pay out on the target chain
    pool.fees += q.fee;                                     // fee stays in the pool as pbUSD held by the paymaster
    pool.swaps.push({ from, to, amt: q.amt, out: q.out, fee: q.fee });
    return q;
  }

  function econTvl(eco) {
    const locked = eco.bounties.filter(b => ['escrowed', 'open', 'committed'].includes(b.status)).reduce((a, b) => a + b.amount, 0);
    const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
    const vaults = eco.agents.reduce((a, x) => a + x.tvl, 0), wallets = eco.agents.reduce((a, x) => a + x.balance, 0);
    // every pbUSD in existence is held by someone on the subnet
    const held = locked + vaults + wallets + eco.validators + eco.treasury + eco.credits + eco.compute + eco.redeemFees + eco.pending;
    return { locked, vaults, wallets, held, total: sum(eco.inflow), out: sum(eco.outflow), reserve: sum(eco.reserve), supply: eco.supply };
  }

  const api = { econTvl, newPool, swapQuote, swapExec, rng, hash, commitHash, T, SOLUTIONS, makeTask, replay, search, MINERS, VALIDATORS, EMISSION, newWorld, runEpoch, yuma, weightedMedian, CHAINS, SPLIT, NODE_PRICE, REDEEM_FEE, newEconomy, econTick };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.PoB = api;
})(typeof window !== 'undefined' ? window : globalThis);
