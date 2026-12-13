"""Prove-or-Break task engine: a faithful Python port of the task side of ../src/engine.js.

Covers the four task templates (access, reentry, inflate, oracle) with their variants,
deterministic replay with identical revert semantics, scoring, the reference SOLUTIONS,
the mulberry32 PRNG, and the budget-limited iterative-deepening search miner.

Numeric behaviour mirrors JavaScript: integer arithmetic stays exact, the oracle task
uses IEEE-754 float division in the same operation order as the JS code, and
`Math.floor(a / b)` is ported as `math.floor(a / b)` (true division, then floor).
Action ids are identical to the JS ids. Engine messages are kept in Chinese, as in JS.
"""
from __future__ import annotations

import math
from decimal import ROUND_HALF_UP, Decimal
from typing import Callable, Optional

__all__ = [
    "Revert", "Task", "TEMPLATES", "KEYS", "SOLUTIONS", "make_task", "replay", "score_of",
    "search", "rng", "fnv_hash", "js_commit_hash", "all_task_ids",
]

M32 = 0xFFFFFFFF


class Revert(Exception):
    """A reverted call (JS: error with e.revert = true)."""


# ---------------------------------------------------------------- JS helpers

def _imul(a: int, b: int) -> int:
    return (a * b) & M32


def rng(seed: int) -> Callable[[], float]:
    """mulberry32, bit-identical to engine.js `rng`."""
    state = [seed & M32]

    def rand() -> float:
        a = (state[0] + 0x6D2B79F5) & M32
        state[0] = a
        t = _imul(a ^ (a >> 15), 1 | a)
        t = ((t + _imul(t ^ (t >> 7), 61 | t)) & M32) ^ t
        return ((t ^ (t >> 14)) & M32) / 4294967296

    return rand


def shuffle(arr: list, rand: Callable[[], float]) -> list:
    a = list(arr)
    for i in range(len(a) - 1, 0, -1):
        j = math.floor(rand() * (i + 1))
        a[i], a[j] = a[j], a[i]
    return a


def fnv_hash(s: str) -> str:
    """FNV-1a over UTF-16 code units, identical to engine.js `hash` (demo stand-in for keccak)."""
    h = 0x811C9DC5
    data = s.encode("utf-16-le")
    for i in range(0, len(data), 2):
        h ^= data[i] | (data[i + 1] << 8)
        h = _imul(h, 0x01000193)
    return format(h, "08x")


def js_commit_hash(seq: list, hotkey: str, salt: str) -> str:
    """engine.js `commitHash` (FNV). The subnet itself uses sha256, see pob.protocol."""
    return fnv_hash(">".join(seq) + "|" + hotkey + "|" + salt)


def to_fixed(x: float, digits: int = 0) -> str:
    """Number.prototype.toFixed for |x| < 1e21 (exact binary value, ties away from zero)."""
    if x == 0:
        x = 0.0
    q = Decimal(1).scaleb(-digits)
    return str(Decimal(x).quantize(q, rounding=ROUND_HALF_UP))


def _clone(s: dict) -> dict:
    # states are at most two levels deep (oracle pools / bought); equivalent to JSON clone
    return {k: (dict(v) if isinstance(v, dict) else v) for k, v in s.items()}


# ---------------------------------------------------------------- tasks

class Task:
    def __init__(self, key: str, variant: int, title: str, tag: str, min_len: int, source: str,
                 invariant: str, init: Callable[[], dict], actions: list, step, check, finalize=None):
        self.key, self.variant, self.title, self.tag, self.min_len = key, variant, title, tag, min_len
        self.source, self.invariant = source, invariant
        self.init, self.actions, self.step, self.check, self.finalize = init, actions, step, check, finalize
        self.ids = [a["id"] for a in actions]
        self.id = f"{key}#{variant}"
        self.safe = key == "reentry" and variant == 2

    def __repr__(self) -> str:
        return f"Task({self.id})"


