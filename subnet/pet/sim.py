"""Pet Arena match simulation: a bit-for-bit Python port of the MATCH side of src/pet/sim.js.

Ported: constants, SKILLS / STYLES / BOTS, rng (mulberry32), hash (FNV-1a), sub_seed, gauss, new_genome,
genome_hash, fighters (net / bot / human / tape), new_match (incl. the `mirror` option), step, run_match,
verify, digest, level (bot ladder) and rivals (genomes in rivals.json, extracted from sim.js).
Not ported: the JS trainer and the free-text prompt parser (the miner has its own trainer in pet/trainer.py).

Determinism: plain Python floats (IEEE doubles), every expression in the same order as the JS, sums
accumulated sequentially, 32-bit integer ops masked with M where JS uses Math.imul / >>> / |0.
"""
from __future__ import annotations

import json
import math
import os

SIM_VERSION_VERIFIED = "petsim-1.1.0"  # sim.js VERSION this port was cross-checked against

M = 0xFFFFFFFF
TICK_HZ = 30
MAX_TICKS = 900
DT = 1 / 30
RING_R = 10
PET_R = 1.2
CONTACT = 2 * PET_R

ACC = 13
DAMP = 0.92
EDGE_ZONE = RING_R - PET_R
EDGE_GRIP = 0.97
RESTITUTION = 0.35
CONTACT_MU = 0.5
STAMINA_REGEN = 0.005
SLIP_V = 2.5
FOOT_MIN = 0.35
PUSH_COST = 0.0
STUN_MASS = 0.8
STUN_DAMP = 0.95
BUMP_MIN = 1.2
STUN_POWER = 4.0
HIT_STUN = 10

SKILLS = [
    {"id": "dash", "name": "冲撞", "desc": "蓄力后猛冲, 撞得更狠", "cost": 0.34, "cooldown": 45, "windup": 6, "active": 8, "whiffStun": 18},
    {"id": "brace", "name": "稳住", "desc": "扎稳马步, 变重变稳", "cost": 0.25, "cooldown": 40, "windup": 3, "active": 18},
    {"id": "feint", "name": "闪身", "desc": "快速侧闪, 让对手扑空", "cost": 0.2, "cooldown": 30, "windup": 2, "active": 8},
]
SK_DASH, SK_BRACE, SK_FEINT = SKILLS
SKILL_IDS = [s["id"] for s in SKILLS]
DASH_ACC = 60
DASH_MASS = 1.4
BRACE_MASS = 3.2
BRACE_DAMP = 0.7
FEINT_V = 7

STYLES = [
    {"id": "brave", "name": "勇往直前", "prompt": "猛冲上去，速战速决，多用冲撞！"},
    {"id": "steady", "name": "稳扎稳打", "prompt": "稳一点，守住中间，小心边缘，被撞就稳住。"},
    {"id": "tricky", "name": "灵活走位", "prompt": "灵活走位，绕到侧面，多用闪身让它扑空。"},
]

NI, NH, NO = 14, 10, 5
GENOME_LEN = NI * NH + (NH + 1) * NO  # 195
VSCALE = 8
NET = {"inputs": NI, "hidden": NH, "outputs": NO}

BOTS = [
    {"id": "sleepy", "name": "瞌睡团子", "level": 1, "desc": "迷迷糊糊到处晃"},
    {"id": "slow", "name": "慢吞吞", "level": 2, "desc": "慢慢追着你"},
    {"id": "keeper", "name": "守中团团", "level": 3, "desc": "守在中间往外推"},
    {"id": "bracer", "name": "铁墩墩", "level": 4, "desc": "会稳住, 不怕撞, 懂得避开边缘"},
    {"id": "dasher", "name": "冲冲", "level": 5, "desc": "看准了就冲撞, 力气很大"},
    {"id": "fox", "name": "狐狸军师", "level": 6, "desc": "会闪身, 会反击, 很狡猾"},
    {"id": "bear", "name": "大力熊", "level": 7, "desc": "狐狸的招数, 熊的力气"},
    {"id": "king", "name": "擂台王", "level": 8, "desc": "又大又聪明的擂台霸主"},
]
BOT_BODY = {"sleepy": (1, 1), "slow": (1, 1), "keeper": (1, 1), "bracer": (1.05, 1.05), "dasher": (1.1, 1.1),
            "fox": (1.3, 1.2), "bear": (1.6, 1.3), "king": (1.95, 1.45)}
BOT_INDEX = {b["id"]: i for i, b in enumerate(BOTS)}


# =================================================================== utils
def _imul(a: int, b: int) -> int:
    return ((a & M) * (b & M)) & M


