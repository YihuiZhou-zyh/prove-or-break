"""Honest miner training: a simple (1 + lambda) evolution strategy on top of the Python sim.

Per generation: the parent and LAMBDA mutated children play the same matches (common random numbers)
against the next ladder bot, the bot below it, three pre-trained rival pets (sim.rivals, up to the pet's
ladder level + 2) and one of the pet's own former best genomes (hall of fame).
A child replaces the parent only if its fitness is higher. The compute knob is the number of generations.
Fitness per match: win = 100 + 40 * speed bonus, loss = 30 * (ticks survived / MAX_TICKS),
plus 10 * (how much closer to the centre than the opponent at the end).
"""
from __future__ import annotations

import json
import math
import os
import random
import tempfile

from . import sim

LAMBDA = 6
MATCHES = 8  # 0-2 vs target bot, 3 vs the bot below, 4-6 vs pre-trained rival pets, 7 vs a hall-of-fame snapshot
FAME_MAX = 4


def match_fitness(st, me: int) -> float:
    won = st.winner == me
    p, q = st.pets[me], st.pets[1 - me]
    rp = min(math.sqrt(p.x * p.x + p.y * p.y), sim.RING_R)
    rq = min(math.sqrt(q.x * q.x + q.y * q.y), sim.RING_R)
    t = st.t / sim.MAX_TICKS
    sc = 100 + 40 * (1 - t) if won else 30 * t
    return sc + 10 * (rq - rp) / sim.RING_R


class Trainer:
    def __init__(self, genome=None, skills=None, seed: int = 0, sigma: float = 0.25):
        self.genome = list(genome) if genome and len(genome) == sim.GENOME_LEN else sim.new_genome(seed)
        self.skills = list(skills if skills is not None else sim.SKILL_IDS)
        self.rnd = random.Random(seed)
        self.sigma = sigma
        self.target = 0  # index of the ladder bot it is currently trying to beat
        self.fame = [list(self.genome)]
        self.gen = 0
        self.fitness = 0.0
        self.stall = 0

    def _fighter(self, g):
        return {"kind": "net", "genome": g, "skills": self.skills}

    def _eval(self, g, seeds, opps) -> float:
        f = self._fighter(g)
        tot = 0.0
        for j, (s, o) in enumerate(zip(seeds, opps)):
            if j & 1:
                st = sim.play_headless(o, f, s)
                tot += match_fitness(st, 1)
            else:
                st = sim.play_headless(f, o, s)
                tot += match_fitness(st, 0)
        return tot / len(seeds)

    def step(self) -> dict:
        r = self.rnd
        n = len(sim.BOTS)
        tgt = {"kind": "bot", "id": sim.BOTS[self.target]["id"]}
        below = {"kind": "bot", "id": sim.BOTS[max(0, self.target - 1)]["id"]}
        fame = self._fighter(r.choice(self.fame))
        # sparring pets: the arena is pet vs pet, so most of the signal comes from other trained brains
        top = min(len(sim.rivals), 2 + self.target)
        riv = [sim.rivals[r.randrange(top)]["fighter"] for _ in range(3)]
        opps = [tgt, tgt, tgt, below] + riv + [fame]
        base = r.randrange(0, 2 ** 31)
        seeds = [(base + j * 101) & sim.M for j in range(MATCHES)]
        parent_fit = self._eval(self.genome, seeds, opps)
        best, best_fit = None, parent_fit
        for c in range(LAMBDA):
            sig = self.sigma * (1 if c < LAMBDA // 2 else 0.4)
            sparse = c & 1
            child = list(self.genome)
            for k in range(sim.GENOME_LEN):
                z = r.gauss(0, 1)
                if sparse:
                    if r.random() < 0.1:
                        child[k] += z * sig * 2.5
                else:
                    child[k] += z * sig
                child[k] = max(-16.0, min(16.0, child[k]))
            fit = self._eval(child, seeds, opps)
            if fit > best_fit:
                best, best_fit = child, fit
        improved = best is not None
        if improved:
            self.genome = best
            self.sigma = min(0.6, self.sigma * 1.1)
            self.stall = 0
        else:
            self.sigma = max(0.08, self.sigma * 0.96)
            self.stall += 1
            if self.stall >= 15:
                self.sigma, self.stall = 0.5, 0
        # ladder: beat the target bot in 3 of 4 fresh games -> move up, keep a hall-of-fame snapshot
        if self.target < n - 1:
            f = self._fighter(self.genome)
            wins = 0
            for j in range(4):
                s = (base + 7919 + j * 31) & sim.M
                if j & 1:
                    wins += sim.run_match(tgt, f, s)["winner"] == 1
                else:
                    wins += sim.run_match(f, tgt, s)["winner"] == 0
            if wins >= 3:
                self.target += 1
                self.fame.append(list(self.genome))
                if len(self.fame) > FAME_MAX:
                    self.fame.pop(0)
        self.gen += 1
        self.fitness = best_fit
        return {"gen": self.gen, "fitness": best_fit, "improved": improved, "target": self.target, "sigma": self.sigma}

    # ------------------------------------------------------------ persistence
    def to_dict(self) -> dict:
        return {"genome": self.genome, "skills": self.skills, "gen": self.gen, "target": self.target,
                "sigma": self.sigma, "fame": self.fame, "genome_hash": sim.genome_hash(self.genome),
                "sim": sim.SIM_VERSION_VERIFIED}

    def save(self, path: str) -> None:
        d = os.path.dirname(os.path.abspath(path))
        os.makedirs(d, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=d, suffix=".tmp")
        with os.fdopen(fd, "w") as fh:
            json.dump(self.to_dict(), fh)
        os.replace(tmp, path)

    @classmethod
    def load(cls, path: str, seed: int = 0) -> "Trainer":
        with open(path) as fh:
            d = json.load(fh)
        t = cls(d["genome"], d.get("skills"), seed)
        t.gen, t.target, t.sigma = int(d.get("gen", 0)), int(d.get("target", 0)), float(d.get("sigma", 0.25))
        t.fame = [list(g) for g in d.get("fame") or [t.genome]]
        return t


def load_game_export(path: str, default_skills=None) -> tuple:
    """(genome, skills) from a pet exported from the web game.

    Accepts: a bare JSON array of GENOME_LEN numbers; {"genome": [...], "skills": [...]};
    or the game's whole saved state {"pet": {"genome": [...], "skills": [...]}, ...}.
    """
    with open(path, encoding="utf-8") as fh:
        d = json.load(fh)
    skills = list(default_skills if default_skills is not None else sim.SKILL_IDS)
    if isinstance(d, dict) and isinstance(d.get("pet"), dict):
        d = d["pet"]
    if isinstance(d, dict):
        if "skills" in d and isinstance(d["skills"], list):
            skills = d["skills"]
        d = d.get("genome")
    if not isinstance(d, list):
        raise ValueError("no genome array found in " + os.path.basename(path))
    return [float(x) for x in d], skills
