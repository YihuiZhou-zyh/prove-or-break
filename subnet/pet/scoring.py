"""Validator scoring path for one Pet Arena round (shared by neurons/validator.py and scripts/local_demo.py).

  seed      round_seed(hash of the finalized commit-deadline block)    -> same matches for every validator, and
            nobody knows them while brains can still be committed
  check     verify_reveal: hotkey-bound commitment + malformed-genome rejection
  dedup     GenomeRegistry compares behaviour (network outputs on fixed probe inputs), so reordering units, flipping
            signs or adding small noise does not make a copy a new brain: the earliest commit (lowest block) owns
            it; later commits score 0; commits seen at exactly the same block split the score
  arena     round-robin over the distinct brains (at most MAX_PLAYERS, drawn by the round seed): every pair plays K seeds, each normally and mirrored
            (newMatch opts.mirror swaps the start positions / rng streams, so each side plays both starts)
  calib     every genome also plays the reference bots; that block is a minority share of the score
  score     win rate = (1 - calib_share) * arena win rate + calib_share * bot win rate (in [0, 1]), then
            reward_curve(win rate): exponential, so weak pets earn something but far less than a registration costs
  digest    sha256 over every match line "A|B|seed|mirror|winner|ticks|digest" in play order:
            two honest validators with the same reveals get the same round digest
"""
from __future__ import annotations

import hashlib
import math
from dataclasses import dataclass, field
from typing import Optional

from . import sim
from .protocol import canonical_skills, genome_bytes, verify_reveal

DEFAULT_K = 3
DEFAULT_CALIB_SHARE = 0.2
DEFAULT_CALIB_BOTS = tuple(b["id"] for b in sim.BOTS)
DEFAULT_CALIB_SEEDS = 1
MAX_PLAYERS = 64  # about 2 minutes of matches in the worst case; 250 stalling brains would take over half an hour
REGISTRY_LIMIT = 5000
PROBES = 32
# Mean output distance under which two brains count as the same one. Independently trained brains are 0.07 or more
# apart, untrained ones 0.1; a copy with noise of sigma 0.03 on every weight stays near 0.02.
SAME_BRAIN = 0.02


# Steepness of the reward curve. Measured with 4 trained pets against 5 / 20 untrained hotkeys: a linear reward gives
# the untrained ones 28% / 67% of the weight, 8 gives them 2% / 16%; 12 would leave almost everything to first place.
REWARD_STEEPNESS = 8.0


def reward_curve(win_rate: float, steepness: float = REWARD_STEEPNESS) -> float:
    """Maps [0, 1] onto [0, 1] so that each further step of win rate is worth exponentially more (0 = linear)."""
    if steepness <= 0:
        return win_rate
    return math.expm1(steepness * win_rate) / math.expm1(steepness)


def _probe_inputs() -> list:
    out, h = [], hashlib.sha256(b"petarena-probes-v1").digest()
    while len(out) < PROBES:
        row = []
        while len(row) < sim.NI:
            row.append(int.from_bytes(h[:4], "big") / 2 ** 31 - 1)
            h = hashlib.sha256(h).digest()
        out.append(row)
    return out


_PROBE_INPUTS = _probe_inputs()


def brain_id(genome, skills) -> str:
    return hashlib.sha256(genome_bytes(genome, skills)).hexdigest()[:16]


def fingerprint(genome) -> list:
    """What the brain does on the probe inputs, rounded so that it survives the JSON state file unchanged."""
    out = []
    for inp in _PROBE_INPUTS:
        hid, o = [0] * sim.NH, [0] * sim.NO
        sim.net_forward(genome, inp, hid, o)
        out += [round(x, 6) for x in o]
    return out


def same_brain(a: list, b: list) -> bool:
    limit, total = SAME_BRAIN * len(a), 0.0
    for x, y in zip(a, b):
        total += abs(x - y)
        if total >= limit:
            return False
    return True


def round_seed(block_hash: str) -> int:
    """uint32 seed from a block hash ('0x…' hex)."""
    h = block_hash[2:] if block_hash.startswith("0x") else block_hash
    return int.from_bytes(hashlib.sha256(b"petarena-round|" + bytes.fromhex(h)).digest()[:4], "big")


def arena_seed(rseed: int, k: int) -> int:
    return sim.sub_seed(rseed, 100 + k)


def calib_seed(rseed: int, k: int) -> int:
    return sim.sub_seed(rseed, 500 + k)