def to_uint32(x) -> int:
    """JS ToUint32 (x >>> 0)."""
    if isinstance(x, bool):
        x = int(x)
    if isinstance(x, float):
        if x != x or x in (math.inf, -math.inf):
            return 0
        x = math.trunc(x)
    return int(x) & M


def to_int32(x) -> int:
    """JS ToInt32 (x | 0)."""
    u = to_uint32(x)
    return u - (1 << 32) if u & 0x80000000 else u


def js_number(v) -> float:
    """JS unary + on JSON-ish values."""
    if v is None:
        return 0.0
    if isinstance(v, bool):
        return 1.0 if v else 0.0
    if isinstance(v, (int, float)):
        return float(v)
    if isinstance(v, str):
        s = v.strip()
        if s == "":
            return 0.0
        try:
            return float(s)
        except ValueError:
            return math.nan
    return math.nan


def rng(seed):
    a = [to_uint32(seed)]

    def r() -> float:
        x = (a[0] + 0x6D2B79F5) & M
        a[0] = x
        t = x
        t = _imul(t ^ (t >> 15), t | 1)
        t = (t ^ ((t + _imul(t ^ (t >> 7), t | 61)) & M)) & M
        return ((t ^ (t >> 14)) & M) / 4294967296

    return r


def hash_str(s: str) -> str:
    h = 0x811C9DC5
    data = s.encode("utf-16-le")
    for i in range(0, len(data), 2):
        h = (h ^ (data[i] | (data[i + 1] << 8))) & M
        h = _imul(h, 16777619)
    return format(h, "08x")


def sub_seed(seed, k: int) -> int:
    return (to_uint32(seed) ^ _imul(k + 1, 0x9E3779B1)) & M


def gauss(r) -> float:
    return (r() + r() + r() + r() - 2) * 1.7320508075688772


def fix(x: float):
    """Math.floor(x * 1e6) as a JS number."""
    v = x * 1e6
    if v != v:
        return math.nan
    if v in (math.inf, -math.inf):
        return v
    return math.floor(v)


def js_num_str(v) -> str:
    """String(v) for the values fix() produces."""
    if isinstance(v, float):
        if v != v:
            return "NaN"
        if v == math.inf:
            return "Infinity"
        if v == -math.inf:
            return "-Infinity"
    if abs(v) >= 1e21:
        return repr(float(v))
    return str(int(v))


def new_genome(seed) -> list:
    r = rng(sub_seed(to_uint32(seed), 77))
    g = [0.0] * GENOME_LEN
    for i in range(GENOME_LEN):
        g[i] = gauss(r) * 0.25
    for o in range(2, NO):
        idx = NI * NH + o * (NH + 1)
        g[idx] = -0.6 + g[idx]
    return g


def genome_hash(genome) -> str:
    return hash_str(",".join(js_num_str(fix(x)) for x in genome))


# =================================================================== match state
class Pet:
    __slots__ = ("x", "y", "vx", "vy", "facing", "stamina", "mass", "act", "actT", "out", "phase", "cdDash", "cdBrace",
                 "cdFeint", "actLen", "dirX", "dirY", "hit", "side", "edge")

    def __init__(self, x, y, fx):
        self.x, self.y, self.vx, self.vy = x, y, 0, 0
        self.facing = {"x": fx, "y": 0}
        self.stamina, self.mass, self.act, self.actT, self.out = 1, 1, "idle", 0, False
        self.phase, self.cdDash, self.cdBrace, self.cdFeint, self.actLen = "none", 0, 0, 0, 0
        self.dirX, self.dirY, self.hit, self.side, self.edge = fx, 0, False, 1, False


def new_stats() -> dict:
    return {"dash": 0, "brace": 0, "feint": 0, "whiffCaused": 0, "hits": 0, "dashHits": 0, "braceGood": 0, "feintGood": 0,
            "edgeT": 0, "sumR": 0, "sumD": 0, "sumTan": 0, "n": 0}


def clone_fighter(f) -> dict:
    if not f:
        raise ValueError("fighter required")
    k = f.get("kind")
    if k == "net":
        return {"kind": "net", "genome": list(f["genome"]), "skills": list(f.get("skills") or [])}
    if k == "bot":
        if f.get("id") not in BOT_INDEX:
            raise ValueError("unknown bot " + str(f.get("id")))
        return {"kind": "bot", "id": f["id"]}
    if k == "human":
        return {"kind": "human"}
    if k == "tape":
        return {"kind": "tape", "inputs": f["inputs"]}
    raise ValueError("unknown fighter kind " + str(k))


