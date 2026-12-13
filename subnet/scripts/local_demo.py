#!/usr/bin/env python3
"""Whole Prove-or-Break rounds with NO chain: in-process miners + the validator's real scoring path.

Miners
  DeepFuzz   honest, search budget 20000
  MidAgent   honest, search budget 400
  QuickScan  honest, search budget 40
  CopyHash   copycat: submits DeepFuzz's commitment as its own, then reveals DeepFuzz's calls+salt
  CopyLate   copycat: commits to a guess, then (after seeing DeepFuzz's reveal) reveals DeepFuzz's calls with its own salt
  Spammer    commits honestly to 3 random calls (a fabricated 'exploit')

The beacon is sha256("demo-round-<i>") in place of a block hash. The second table re-scores the
same rounds with commit-reveal switched off (validator accepts any reveal) to show what it prevents.
"""
from __future__ import annotations

import hashlib
import os
import random
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from pob import engine  # noqa: E402
from pob.protocol import commitment_of, new_salt  # noqa: E402
from pob.scoring import score_round, update_moving_average  # noqa: E402
from pob.tasks import build, tasks_for_round  # noqa: E402

MINERS = [  # uid, name, kind, budget
    (0, "DeepFuzz", "search", 20000),
    (1, "MidAgent", "search", 400),
    (2, "QuickScan", "search", 40),
    (3, "CopyHash", "copy-hash", 0),
    (4, "CopyLate", "copy-late", 0),
    (5, "Spammer", "spam", 0),
]
HOTKEYS = {uid: "5Demo" + hashlib.sha256(name.encode()).hexdigest()[:43] for uid, name, _, _ in MINERS}


def play_round(i: int, rand: random.Random):
    seed = "0x" + hashlib.sha256(f"demo-round-{i}".encode()).hexdigest()
    specs = tasks_for_round(seed)
    commits, reveals = {}, {}
    for spec in specs:
        tid, task = spec["task_id"], build(spec)
        honest = {}
        for uid, name, kind, budget in MINERS:  # ---- commit phase
            hk = HOTKEYS[uid]
            if kind == "search":
                s = int.from_bytes(hashlib.sha256((tid + hk).encode()).digest()[:4], "big")
                r = engine.search(task, budget, engine.rng(s))
                if r["seq"]:
                    salt = new_salt()
                    honest[uid] = (r["seq"], salt)
                    commits.setdefault(uid, {})[tid] = commitment_of(tid, r["seq"], hk, salt)
                    reveals.setdefault(uid, {})[tid] = (r["seq"], salt)
            elif kind == "spam":
                calls = [rand.choice(task.ids) for _ in range(3)]
                salt = new_salt()
                commits.setdefault(uid, {})[tid] = commitment_of(tid, calls, hk, salt)
                reveals.setdefault(uid, {})[tid] = (calls, salt)
            elif kind == "copy-hash" and 0 in commits and tid in commits[0]:
                commits.setdefault(uid, {})[tid] = commits[0][tid]  # it can see DeepFuzz's commitment
            elif kind == "copy-late":
                guess, salt = [rand.choice(task.ids) for _ in range(2)], new_salt()
                commits.setdefault(uid, {})[tid] = commitment_of(tid, guess, hk, salt)
        # ---- reveal phase: copycats obtain DeepFuzz's revealed calls (worst case: reveals leak instantly)
        if 0 in honest:
            calls, salt = honest[0]
            reveals.setdefault(3, {})[tid] = (calls, salt)
            reveals.setdefault(4, {})[tid] = (calls, new_salt())
    return specs, commits, reveals


def no_commit_reveal(commits, reveals):
    """Counterfactual: the validator accepts any reveal (recompute commitments from the reveals)."""
    fake = {uid: {tid: commitment_of(tid, c, HOTKEYS[uid], s) for tid, (c, s) in per.items()} for uid, per in reveals.items()}
    return fake


def main(rounds: int = 10):
    rand = random.Random(7)
    ma_on, ma_off = {}, {}
    tot_on = {uid: 0.0 for uid in HOTKEYS}
    tot_off = {uid: 0.0 for uid in HOTKEYS}
    rejected = {uid: 0 for uid in HOTKEYS}
    first = None
    for i in range(rounds):
        specs, commits, reveals = play_round(i, rand)
        rs_on, verdicts = score_round(specs, HOTKEYS, commits, reveals)
        rs_off, _ = score_round(specs, HOTKEYS, no_commit_reveal(commits, reveals), reveals)
        ma_on, ma_off = update_moving_average(ma_on, rs_on, 0.3), update_moving_average(ma_off, rs_off, 0.3)
        for uid in HOTKEYS:
            tot_on[uid] += rs_on[uid]
            tot_off[uid] += rs_off[uid]
        for v in verdicts:
            rejected[v.uid] += v.status == "bad-reveal"
        if first is None:
            first = (specs, verdicts)

    specs, verdicts = first
    print("Round 0 tasks:", ", ".join(s["task_id"] for s in specs))
    print("Round 0 verdicts (validator scoring path):")
    for v in verdicts:
        name = MINERS[v.uid][1]
        if v.status == "replayed":
            print(f"  {name:<9} {v.task_id:<28} replay broken={str(v.broken):<5} score={v.score:.3f} share={v.share:.3f} {v.calls}")
        elif v.status == "bad-reveal":
            print(f"  {name:<9} {v.task_id:<28} REJECTED: {v.reason}")
        elif v.status == "no-commit":
            print(f"  {name:<9} {v.task_id:<28} no commitment (found nothing)")
    print()
    s_on, s_off = sum(tot_on.values()) or 1, sum(tot_off.values()) or 1
    print(f"{rounds} rounds x {len(specs)} tasks | weight share = cumulative score / total")
    print(f"{'miner':<10}{'kind':<11}{'budget':>7} {'rejected':>9} {'score':>8} {'share':>7} {'moving avg':>11} || {'no-CR score':>11} {'no-CR share':>11}")
    for uid, name, kind, budget in MINERS:
        print(f"{name:<10}{kind:<11}{budget:>7} {rejected[uid]:>9} {tot_on[uid]:>8.3f} {tot_on[uid] / s_on:>7.1%} "
              f"{ma_on.get(uid, 0):>11.4f} || {tot_off[uid]:>11.3f} {tot_off[uid] / s_off:>11.1%}")
    cheat = (tot_on[3] + tot_on[4] + tot_on[5]) / s_on
    print(f"\ncopycats+spammer share with commit-reveal: {cheat:.1%}; without: {(tot_off[3] + tot_off[4] + tot_off[5]) / s_off:.1%}")
    return tot_on, tot_off


if __name__ == "__main__":
    main(int(sys.argv[1]) if len(sys.argv) > 1 else 10)
