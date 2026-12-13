#!/usr/bin/env python3
"""Whole Pet Arena rounds with NO chain: in-process miners, validators running the real scoring path,
and a one-epoch Yuma-style consensus to show who earns what.

Miners (uid: name, behaviour)
  1 Trainer-Big    honest, trains 12 generations per round
  2 Trainer-Mid    honest, trains 3 generations per round
  3 Trainer-Small  honest, trains 1 generation per round
  4 Copycat        reveals Trainer-Big's genome from the previous round under its own hotkey
  5 Cheater        garbage: wrong length / NaN / huge weights / a reveal that does not open its commitment
Validators (stake)
  A Honest-A (40)  replays every match
  B Honest-B (30)  replays every match (must reach the same round digest as A)
  L Lazy (30)      skips the replay and reports uniform weights over all miners

Round seed = sha256("demo-round-<i>") in place of a block hash. Usage: local_demo.py [rounds]
"""
from __future__ import annotations

import hashlib
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from pet import sim  # noqa: E402
from pet.protocol import commitment_of, new_salt  # noqa: E402
from pet.scoring import Entry, GenomeRegistry, round_seed, score_round, update_moving_average  # noqa: E402
from pet.trainer import Trainer  # noqa: E402

HONEST = [(1, "Trainer-Big", 12), (2, "Trainer-Mid", 3), (3, "Trainer-Small", 1)]
NAMES = {1: "Trainer-Big", 2: "Trainer-Mid", 3: "Trainer-Small", 4: "Copycat", 5: "Cheater"}
BUDGET = {1: "12 gen/rd", 2: "3 gen/rd", 3: "1 gen/rd", 4: "0 (copies)", 5: "0 (garbage)"}
HK = {uid: "5Demo" + hashlib.sha256(n.encode()).hexdigest()[:43] for uid, n in NAMES.items()}
VALIDATORS = [("Honest-A", 40.0, False), ("Honest-B", 30.0, False), ("Lazy", 30.0, True)]
ALPHA = 0.5
KAPPA = 0.5


def entry_for(uid, genome, skills, block, reveal_genome=None):
    salt = new_salt()
    e = Entry(HK[uid], commitment_of(genome, skills, HK[uid], salt) if len(genome) == sim.GENOME_LEN and all(
        isinstance(x, float) and math.isfinite(x) for x in genome) else hashlib.sha256(repr(genome).encode()).hexdigest(),
        block, list(reveal_genome if reveal_genome is not None else genome), list(skills), salt, True)
    return e


def garbage(i, rnd_genome):
    kind = i % 4
    if kind == 0:
        return "wrong length", rnd_genome[:-1], None
    if kind == 1:
        g = list(rnd_genome)
        g[5] = math.nan
        return "NaN weight", g, None
    if kind == 2:
        return "huge weights", [x * 1e6 for x in rnd_genome], None
    return "reveal != commitment", rnd_genome, sim.new_genome(999)


def yuma_epoch(weights_by_val: dict, stakes: dict, miners: list) -> tuple:
    """One-epoch Yuma-lite: stake-weighted median consensus per miner (kappa 0.5), clip each validator's
    weights to it, incentive = stake-weighted clipped weights, dividends = sum_j incentive_j * bond share_ij."""
    total = sum(stakes.values())
    cons = {}
    for j in miners:
        ws = sorted(((weights_by_val[v].get(j, 0.0), stakes[v]) for v in weights_by_val), reverse=True)
        acc, c = 0.0, 0.0
        for w, s in ws:
            acc += s
            if acc / total >= KAPPA:
                c = w
                break
        cons[j] = c
    clipped = {v: {j: min(weights_by_val[v].get(j, 0.0), cons[j]) for j in miners} for v in weights_by_val}
    rank = {j: sum(stakes[v] * clipped[v][j] for v in clipped) for j in miners}
    rt = sum(rank.values()) or 1.0
    inc = {j: rank[j] / rt for j in miners}
    bonds = {j: {v: stakes[v] * clipped[v][j] for v in clipped} for j in miners}
    div = {v: 0.0 for v in clipped}
    for j in miners:
        bt = sum(bonds[j].values())
        for v in clipped:
            if bt > 0:
                div[v] += inc[j] * bonds[j][v] / bt
    vtrust = {v: sum(clipped[v].values()) for v in clipped}
    return inc, div, vtrust


def normalize(d):
    t = sum(v for v in d.values() if v > 0)
    return {k: (v / t if t > 0 else 0.0) for k, v in d.items()}


