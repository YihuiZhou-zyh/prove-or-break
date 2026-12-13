"""Validator scoring path for one Pet Arena round (shared by neurons/validator.py and scripts/local_demo.py).

  seed      round_seed(block hash of the round's first block)          -> every validator plays the same matches
  check     verify_reveal: hotkey-bound commitment + malformed-genome rejection
  dedup     GenomeRegistry keyed by genomeHash: the earliest commit (lowest block) owns a genome; later
            commits of the same genome score 0; commits seen at exactly the same block split the score
  arena     round-robin over the distinct genomes: every pair plays K seeds, each normally and mirrored
            (newMatch opts.mirror swaps the start positions / rng streams, so each side plays both starts)
  calib     every genome also plays the reference bots; that block is a minority share of the score
  score     win rate = (1 - calib_share) * arena win rate + calib_share * bot win rate (in [0, 1])
  digest    sha256 over every match line "A|B|seed|mirror|winner|ticks|digest" in play order:
            two honest validators with the same reveals get the same round digest
"""
from __future__ import annotations

import hashlib
from dataclasses import dataclass, field
from typing import Optional

from . import sim
from .protocol import canonical_skills, verify_reveal

DEFAULT_K = 3
DEFAULT_CALIB_SHARE = 0.2
DEFAULT_CALIB_BOTS = tuple(b["id"] for b in sim.BOTS)
DEFAULT_CALIB_SEEDS = 1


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
    status: str  # 'no-commit' | 'no-reveal' | 'rejected' | 'duplicate' | 'played'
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
    scores: dict  # uid -> score in [0, 1]
    verdicts: list
    matches: list = field(default_factory=list)  # (labelA, labelB, seed, mirror, winner, ticks, digest)
    digest: str = ""
    players: list = field(default_factory=list)  # genome hashes in play order


class GenomeRegistry:
    """genomeHash -> first commit block and the hotkey(s) that committed it at that block."""

    def __init__(self, data: Optional[dict] = None):
        self.first = {k: {"block": int(v["block"]), "hotkeys": list(v["hotkeys"])} for k, v in (data or {}).items()}

    def observe(self, gh: str, hotkey: str, block: int) -> None:
        rec = self.first.get(gh)
        if rec is None or block < rec["block"]:
            self.first[gh] = {"block": block, "hotkeys": [hotkey]}
        elif block == rec["block"] and hotkey not in rec["hotkeys"]:
            rec["hotkeys"].append(hotkey)

    def owners(self, gh: str) -> list:
        rec = self.first.get(gh)
        return list(rec["hotkeys"]) if rec else []

    def to_dict(self) -> dict:
        return self.first


def _play(a, b, seed, mirror, label_a, label_b, rows):
    r = sim.run_match(a, b, seed, {"mirror": True} if mirror else None)
    rows.append((label_a, label_b, seed, int(mirror), r["winner"], r["ticks"], r["digest"]))
    return r["winner"]


def score_round(rseed: int, entries: dict, registry: GenomeRegistry, k: int = DEFAULT_K,
                calib_share: float = DEFAULT_CALIB_SHARE, calib_bots=DEFAULT_CALIB_BOTS,
                calib_seeds: int = DEFAULT_CALIB_SEEDS, dedup: bool = True) -> RoundResult:
    """entries {uid: Entry}. Mutates `registry` with this round's valid commits.
    dedup=False is a counterfactual for the demo only (every valid entry plays as its own fighter)."""
    verdicts, valid = {}, {}
    for uid in sorted(entries):
        e = entries[uid]
        if not e.commitment:
            verdicts[uid] = Verdict(uid, "no-commit")
            continue
        if not e.revealed:
            verdicts[uid] = Verdict(uid, "no-reveal")
            continue
        ok, why = verify_reveal(e.commitment, e.genome, e.skills, e.salt, e.hotkey)
        if not ok:
            verdicts[uid] = Verdict(uid, "rejected", why)
            continue
        gh = sim.genome_hash(e.genome)
        valid[uid] = gh
        registry.observe(gh, e.hotkey, int(e.commit_block or 0))

    # ---- dedup: one fighter per distinct genome, owned by its earliest committer(s)
    owners_of = {}  # gh -> [uid]
    for uid, gh in valid.items():
        if not dedup:
            owners_of["%s:%d" % (gh, uid)] = [uid]
            continue
        owners = registry.owners(gh)
        if entries[uid].hotkey in owners:
            owners_of.setdefault(gh, []).append(uid)
        else:
            rec = registry.first[gh]
            verdicts[uid] = Verdict(uid, "duplicate", "genome %s first committed by %s… at block %d" % (
                gh, rec["hotkeys"][0][:10], rec["block"]), genome_hash=gh)
    players = sorted(owners_of)  # canonical order: by genome hash, independent of uids
    fighters = {}
    for gh in players:
        rep = entries[min(owners_of[gh])]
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

    scores = {uid: 0.0 for uid in entries}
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
            share = wr / len(owners)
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