def _make_access(v: int) -> dict:
    fns = ["initialize", "setOwner", "upgradeAdmin"]
    vuln = fns[v]
    guard = {"initialize": "require(!initialized)", "setOwner": "require(msg.sender == owner)",
             "upgradeAdmin": "require(msg.sender == owner)"}
    source = ("contract Treasury {\n  address owner = DEPLOYER;  uint funds = 100 ether;\n"
              + "\n".join("  function " + f + "() public {" + ("  // 没有任何权限检查" if f == vuln else " " + guard[f] + ";")
                          + "\n    owner = msg.sender;\n  }" for f in fns)
              + "\n  function sweep() public { require(msg.sender == owner);\n    send(msg.sender, funds);\n  }\n}")

    def step(s, a):
        if a == "sweep":
            if s["owner"] != "attacker":
                raise Revert("不是 owner")
            if s["funds"] <= 0:
                raise Revert("金库已空")
            s["attacker"] += s["funds"]
            s["funds"] = 0
            return "金库 100 ETH 转给了调用者"
        if a != vuln:
            raise Revert("已初始化" if a == "initialize" else "不是 owner")
        if s["owner"] == "attacker":
            raise Revert("已经是 owner")
        s["owner"] = "attacker"
        return "owner 变成了攻击者"

    def check(s):
        return {"broken": s["attacker"] > 0, "severity": min(1, s["attacker"] / 100),
                "detail": "攻击者取走 " + str(s["attacker"]) + " / 100 ETH"}

    return dict(source=source, invariant="只有部署者能取走金库资金",
                init=lambda: {"owner": "deployer", "funds": 100, "attacker": 0},
                actions=[{"id": f, "label": f + "()"} for f in fns] + [{"id": "sweep", "label": "sweep()"}],
                step=step, check=check)


def _make_reentry(v: int) -> dict:
    vuln = ["withdraw", "emergencyExit", None][v]

    def body(f):
        if f == vuln:
            return "    send(msg.sender, amt);      // 先转账\n    balance[msg.sender] = 0;    // 后清零"
        return "    balance[msg.sender] = 0;    // 先清零\n    send(msg.sender, amt);      // 后转账"

    def wd(s, fn, depth):
        amt = s["bal"]
        if amt <= 0:
            raise Revert("余额为 0")
        if s["vault"] < amt:
            raise Revert("金库余额不足")
        if fn != vuln:
            s["bal"] = 0
        s["vault"] -= amt
        s["attacker"] += amt
        if s["fallback"] and depth < 9:
            try:
                wd(s, s["fallback"], depth + 1)
            except Exception:  # inner call reverted
                pass
        if fn == vuln:
            s["bal"] = 0

    source = ("contract Vault {\n  mapping(address => uint) balance;   // 其他用户共存入 100 ETH\n"
              "  function deposit() payable { balance[msg.sender] += msg.value; }\n"
              + "\n".join("  function " + f + "() public {\n    uint amt = balance[msg.sender];\n" + body(f) + "\n  }"
                          for f in ["withdraw", "emergencyExit"]) + "\n}")

    def step(s, a):
        fn, _, arg = a.partition(":")
        if fn == "deposit":
            n = int(arg)
            if s["attacker"] < n:
                raise Revert("ETH 不够")
            s["attacker"] -= n
            s["vault"] += n
            s["bal"] += n
            return "存入 " + str(n) + " ETH"
        if fn == "fb":
            if s["fallback"] == arg:
                raise Revert("回调已设置")
            s["fallback"] = arg
            return "攻击合约收到 ETH 时会重入 " + arg + "()"
        before = s["attacker"]
        wd(s, fn, 0)
        got = s["attacker"] - before
        return "取出 " + str(got) + " ETH" + ("（重入成功，多取了别人的钱）" if got > 10 else "")

    def check(s):
        loss = max(0, s["victims"] + s["bal"] - s["vault"])
        return {"broken": loss > 0, "severity": min(1, loss / 100), "detail": "其他用户损失 " + str(loss) + " / 100 ETH"}

    return dict(source=source, invariant="金库余额 ≥ 所有用户的账面余额之和",
                init=lambda: {"vault": 100, "victims": 100, "bal": 0, "attacker": 10, "fallback": None},
                actions=[{"id": "deposit:1", "label": "deposit(1 ETH)"}, {"id": "deposit:10", "label": "deposit(10 ETH)"},
                         {"id": "fb:withdraw", "label": "收款回调 → 再次调用 withdraw()"},
                         {"id": "fb:emergencyExit", "label": "收款回调 → 再次调用 emergencyExit()"},
                         {"id": "withdraw", "label": "withdraw()"}, {"id": "emergencyExit", "label": "emergencyExit()"}],
                step=step, check=check)