def main(rounds: int = 4):
    trainers = {uid: Trainer(None, list(sim.SKILL_IDS), seed=uid * 1000 + 7) for uid, _, _ in HONEST}
    regs = {name: GenomeRegistry() for name, _, _ in VALIDATORS}
    reg_nodedup = GenomeRegistry()
    ma = {name: {} for name, _, _ in VALIDATORS}
    ma_nodedup = {}
    stakes = {name: s for name, s, _ in VALIDATORS}
    miners = sorted(NAMES)
    cum_inc = {j: 0.0 for j in miners}
    cum_div = {name: 0.0 for name in stakes}
    cum_inc_nodedup = {j: 0.0 for j in miners}
    prev_big = None
    last = None
    for i in range(rounds):
        for uid, _, gens in HONEST:  # training between rounds (compute budget)
            for _ in range(gens):
                trainers[uid].step()
        rs = round_seed(hashlib.sha256(f"demo-round-{i}".encode()).hexdigest())
        block = 100 * i + 1
        entries = {uid: entry_for(uid, list(trainers[uid].genome), list(trainers[uid].skills), block) for uid, _, _ in HONEST}
        if prev_big is not None:
            entries[4] = entry_for(4, prev_big, list(sim.SKILL_IDS), block)
        else:
            entries[4] = Entry(HK[4])  # nothing to copy yet: no commit
        what, g, reveal = garbage(i, sim.new_genome(5000 + i))
        entries[5] = entry_for(5, g, list(sim.SKILL_IDS), block, reveal)
        prev_big = list(trainers[1].genome)

        weights, digests, results = {}, {}, {}
        for name, _, lazy in VALIDATORS:
            if lazy:  # no replay at all
                weights[name] = {j: 1.0 / len(miners) for j in miners}
                digests[name] = "(skipped)"
                continue
            res = score_round(rs, entries, regs[name])
            results[name] = res
            digests[name] = res.digest
            ma[name] = update_moving_average(ma[name], res.scores, ALPHA)
            weights[name] = normalize({j: ma[name].get(j, 0.0) for j in miners})
        cf = score_round(rs, entries, reg_nodedup, dedup=False)
        ma_nodedup = update_moving_average(ma_nodedup, cf.scores, ALPHA)
        inc, div, vtrust = yuma_epoch(weights, stakes, miners)
        inc_cf, _, _ = yuma_epoch({"Honest-A": normalize({j: ma_nodedup.get(j, 0.0) for j in miners})},
                                  {"Honest-A": 1.0}, miners)
        for j in miners:
            cum_inc[j] += inc[j]
            cum_inc_nodedup[j] += inc_cf[j]
        for v in div:
            cum_div[v] += div[v]
        res = results["Honest-A"]
        print(f"round {i}: seed {rs}, {len(res.players)} distinct genomes, {len(res.matches)} matches, cheater sends: {what}")
        print(f"  round digest  Honest-A {digests['Honest-A'][:16]}…  Honest-B {digests['Honest-B'][:16]}…  "
              f"{'IDENTICAL' if digests['Honest-A'] == digests['Honest-B'] else 'DIFFERENT'}   Lazy {digests['Lazy']}")
        for v in res.verdicts:
            if v.status == "played":
                print(f"  {NAMES[v.uid]:<14} genome {v.genome_hash}  arena {v.arena_wins:>2}/{v.arena_games:<2} bots {v.bot_wins:>2}/{v.bot_games:<2}"
                      f" -> win rate {v.win_rate:.3f}")
            else:
                print(f"  {NAMES[v.uid]:<14} {v.status.upper():<10} {v.reason}")
        print(f"  validator trust: " + ", ".join(f"{k} {vtrust[k]:.3f}" for k in vtrust))
        last = (weights, inc, div, vtrust)

    weights, inc, div, vtrust = last
    print()
    print(f"after {rounds} rounds (moving average alpha {ALPHA}; Yuma-lite consensus kappa {KAPPA}, one epoch per round)")
    print(f"{'miner':<15}{'budget':<13}{'Honest-A w':>11}{'Lazy w':>8}{'incentive':>10}{'cum. incentive':>15}{'| no-dedup cum.':>16}")
    for j in miners:
        print(f"{NAMES[j]:<15}{BUDGET[j]:<13}{weights['Honest-A'][j]:>11.3f}{weights['Lazy'][j]:>8.3f}{inc[j]:>10.3f}"
              f"{cum_inc[j] / rounds:>15.3f}{cum_inc_nodedup[j] / rounds:>16.3f}")
    print()
    print(f"{'validator':<12}{'stake share':>12}{'vtrust':>8}{'dividend share':>16}")
    tot_s = sum(stakes.values())
    for v in stakes:
        print(f"{v:<12}{stakes[v] / tot_s:>12.2f}{vtrust[v]:>8.3f}{cum_div[v] / rounds:>16.3f}")
    return cum_inc, cum_div


if __name__ == "__main__":
    main(int(sys.argv[1]) if len(sys.argv) > 1 else 4)