@dataclass
class Entry:
    """What a validator collected from one miner this round."""
    hotkey: str
    commitment: Optional[str] = None
    commit_block: Optional[int] = None  # block at which the validator received the commitment
    genome: Optional[list] = None
    skills: Optional[list] = None
    salt: Optional[str] = None
    revealed: bool = False


@dataclass
class Verdict:
    uid: int
    status: str  # 'no-commit' | 'no-reveal' | 'rejected' | 'duplicate' | 'not-drawn' | 'played'
    reason: str = ""
    genome_hash: str = ""
    owners: int = 0
    arena_wins: int = 0
    arena_games: int = 0
    bot_wins: int = 0
    bot_games: int = 0
    win_rate: float = 0.0
    score: float = 0.0


@dataclass
class RoundResult:
    seed: int
    scores: dict  # uid -> score in [0, 1]; uids that were not drawn this round are absent
    verdicts: list
    matches: list = field(default_factory=list)  # (labelA, labelB, seed, mirror, winner, ticks, digest)
    digest: str = ""
    players: list = field(default_factory=list)  # brain ids in play order


class GenomeRegistry:
    """brain id -> behaviour fingerprint, first commit block and the hotkey(s) that committed it at that block."""

    def __init__(self, data: Optional[dict] = None):
        self.first = {k: {"block": int(v["block"]), "hotkeys": list(v["hotkeys"]), "fp": list(v["fp"])}
                      for k, v in (data or {}).items()}

    def observe(self, bid: str, fp: list, hotkey: str, block: int) -> str:
        """Record a commit; returns the id of the earliest known brain that behaves the same."""
        same = [k for k, r in self.first.items() if same_brain(r["fp"], fp)]
        if not same:
            self.first[bid] = {"block": block, "hotkeys": [hotkey], "fp": fp}
            if len(self.first) > REGISTRY_LIMIT:
                del self.first[min(self.first, key=lambda k: (self.first[k]["block"], k))]
            return bid
        key = min(same, key=lambda k: (self.first[k]["block"], k))
        rec = self.first[key]
        if block < rec["block"]:
            rec["block"], rec["hotkeys"] = block, [hotkey]
        elif block == rec["block"] and hotkey not in rec["hotkeys"]:
            rec["hotkeys"].append(hotkey)
        return key

    def to_dict(self) -> dict:
        return self.first


def _play(a, b, seed, mirror, label_a, label_b, rows):
    r = sim.run_match(a, b, seed, {"mirror": True} if mirror else None)
    rows.append((label_a, label_b, seed, int(mirror), r["winner"], r["ticks"], r["digest"]))
    return r["winner"]