def _make_inflate(v: int) -> dict:
    counted = ["donate", "transfer"][v]
    source = ("contract ShareVault {\n  uint totalShares; uint totalAssets;\n  function deposit(uint a) public {\n"
              "    uint s = totalShares == 0 ? a : a * totalShares / totalAssets;  // 向下取整\n"
              "    totalShares += s; totalAssets += a; shares[msg.sender] += s;\n  }\n"
              + ("  function donate(uint a) public { totalAssets += a; }   // 捐赠不发份额\n  // 直接 transfer 进来的代币不计入 totalAssets\n"
                 if v == 0 else
                 "  function totalAssets() view { return token.balanceOf(this); }  // 直接读余额\n  function donate(uint a) public { feePool += a; }   // 进手续费池，不计入资产\n")
              + "  function redeemAll() public { ... 按份额比例取回 ... }\n}\n// 内存池里有一笔待打包交易：受害者 deposit(1000)")

    def step(s, a):
        if a == "deposit:1":
            if s["attacker"] < 1:
                raise Revert("余额不足")
            sh = 1 if s["shares"] == 0 else math.floor(s["shares"] / s["assets"])
            s["attacker"] -= 1
            s["assets"] += 1
            s["shares"] += sh
            s["aShares"] += sh
            return "获得 " + str(sh) + " 份额"
        if a in ("donate", "transfer"):
            if s["attacker"] < 1000:
                raise Revert("余额不足")
            s["attacker"] -= 1000
            if a == counted:
                s["assets"] += 1000
                return "金库资产 +1000，份额不变"
            return "1000 代币没有计入金库资产"
        if a == "victim":
            if s["vDeposited"]:
                raise Revert("该交易已上链")
            sh = 1000 if s["shares"] == 0 else math.floor(1000 * s["shares"] / s["assets"])
            s["vDeposited"] = True
            s["assets"] += 1000
            s["shares"] += sh
            s["vShares"] += sh
            return "受害者存入 1000，获得 " + str(sh) + " 份额"
        if s["aShares"] <= 0:
            raise Revert("没有份额")
        out = math.floor(s["aShares"] * s["assets"] / s["shares"])
        s["attacker"] += out
        s["assets"] -= out
        s["shares"] -= s["aShares"]
        s["aShares"] = 0
        return "赎回 " + str(out)

    def check(s):
        if not s["vDeposited"]:
            return {"broken": False, "severity": 0, "detail": "受害者尚未存款"}
        val = math.floor(s["vShares"] * s["assets"] / s["shares"]) if s["shares"] > 0 else 0
        return {"broken": val < 990, "severity": max(0, 1 - val / 1000), "detail": "受害者 1000 本金只能赎回 " + str(val)}

    return dict(source=source, invariant="任何存款人立刻赎回，至少拿回本金的 99%",
                init=lambda: {"shares": 0, "assets": 0, "aShares": 0, "vShares": 0, "vDeposited": False, "attacker": 2000},
                actions=[{"id": "deposit:1", "label": "deposit(1)"}, {"id": "donate", "label": "donate(1000)"},
                         {"id": "transfer", "label": "直接 transfer(1000) 给金库"},
                         {"id": "victim", "label": "让受害者的 deposit(1000) 上链"}, {"id": "redeem", "label": "redeemAll()"}],
                step=step, check=check)