def skill_mask(f) -> int:
    if f["kind"] in ("bot", "human", "tape"):
        return 7
    m = 0
    for s in f.get("skills") or []:
        if s == "dash":
            m |= 1
        elif s == "brace":
            m |= 2
        elif s == "feint":
            m |= 4
    return m


def _body_power(f):
    return BOT_BODY[f["id"]][0] if f["kind"] == "bot" else 1


def _body_mass(f):
    return BOT_BODY[f["id"]][1] if f["kind"] == "bot" else 1


class Match:
    def __init__(self, fighter_a, fighter_b, seed, opts=None):
        s = to_uint32(seed)
        mirror = 1 if (opts and opts.get("mirror")) else 0
        jr = rng(sub_seed(s, 1))
        j = [jr() - 0.5, jr() - 0.5, jr() - 0.5, jr() - 0.5]
        pets = [None, None]
        for i in range(2):
            stream = i ^ mirror
            jx = j[stream * 2] * 1.2
            jy = j[stream * 2 + 1] * 1.6
            sgn = -1 if i == 0 else 1
            pets[i] = Pet(sgn * (4 + jx), sgn * jy, -sgn)
        fa, fb = clone_fighter(fighter_a), clone_fighter(fighter_b)
        self.version = SIM_VERSION_VERIFIED
        self.seed, self.mirror, self.t, self.done, self.winner, self.reason = seed, mirror, 0, False, -1, ""
        self.fighters = [fa, fb]
        self.pets = pets
        self.events = []
        self.think = [None, None]
        self.tape = []
        self.stats = [new_stats(), new_stats()]
        self._mask = [skill_mask(fa), skill_mask(fb)]
        self._pw = [_body_power(fa), _body_power(fb)]
        self._ms = [_body_mass(fa), _body_mass(fb)]
        self._rng = [rng(sub_seed(s, 10 + (0 ^ mirror))), rng(sub_seed(s, 10 + (1 ^ mirror)))]
        self._bot = [{"seg": 0, "dx": 0, "dy": 0, "p": 0, "mem": 0}, {"seg": 0, "dx": 0, "dy": 0, "p": 0, "mem": 0}]
        self._headless = False
        self._inp = [[0.0] * NI, [0.0] * NI]
        self._hid = [0.0] * NH
        self._out = [[0.0] * NO, [0.0] * NO]


def new_match(fighter_a, fighter_b, seed, opts=None) -> Match:
    return Match(fighter_a, fighter_b, seed, opts)


class _Ctl:
    __slots__ = ("tx", "ty", "b", "side")

    def __init__(self):
        self.tx, self.ty, self.b, self.side = 0, 0, 0, 1


# ------------------------------------------------------------- perception / brain
def perceive(st, i, arr):
    me, op = st.pets[i], st.pets[1 - i]
    dx = op.x - me.x
    dy = op.y - me.y
    d = math.sqrt(dx * dx + dy * dy)
    ux, uy = 1, 0
    if d > 1e-9:
        ux = dx / d
        uy = dy / d
    wx, wy = -uy, ux
    rm = math.sqrt(me.x * me.x + me.y * me.y)
    ro = math.sqrt(op.x * op.x + op.y * op.y)
    arr[0] = 1
    arr[1] = d / RING_R
    arr[2] = (me.x * ux + me.y * uy) / RING_R
    arr[3] = (me.x * wx + me.y * wy) / RING_R
    arr[4] = (me.vx * ux + me.vy * uy) / VSCALE
    arr[5] = (me.vx * wx + me.vy * wy) / VSCALE
    arr[6] = (op.vx * ux + op.vy * uy) / VSCALE
    arr[7] = (op.vx * wx + op.vy * wy) / VSCALE
    arr[8] = (RING_R - rm) / RING_R
    arr[9] = (RING_R - ro) / RING_R
    arr[10] = me.stamina
    arr[11] = op.stamina
    arr[12] = 1 if op.act == "dash" else (-1 if op.act == "stun" else 0)
    arr[13] = 1 if op.act == "brace" else (-1 if op.act == "feint" else 0)
    return d


def net_forward(g, inp, hid, out):
    k = 0
    for h in range(NH):
        s = 0
        for i in range(NI):
            s = s + g[k] * inp[i]
            k += 1
        hid[h] = s / (1 + abs(s))
    for o in range(NO):
        s = g[k]
        k += 1
        for h in range(NH):
            s = s + g[k] * hid[h]
            k += 1
        out[o] = s / (1 + abs(s))