def score_round(rseed: int, entries: dict, registry: GenomeRegistry, k: int = DEFAULT_K,
                calib_share: float = DEFAULT_CALIB_SHARE, calib_bots=DEFAULT_CALIB_BOTS,
                calib_seeds: int = DEFAULT_CALIB_SEEDS, dedup: bool = True,
                max_players: int = MAX_PLAYERS, steepness: float = REWARD_STEEPNESS) -> RoundResult:
    """entries {uid: Entry}. Mutates `registry` with this round's valid commits.
    dedup=False is a counterfactual for the demo only (every valid entry plays as its own fighter)."""
    verdicts, valid, ident = {}, [], {}
    for uid in sorted(entries):
        e = entries[uid]
        if not e.commitment:
            verdicts[uid] = Verdict(uid, "no-commit")
            continue
        if not e.revealed:
            verdicts[uid] = Verdict(uid, "no-reveal")
            continue
        try:
            ok, why = verify_reveal(e.commitment, e.genome, e.skills, e.salt, e.hotkey)
        except Exception as ex:  # whatever one miner sent, only that miner pays for it
            ok, why = False, "unreadable reveal: " + type(ex).__name__
        if not ok:
            verdicts[uid] = Verdict(uid, "rejected", why)
            continue
        valid.append((int(e.commit_block or 0), brain_id(e.genome, e.skills), uid))
    valid.sort()  # order of commits, then of brains: independent of uids
    for block, bid, uid in valid:
        ident[uid] = bid
    known = {uid: registry.observe(bid, fingerprint(entries[uid].genome), entries[uid].hotkey, block)
             for block, bid, uid in valid} if dedup else {}

    # ---- dedup: one fighter per distinct brain, owned by its earliest committer(s)
    groups = {}  # registry key -> [uid]
    for _block, bid, uid in valid:
        if not dedup:
            groups["%s:%d" % (bid, uid)] = [uid]
            continue
        rec = registry.first.get(known[uid])
        if rec is None or entries[uid].hotkey in rec["hotkeys"]:
            groups.setdefault(known[uid], []).append(uid)
        else:
            verdicts[uid] = Verdict(uid, "duplicate", "behaves like brain %s first committed by %s… at block %d" % (
                known[uid], rec["hotkeys"][0][:10], rec["block"]), genome_hash=bid)
    owners_of, rep_of = {}, {}  # label of the brain that plays -> uids / the uid whose reveal plays
    for key, uids in groups.items():
        # co-owners may have revealed fewer skills: the fullest version plays, so nobody can weaken a shared brain
        rep = min(uids, key=lambda u: (-len(entries[u].skills), ident[u]))
        label = ident[rep] if dedup else key
        owners_of[label], rep_of[label] = uids, rep
    players = sorted(owners_of)
    if len(players) > max_players:
        drawn = set(sorted(players, key=lambda p: hashlib.sha256(f"{rseed}|{p}".encode()).digest())[:max_players])
        for p in players:
            if p not in drawn:
                for uid in owners_of[p]:
                    verdicts[uid] = Verdict(uid, "not-drawn", "keeps its moving average", genome_hash=p)
        players = [p for p in players if p in drawn]
    fighters = {}
    for gh in players:
        rep = entries[rep_of[gh]]
        fighters[gh] = {"kind": "net", "genome": [float(x) for x in rep.genome], "skills": canonical_skills(rep.skills)}

    rows = []
    aw = {gh: 0 for gh in players}
    ag = {gh: 0 for gh in players}
    bw = {gh: 0 for gh in players}
    bg = {gh: 0 for gh in players}
    for i in range(len(players)):
        for j in range(i + 1, len(players)):
            A, B = players[i], players[j]
            for kk in range(k):
                s = arena_seed(rseed, kk)
                for mirror in (False, True):
                    w = _play(fighters[A], fighters[B], s, mirror, A, B, rows)
                    aw[A if w == 0 else B] += 1
                    ag[A] += 1
                    ag[B] += 1
    if calib_share > 0:
        for gh in players:
            for bid in calib_bots:
                bot = {"kind": "bot", "id": bid}
                for kk in range(calib_seeds):
                    s = calib_seed(rseed, kk)
                    for mirror in (False, True):
                        w = _play(fighters[gh], bot, s, mirror, gh, "bot:" + bid, rows)
                        bw[gh] += 1 if w == 0 else 0
                        bg[gh] += 1

    scores = {uid: 0.0 for uid in entries if uid not in verdicts or verdicts[uid].status != "not-drawn"}
    for gh in players:
        a_rate = aw[gh] / ag[gh] if ag[gh] else None
        b_rate = bw[gh] / bg[gh] if bg[gh] else None
        if a_rate is None:
            wr = b_rate or 0.0
        elif b_rate is None:
            wr = a_rate
        else:
            wr = (1 - calib_share) * a_rate + calib_share * b_rate
        owners = owners_of[gh]
        for uid in owners:
            share = reward_curve(wr, steepness) / len(owners)
            scores[uid] = share
            verdicts[uid] = Verdict(uid, "played", "split %d ways" % len(owners) if len(owners) > 1 else "",
                                    gh, len(owners), aw[gh], ag[gh], bw[gh], bg[gh], wr, share)
    h = hashlib.sha256()
    for r in rows:
        h.update(("%s|%s|%d|%d|%d|%d|%s\n" % r).encode())
    return RoundResult(rseed, scores, [verdicts[u] for u in sorted(verdicts)], rows, h.hexdigest(), players)


def pairing_table(res: RoundResult) -> list:
    """Lines 'A vs B: a-b' per arena pair (wins of the first vs the second), for logs."""
    agg = {}
    for a, b, _s, _m, w, _t, _d in res.matches:
        if b.startswith("bot:"):
            continue
        key = (a, b)
        x = agg.setdefault(key, [0, 0])
        x[0 if w == 0 else 1] += 1
    return ["%s vs %s: %d-%d" % (a, b, x[0], x[1]) for (a, b), x in agg.items()]


def update_moving_average(scores: dict, round_scores: dict, alpha: float) -> dict:
    out = dict(scores)
    for uid, s in round_scores.items():
        out[uid] = alpha * s + (1 - alpha) * out.get(uid, 0.0)
    return out