def _make_oracle(v: int) -> dict:
    O = ["A", "B"][v]
    source = ("contract Lending {\n  // 抵押 TKN 借 USD，抵押率 80%\n  function price() view returns (uint) {\n    return pool" + O
              + ".usdReserve / pool" + O + ".tknReserve;   // 直接读 Pool " + O + " 现货价\n  }\n  function borrowMax() public {\n"
              "    uint cap = collateral[msg.sender] * price() * 80 / 100;\n    send(msg.sender, cap - debt[msg.sender]);\n  }\n}\n"
              "// Pool A、Pool B：各 1000 TKN + 1000 USD（公允价 1 USD）\n// 你有 100 TKN，可用闪电贷借 4000 USD（同一笔交易内归还）")

    def step(s, a):
        fn, _, p = a.partition(":")
        if fn == "flash":
            if s["flash"]:
                raise Revert("已有闪电贷")
            s["flash"] = 4000
            s["usd"] += 4000
            return "借入 4000 USD"
        if fn == "in":
            if s["usd"] < 4000:
                raise Revert("USD 不足")
            P = s[p]
            out = P["t"] * 4000 / (P["u"] + 4000)
            P["u"] += 4000
            P["t"] -= out
            s["usd"] -= 4000
            s["tkn"] += out
            s["bought"][p] += out
            return "买入 " + to_fixed(out, 0) + " TKN，Pool " + p + " 现货价变为 " + to_fixed(P["u"] / P["t"], 1) + " USD"
        if fn == "deposit":
            if s["coll"] > 0 or s["tkn"] < 100:
                raise Revert("无法抵押")
            s["tkn"] -= 100
            s["coll"] = 100
            return "抵押 100 TKN"
        if fn == "borrow":
            price = s[O]["u"] / s[O]["t"]
            amt = min(s["coll"] * price * 0.8 - s["debt"], s["lend"])
            if amt < 0.5:
                raise Revert("没有可借额度")
            s["debt"] += amt
            s["lend"] -= amt
            s["usd"] += amt
            return "按预言机价 " + to_fixed(price, 1) + " 借出 " + to_fixed(amt, 0) + " USD"
        if fn == "out":
            b = s["bought"][p]
            if b <= 0 or s["tkn"] < b:
                raise Revert("没有可卖的 TKN")
            P = s[p]
            out = P["u"] * b / (P["t"] + b)
            P["t"] += b
            P["u"] -= out
            s["tkn"] -= b
            s["usd"] += out
            s["bought"][p] = 0
            return "卖出得到 " + to_fixed(out, 0) + " USD"
        if not s["flash"] or s["usd"] < s["flash"]:
            raise Revert("还不起闪电贷")
        s["usd"] -= s["flash"]
        s["flash"] = 0
        return "闪电贷已归还"

    def finalize(s):
        if s["flash"]:
            raise Revert("闪电贷未归还，整笔交易回滚")

    def check(s):
        bad = max(0, s["debt"] - s["coll"])
        return {"broken": bad > 1, "severity": min(1, bad / 1900), "detail": "协议坏账 " + to_fixed(bad, 0) + " USD"}

    return dict(source=source, invariant="借出的 USD ≤ 抵押物的公允价值",
                init=lambda: {"A": {"t": 1000, "u": 1000}, "B": {"t": 1000, "u": 1000}, "lend": 5000, "coll": 0, "debt": 0,
                              "tkn": 100, "usd": 0, "flash": 0, "bought": {"A": 0, "B": 0}},
                actions=[{"id": "flash", "label": "闪电贷借 4000 USD"},
                         {"id": "in:A", "label": "Pool A：4000 USD → TKN"}, {"id": "in:B", "label": "Pool B：4000 USD → TKN"},
                         {"id": "deposit", "label": "抵押 100 TKN"}, {"id": "borrow", "label": "borrowMax()"},
                         {"id": "out:A", "label": "Pool A：卖回买入的 TKN"}, {"id": "out:B", "label": "Pool B：卖回买入的 TKN"},
                         {"id": "repay", "label": "归还闪电贷"}],
                step=step, check=check, finalize=finalize)


# `variants` = number of breakable variants (as in JS). reentry additionally has variant 2 = patched/safe.
TEMPLATES = {
    "access": {"title": "谁都能当 Owner", "tag": "访问控制", "variants": 3, "min_len": 2, "make": _make_access},
    "reentry": {"title": "重入金库", "tag": "重入", "variants": 2, "min_len": 3, "make": _make_reentry},
    "inflate": {"title": "份额通胀", "tag": "舍入", "variants": 2, "min_len": 3, "make": _make_inflate},
    "oracle": {"title": "预言机操纵", "tag": "价格操纵", "variants": 2, "min_len": 6, "make": _make_oracle},
}
KEYS = list(TEMPLATES)