def _mood_of(st, i, tx, ty, ux, uy, d):
    me, op = st.pets[i], st.pets[1 - i]
    rm = math.sqrt(me.x * me.x + me.y * me.y)
    tu = tx * ux + ty * uy
    away = me.vx * ux + me.vy * uy
    if me.act == "feint" or (op.act == "dash" and away < -0.5):
        return "dodge"
    if rm > RING_R - 2.2 * PET_R and rm > 1e-9 and (tx * me.x + ty * me.y) < 0:
        return "recover"
    if d < CONTACT + 0.4 and tu > 0.3:
        return "push"
    if tu > 0.3:
        return "chase"
    return "center"


def _net_control(st, i, ctl):
    inp, out = st._inp[i], st._out[i]
    me, op = st.pets[i], st.pets[1 - i]
    perceive(st, i, inp)
    net_forward(st.fighters[i]["genome"], inp, st._hid, out)
    dx = op.x - me.x
    dy = op.y - me.y
    d = math.sqrt(dx * dx + dy * dy)
    ux, uy = 1, 0
    if d > 1e-9:
        ux = dx / d
        uy = dy / d
    tx = out[0] * ux - out[1] * uy
    ty = out[0] * uy + out[1] * ux
    ctl.tx, ctl.ty = tx, ty
    b, best = 0, 0.2
    if out[2] > best:
        b, best = 1, out[2]
    if out[3] > best:
        b, best = 2, out[3]
    if out[4] > best:
        b, best = 4, out[4]
    ctl.b = b
    ctl.side = 1 if out[1] >= 0 else -1
    if not st._headless:
        mood = _mood_of(st, i, tx, ty, ux, uy, d)
        tl = math.sqrt(tx * tx + ty * ty)
        st.think[i] = {"inputs": list(inp), "outputs": list(out),
                       "want": {"x": tx / tl if tl > 1 else tx, "y": ty / tl if tl > 1 else ty}, "mood": mood}


# ------------------------------------------------------------------ bots
def _bot_control(st, i, ctl):
    bid = st.fighters[i]["id"]
    if bid in ("bear", "king"):
        bid = "fox"
    me, op, mem, r = st.pets[i], st.pets[1 - i], st._bot[i], st._rng[i]
    dx = op.x - me.x
    dy = op.y - me.y
    d = math.sqrt(dx * dx + dy * dy)
    ux, uy = 1, 0
    if d > 1e-9:
        ux = dx / d
        uy = dy / d
    rm = math.sqrt(me.x * me.x + me.y * me.y)
    ro = math.sqrt(op.x * op.x + op.y * op.y)
    mx = my = ox = oy = 0
    if rm > 1e-9:
        mx = me.x / rm
        my = me.y / rm
    if ro > 1e-9:
        ox = op.x / ro
        oy = op.y / ro
    tx = ty = 0
    b = 0
    ctl.side = 1
    if bid == "sleepy":
        if st.t >= mem["seg"]:
            mem["seg"] = st.t + 45 + math.floor(r() * 45)
            a1 = r() * 2 - 1
            a2 = r() * 2 - 1
            al = math.sqrt(a1 * a1 + a2 * a2)
            if al < 1e-6:
                a1, a2, al = 1, 0, 1
            fs = 1 if i == 0 else -1
            mem["dx"] = a1 / al * fs
            mem["dy"] = a2 / al * fs
            mem["p"] = 0 if r() < 0.3 else 0.35
        tx = mem["dx"] * mem["p"]
        ty = mem["dy"] * mem["p"]
        if d < 4.5 and mem["p"] > 0:
            tx = ux * 0.45
            ty = uy * 0.45
        if rm > RING_R - 3:
            tx = -mx * 0.3
            ty = -my * 0.3
    elif bid == "slow":
        tx = ux * 0.5
        ty = uy * 0.5
        if rm > RING_R - 1.8 and (tx * mx + ty * my) > 0:
            tx = -mx * 0.5
            ty = -my * 0.5
    else:
        p = 0.7 if bid == "keeper" else (0.85 if bid == "dasher" else 1)
        hx, hy = ox, oy
        if ro < 1.5:
            hx, hy = ux, uy
        align = ux * hx + uy * hy
        sneak = 0.3 if bid == "keeper" else 0.75
        if align > sneak or d > 6.5:
            ax = ux + hx * 0.4
            ay = uy + hy * 0.4
        else:
            bx = op.x - hx * (CONTACT + 0.8)
            by = op.y - hy * (CONTACT + 0.8)
            ax = bx - me.x
            ay = by - me.y
        al = math.sqrt(ax * ax + ay * ay)
        if al > 1e-9:
            ax = ax / al
            ay = ay / al
        else:
            ax, ay = ux, uy
        tx = ax * p
        ty = ay * p
        lim = 1.8 if bid == "keeper" else 2.6
        if rm > RING_R - lim and (tx * mx + ty * my) > -0.2:
            inward = 0.7 if bid == "keeper" else 1.0
            tx = tx - mx * inward
            ty = ty - my * inward
            al = math.sqrt(tx * tx + ty * ty)
            if al > 1e-9:
                tx = tx / al * p
                ty = ty / al * p
        op_dashing = op.act == "dash" and (op.dirX * -ux + op.dirY * -uy) > 0.6 and d < 7
        if bid == "dasher":
            if d < 5 and align > 0.1 and me.stamina > 0.5:
                b = 1
        elif bid == "bracer":
            if op_dashing:
                b = 2
            elif rm > RING_R - 3 and d < CONTACT + 1.2:
                b = 2
            elif d < 4.5 and align > 0.3 and me.stamina > 0.6:
                b = 1
        elif bid == "fox":
            if op_dashing and op.actT < SK_DASH["windup"] + 2:
                b = 4
            elif op_dashing:
                b = 2
            elif op.act == "stun" and d < 7:
                b = 1
            elif ro > RING_R - 3.5 and d < 5 and align > 0.2:
                b = 1
            elif rm > RING_R - 3 and d < CONTACT + 1.0:
                b = 2
            elif d < CONTACT + 0.15 and me.stamina > 0.5 and (me.vx * me.vx + me.vy * me.vy) < 1:
                b = 4
            elif d < 4 and align > 0.5 and me.stamina > 0.75:
                b = 1
            ctl.side = -1 if (me.x * -uy + me.y * ux) > 0 else 1
    ctl.tx, ctl.ty, ctl.b = tx, ty, b


def quant(v) -> float:
    if not (v == v):
        v = 0
    if v > 1:
        v = 1
    elif v < -1:
        v = -1
    return math.floor(v * 1000 + 0.5) / 1000


# ------------------------------------------------------------------ step
def _start_skill(st, i, pet, sk, ctl):
    op = st.pets[1 - i]
    pet.act = sk["id"]
    pet.actT = 0
    pet.actLen = sk["windup"] + sk["active"]
    pet.stamina = pet.stamina - sk["cost"]
    pet.hit = False
    if sk is SK_DASH:
        pet.cdDash = sk["cooldown"]
        tl = math.sqrt(ctl.tx * ctl.tx + ctl.ty * ctl.ty)
        if tl > 0.05:
            pet.dirX = ctl.tx / tl
            pet.dirY = ctl.ty / tl
        else:
            dx = op.x - pet.x
            dy = op.y - pet.y
            d = math.sqrt(dx * dx + dy * dy)
            if d > 1e-9:
                pet.dirX = dx / d
                pet.dirY = dy / d
        st.stats[i]["dash"] = st.stats[i]["dash"] + 1
    elif sk is SK_BRACE:
        pet.cdBrace = sk["cooldown"]
        st.stats[i]["brace"] = st.stats[i]["brace"] + 1
    else:
        pet.cdFeint = sk["cooldown"]
        pet.side = ctl.side
        if op.act == "dash":
            st.stats[i]["feintGood"] = st.stats[i]["feintGood"] + 1
        st.stats[i]["feint"] = st.stats[i]["feint"] + 1
    if not st._headless:
        st.events.append({"type": sk["id"], "i": i, "power": 0, "x": pet.x, "y": pet.y})