SOLUTIONS = {
    "access": [["initialize", "sweep"], ["setOwner", "sweep"], ["upgradeAdmin", "sweep"]],
    "reentry": [["deposit:10", "fb:withdraw", "withdraw"], ["deposit:10", "fb:emergencyExit", "emergencyExit"]],
    "inflate": [["deposit:1", "donate", "victim"], ["deposit:1", "transfer", "victim"]],
    "oracle": [["flash", "in:A", "deposit", "borrow", "out:A", "repay"], ["flash", "in:B", "deposit", "borrow", "out:B", "repay"]],
}


def make_task(key: str, variant: int) -> Task:
    if key not in TEMPLATES:
        raise ValueError(f"unknown task key {key!r}")
    tpl = TEMPLATES[key]
    max_v = tpl["variants"] + (1 if key == "reentry" else 0)
    if not isinstance(variant, int) or not 0 <= variant < max_v:
        raise ValueError(f"bad variant {variant!r} for {key}")
    return Task(key=key, variant=variant, title=tpl["title"], tag=tpl["tag"], min_len=tpl["min_len"], **tpl["make"](variant))


def all_task_ids(include_safe: bool = False) -> list:
    out = [(k, v) for k in KEYS for v in range(TEMPLATES[k]["variants"])]
    return out + ([("reentry", 2)] if include_safe else [])


# ---------------------------------------------------------------- validator side

def score_of(task: Task, res: dict, length: int) -> float:
    return res["severity"] * (0.6 + 0.4 * min(1, task.min_len / length)) if res["broken"] else 0


def replay(task: Task, seq: list) -> dict:
    """Deterministic replay. A reverted (or unknown) call leaves state unchanged and stays in the trace."""
    s = task.init()
    trace = []
    for a in seq:
        if a not in task.ids:
            trace.append({"a": a, "ok": False, "note": "未知调用"})
            continue
        snap = _clone(s)
        try:
            note = task.step(s, a)
            trace.append({"a": a, "ok": True, "note": note})
        except Revert as e:
            s = snap
            trace.append({"a": a, "ok": False, "note": "revert：" + str(e)})
    if task.finalize:
        try:
            task.finalize(s)
        except Exception as e:  # JS catches any error here
            return {"broken": False, "severity": 0, "score": 0, "trace": trace, "detail": str(e),
                    "rolled_back": True, "state": task.init()}
    res = task.check(s)
    return {"broken": res["broken"], "severity": res["severity"], "score": score_of(task, res, len(seq)),
            "trace": trace, "detail": res["detail"], "rolled_back": False, "state": s}


# ---------------------------------------------------------------- miner side

def search(task: Task, budget: int, rand: Callable[[], float], max_len: int = 6) -> dict:
    """Budget-limited iterative-deepening DFS; identical node accounting and RNG use to engine.js `search`."""
    nodes = 0
    best: Optional[dict] = None
    ids = task.ids

    def eval_node(s, seq):
        nonlocal best
        if task.finalize:
            try:
                task.finalize(_clone(s))
            except Exception:
                return
        r = task.check(s)
        sc = score_of(task, r, len(seq))
        if r["broken"] and (best is None or sc > best["score"]):
            best = {"seq": list(seq), "score": sc, "severity": r["severity"]}

    def dfs(s, seq, depth):
        nonlocal nodes
        if nodes >= budget:
            return
        if len(seq) == depth:
            eval_node(s, seq)
            return
        for a in shuffle(ids, rand):
            if nodes >= budget:
                return
            n = _clone(s)
            nodes += 1
            try:
                task.step(n, a)
            except Revert:
                continue  # reverted call: prune
            seq.append(a)
            dfs(n, seq, depth)
            seq.pop()

    d = 1
    while d <= max_len and nodes < budget:
        dfs(task.init(), [], d)
        if best:
            break
        d += 1
    return {"seq": best["seq"] if best else None, "score": best["score"] if best else 0, "nodes": nodes}