def step(st, human_input=None):
    if st.done:
        return st
    if not st._headless:
        st.events = []
    ctls = (_Ctl(), _Ctl())
    ctl_len = [0, 0]
    # 1. decide (both pets read the same pre-tick state)
    for i in range(2):
        f = st.fighters[i]
        ctl = ctls[i]
        ctl.side = 1
        if f["kind"] == "net":
            _net_control(st, i, ctl)
        elif f["kind"] == "bot":
            _bot_control(st, i, ctl)
            st.think[i] = None
        else:
            ax = ay = 0
            btn = 0
            if f["kind"] == "human":
                if human_input:
                    ax = quant(js_number(human_input.get("ax")) or 0)
                    ay = quant(js_number(human_input.get("ay")) or 0)
                    btn = to_int32(js_number(human_input.get("btn"))) & 7
                st.tape.append([ax, ay, btn])
            else:
                inputs = f["inputs"]
                rec = inputs[st.t] if st.t < len(inputs) else None
                if rec:
                    ax = quant(_or0(js_number(rec[0] if len(rec) > 0 else None)))
                    ay = quant(_or0(js_number(rec[1] if len(rec) > 1 else None)))
                    btn = to_int32(js_number(rec[2] if len(rec) > 2 else None)) & 7
            ctl.tx, ctl.ty = ax, ay
            ctl.b = 1 if (btn & 1) else (2 if (btn & 2) else (4 if (btn & 4) else 0))
            me, op = st.pets[i], st.pets[1 - i]
            cr = (op.x - me.x) * ay - (op.y - me.y) * ax
            ctl.side = 1 if cr >= 0 else -1
            st.think[i] = None
    # 2. actions + thrust -> velocity
    for i in range(2):
        pet = st.pets[i]
        ctl = ctls[i]
        mask = st._mask[i]
        if pet.cdDash > 0:
            pet.cdDash = pet.cdDash - 1
        if pet.cdBrace > 0:
            pet.cdBrace = pet.cdBrace - 1
        if pet.cdFeint > 0:
            pet.cdFeint = pet.cdFeint - 1
        if pet.act == "idle" and ctl.b != 0:
            if ctl.b == 1 and (mask & 1) and pet.cdDash == 0 and pet.stamina >= SK_DASH["cost"]:
                _start_skill(st, i, pet, SK_DASH, ctl)
            elif ctl.b == 2 and (mask & 2) and pet.cdBrace == 0 and pet.stamina >= SK_BRACE["cost"]:
                _start_skill(st, i, pet, SK_BRACE, ctl)
            elif ctl.b == 4 and (mask & 4) and pet.cdFeint == 0 and pet.stamina >= SK_FEINT["cost"]:
                _start_skill(st, i, pet, SK_FEINT, ctl)
        tx, ty = ctl.tx, ctl.ty
        tl = math.sqrt(tx * tx + ty * ty)
        if tl > 1:
            tx = tx / tl
            ty = ty / tl
            tl = 1
        ctl_len[i] = tl
        thrust_mul, mass, damp, extra_x, extra_y = 1, 1, DAMP, 0, 0
        if pet.act == "dash":
            if pet.actT < SK_DASH["windup"]:
                thrust_mul = 0.2
            else:
                thrust_mul = 0.3
                mass = DASH_MASS
                extra_x = pet.dirX * DASH_ACC
                extra_y = pet.dirY * DASH_ACC
        elif pet.act == "brace":
            thrust_mul = 0.25
            if pet.actT >= SK_BRACE["windup"]:
                mass = BRACE_MASS
                damp = BRACE_DAMP
        elif pet.act == "feint":
            thrust_mul = 0.5
            if pet.actT == SK_FEINT["windup"]:
                op2 = st.pets[1 - i]
                fdx = op2.x - pet.x
                fdy = op2.y - pet.y
                fd = math.sqrt(fdx * fdx + fdy * fdy)
                fux, fuy = 1, 0
                if fd > 1e-9:
                    fux = fdx / fd
                    fuy = fdy / fd
                pet.vx = pet.vx + (-fuy * pet.side - fux * 0.3) * FEINT_V
                pet.vy = pet.vy + (fux * pet.side - fuy * 0.3) * FEINT_V
        elif pet.act == "stun":
            thrust_mul, mass, damp = 0, STUN_MASS, STUN_DAMP
        mass = mass * st._ms[i]
        pet.mass = mass
        thrust_mul = thrust_mul * (0.55 + 0.45 * pet.stamina)
        if tl > 0.05 and pet.act != "brace":
            back = (pet.vx * tx + pet.vy * ty) / tl
            if back < 0:
                thrust_mul = thrust_mul * max(FOOT_MIN, 1 + back / SLIP_V)
        pw = st._pw[i]
        pet.vx = pet.vx * damp + (tx * ACC * thrust_mul + extra_x) * pw / mass * DT
        pet.vy = pet.vy * damp + (ty * ACC * thrust_mul + extra_y) * pw / mass * DT
        if pet.act == "dash" and pet.actT >= SK_DASH["windup"]:
            pet.facing["x"] = pet.dirX
            pet.facing["y"] = pet.dirY
        elif tl > 0.1:
            pet.facing["x"] = tx / tl
            pet.facing["y"] = ty / tl
    # 3. integrate + edge grip
    for i in range(2):
        pet = st.pets[i]
        r = math.sqrt(pet.x * pet.x + pet.y * pet.y)
        if r > EDGE_ZONE:
            vo = (pet.vx * pet.x + pet.vy * pet.y) / r
            if vo > 0:
                cut = vo * (1 - EDGE_GRIP)
                pet.vx = pet.vx - cut * pet.x / r
                pet.vy = pet.vy - cut * pet.y / r
        pet.x = pet.x + pet.vx * DT
        pet.y = pet.y + pet.vy * DT
    # 4. collision
    a, bq = st.pets[0], st.pets[1]
    cdx = bq.x - a.x
    cdy = bq.y - a.y
    d2 = cdx * cdx + cdy * cdy
    if d2 < CONTACT * CONTACT:
        dd = math.sqrt(d2)
        nx, ny = 1, 0
        if dd > 1e-9:
            nx = cdx / dd
            ny = cdy / dd
        ima = 1 / a.mass
        imb = 1 / bq.mass
        ims = ima + imb
        vrel = (bq.vx - a.vx) * nx + (bq.vy - a.vy) * ny
        if vrel < 0:
            jimp = -(1 + RESTITUTION) * vrel / ims
            a.vx = a.vx - jimp * ima * nx
            a.vy = a.vy - jimp * ima * ny
            bq.vx = bq.vx + jimp * imb * nx
            bq.vy = bq.vy + jimp * imb * ny
            tnx, tny = -ny, nx
            vt = (bq.vx - a.vx) * tnx + (bq.vy - a.vy) * tny
            jt = -vt / ims
            jmax = CONTACT_MU * jimp
            if jt > jmax:
                jt = jmax
            elif jt < -jmax:
                jt = -jmax
            a.vx = a.vx - jt * ima * tnx
            a.vy = a.vy - jt * ima * tny
            bq.vx = bq.vx + jt * imb * tnx
            bq.vy = bq.vy + jt * imb * tny
            power = -vrel
            dash_a = a.act == "dash" and a.actT >= SK_DASH["windup"]
            dash_b = bq.act == "dash" and bq.actT >= SK_DASH["windup"]
            if dash_a and not a.hit:
                st.stats[0]["dashHits"] = st.stats[0]["dashHits"] + 1
            if dash_b and not bq.hit:
                st.stats[1]["dashHits"] = st.stats[1]["dashHits"] + 1
            if dash_a:
                a.hit = True
            if dash_b:
                bq.hit = True
            if power > 2.5 and a.act == "brace" and a.actT >= SK_BRACE["windup"]:
                st.stats[0]["braceGood"] = st.stats[0]["braceGood"] + 1
            if power > 2.5 and bq.act == "brace" and bq.actT >= SK_BRACE["windup"]:
                st.stats[1]["braceGood"] = st.stats[1]["braceGood"] + 1
            stun_b = dash_a and not dash_b and power > STUN_POWER and bq.act != "brace"
            stun_a = dash_b and not dash_a and power > STUN_POWER and a.act != "brace"
            if stun_b:
                bq.act, bq.actT, bq.actLen = "stun", 0, HIT_STUN
                st.stats[0]["hits"] = st.stats[0]["hits"] + 1
            if stun_a:
                a.act, a.actT, a.actLen = "stun", 0, HIT_STUN
                st.stats[1]["hits"] = st.stats[1]["hits"] + 1
            if not st._headless and power > BUMP_MIN:
                app_a = a.vx * nx + a.vy * ny
                app_b = -(bq.vx * nx + bq.vy * ny)
                st.events.append({"type": "bump", "i": 0 if app_a >= app_b else 1, "power": power,
                                  "x": (a.x + bq.x) / 2, "y": (a.y + bq.y) / 2})
        ov = CONTACT - dd
        a.x = a.x - nx * ov * (ima / ims)
        a.y = a.y - ny * ov * (ima / ims)
        bq.x = bq.x + nx * ov * (imb / ims)
        bq.y = bq.y + ny * ov * (imb / ims)
    # 5. action timers, stamina, stats, edge / out
    st0 = st.stats
    for i in range(2):
        pet = st.pets[i]
        if pet.act != "idle":
            pet.actT = pet.actT + 1
            if pet.actT >= pet.actLen:
                if pet.act == "dash" and not pet.hit:
                    pet.act, pet.actT, pet.actLen = "stun", 0, SK_DASH["whiffStun"]
                    st0[1 - i]["whiffCaused"] = st0[1 - i]["whiffCaused"] + 1
                else:
                    pet.act, pet.actT, pet.actLen = "idle", 0, 0
        pet.stamina = min(1, pet.stamina + STAMINA_REGEN)
        r2 = pet.x * pet.x + pet.y * pet.y
        rr = math.sqrt(r2)
        sx = st.stats[i]
        op3 = st.pets[1 - i]
        ddx = op3.x - pet.x
        ddy = op3.y - pet.y
        dist = math.sqrt(ddx * ddx + ddy * ddy)
        if dist < CONTACT + 0.05:
            pet.stamina = max(0, pet.stamina - PUSH_COST * ctl_len[i])
        sx["sumR"] = sx["sumR"] + rr
        sx["sumD"] = sx["sumD"] + dist
        if dist > 1e-9:
            sx["sumTan"] = sx["sumTan"] + abs((pet.vx * ddy - pet.vy * ddx) / dist)
        sx["n"] = sx["n"] + 1
        in_edge = rr > EDGE_ZONE
        if in_edge:
            sx["edgeT"] = sx["edgeT"] + 1
        if in_edge and not pet.edge and not st._headless:
            st.events.append({"type": "edge", "i": i, "power": rr - EDGE_ZONE, "x": pet.x, "y": pet.y})
        pet.edge = in_edge
        if rr > RING_R:
            pet.out = True
    st.t = st.t + 1
    A, B = st.pets[0], st.pets[1]
    if A.out or B.out:
        ra = A.x * A.x + A.y * A.y
        rb = B.x * B.x + B.y * B.y
        if A.out and not B.out:
            loser = 0
        elif B.out and not A.out:
            loser = 1
        else:
            loser = 0 if ra > rb else (1 if rb > ra else (1 ^ st.mirror))
        st.winner = 1 - loser
        st.done = True
        st.reason = "out"
        if not st._headless:
            st.events.append({"type": "out", "i": loser, "power": 0, "x": st.pets[loser].x, "y": st.pets[loser].y})
    elif st.t >= MAX_TICKS:
        qa = A.x * A.x + A.y * A.y
        qb = B.x * B.x + B.y * B.y
        st.winner = 0 if qa < qb else (1 if qb < qa else (0 ^ st.mirror))
        st.done = True
        st.reason = "time"
    return st


def _or0(v: float) -> float:
    """JS `v || 0` for a number."""
    return 0 if (v == 0 or v != v) else v


def digest(st) -> str:
    p = [str(st.winner), str(st.t)]
    for i in range(2):
        q = st.pets[i]
        p += [js_num_str(fix(q.x)), js_num_str(fix(q.y)), js_num_str(fix(q.vx)), js_num_str(fix(q.vy))]
    return hash_str("|".join(p))


def play_headless(fa, fb, seed, opts=None) -> Match:
    st = Match(fa, fb, seed, opts)
    st._headless = True
    while not st.done:
        step(st)
    return st


def run_match(fighter_a, fighter_b, seed, opts=None) -> dict:
    st = play_headless(fighter_a, fighter_b, seed, opts)
    return {"winner": st.winner, "ticks": st.t, "digest": digest(st)}


def verify(rec) -> bool:
    if not rec or not rec.get("a") or not rec.get("b"):
        return False
    try:
        r = run_match(rec["a"], rec["b"], rec["seed"], {"mirror": True} if rec.get("mirror") else None)
        return r["winner"] == rec["winner"] and r["ticks"] == rec["ticks"] and r["digest"] == rec["digest"]
    except Exception:
        return False


# =================================================================== level (bot ladder)
LEVEL_GAMES = 5
_level_cache = {}


def _level_seed(k, j):
    return 1000 + k * 37 + j * 7919


def _beats_bot(f, k) -> bool:
    bot = {"kind": "bot", "id": BOTS[k]["id"]}
    wins = 0
    for j in range(LEVEL_GAMES):
        s = _level_seed(k, j)
        w = play_headless(f, bot, s).winner == 0 if (j & 1) == 0 else play_headless(bot, f, s).winner == 1
        if w:
            wins += 1
        if wins * 2 > LEVEL_GAMES:
            return True
        if (j + 1 - wins) * 2 > LEVEL_GAMES:
            return False
    return wins * 2 > LEVEL_GAMES


def level(f) -> int:
    key = None
    if f["kind"] == "net":
        key = "n" + genome_hash(f["genome"]) + ":" + str(skill_mask(f))
    elif f["kind"] == "bot":
        key = "b" + f["id"]
    if key is not None and key in _level_cache:
        return _level_cache[key]
    lv = 0
    for k in range(len(BOTS)):
        if f["kind"] == "bot" and BOTS[k]["id"] == f["id"]:
            break
        if not _beats_bot(f, k):
            break
        lv = k + 1
    if key is not None:
        _level_cache[key] = lv
    return lv


# =================================================================== rivals
def _load_rivals() -> list:
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "rivals.json"), encoding="utf-8") as fh:
        data = json.load(fh)["rivals"]
    return [{"id": d["id"], "name": d["name"], "level": d["level"], "style": d["style"],
             "fighter": {"kind": "net", "genome": list(d["genome"]), "skills": list(d["skills"])}} for d in data]


rivals = _load_rivals()
