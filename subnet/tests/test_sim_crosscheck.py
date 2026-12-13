"""Cross-check the Python port (pet/sim.py) against the JS reference (src/pet/sim.js).

1. Every committed fixture record (test/sim.fixtures.json) reproduces winner / ticks / digest exactly.
2. Live: thousands of random matches run in node and in Python must agree exactly
   (PET_XCHECK_N matches, default 3000; random genomes x random skill subsets, vs every bot, bot vs bot,
   rivals, mirror on / off, random tapes).
3. newGenome / genomeHash / rng streams are identical.
"""
import json
import math
import os
import random
import shutil
import subprocess
import tempfile

import pytest

from pet import sim

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
FIXTURES = os.path.join(REPO, "test", "sim.fixtures.json")
JS_SIM = os.path.join(REPO, "src", "pet", "sim.js")
NODE = shutil.which("node")
N_LIVE = int(os.environ.get("PET_XCHECK_N", "3000"))

needs_fixtures = pytest.mark.skipif(not os.path.exists(FIXTURES), reason="test/sim.fixtures.json not found")
needs_node = pytest.mark.skipif(NODE is None or not os.path.exists(JS_SIM), reason="node or src/pet/sim.js not available")


def _opts(m):
    return {"mirror": True} if m.get("mirror") else None


@needs_fixtures
def test_fixture_matches_reproduce():
    with open(FIXTURES, encoding="utf-8") as fh:
        fx = json.load(fh)
    assert len(fx["matches"]) >= 50
    bad = []
    for m in fx["matches"]:
        r = sim.run_match(m["a"], m["b"], m["seed"], _opts(m))
        if (r["winner"], r["ticks"], r["digest"]) != (m["winner"], m["ticks"], m["digest"]):
            bad.append((m.get("note"), r, m["winner"], m["ticks"], m["digest"]))
        rec = dict(m)
        assert sim.verify(rec)
        rec["digest"] = "00000000"
        assert not sim.verify(rec)
    assert not bad, bad


@needs_fixtures
def test_fixture_genome_rng_hash():
    with open(FIXTURES, encoding="utf-8") as fh:
        fx = json.load(fh)
    # newGenome values are only pinned by a fixture file generated from the same sim VERSION (the newborn
    # bias changed once without a VERSION bump; the live node test below covers newGenome either way)
    for g in (fx["newGenome"] if fx.get("version") == sim.SIM_VERSION_VERIFIED else []):
        ng = sim.new_genome(g["seed"])
        assert len(ng) == sim.GENOME_LEN
        assert [sim.fix(x) for x in ng] == g["scaled1e6"]
        assert sim.genome_hash(ng) == g["hash"]
    for r in fx["rng"]:
        q = sim.rng(r["seed"])
        assert [int(q() * 4294967296) for _ in r["firstTimes2pow32"]] == r["firstTimes2pow32"]
    for h in fx["hash"]:
        assert sim.hash_str(h["str"]) == h["hash"]


def test_rivals_loaded():
    assert len(sim.rivals) == 8
    for rv in sim.rivals:
        assert len(rv["fighter"]["genome"]) == sim.GENOME_LEN


# ------------------------------------------------------------------ live cross-check
def _rand_genome(rnd):
    kind = rnd.random()
    if kind < 0.3:
        return sim.new_genome(rnd.randrange(0, 2 ** 32))
    scale = rnd.choice([0.1, 0.5, 1.0, 2.0, 4.0, 8.0])
    return [rnd.gauss(0, scale) for _ in range(sim.GENOME_LEN)]


def _rand_skills(rnd):
    return [s for s in sim.SKILL_IDS if rnd.random() < 0.6]


def _rand_tape(rnd):
    n = rnd.choice([0, 1, 30, 200, 600, 900, 1200])
    tape = []
    for _ in range(n):
        u = rnd.random()
        if u < 0.1:
            rec = [round(rnd.uniform(-2, 2), 4), round(rnd.uniform(-2, 2), 4), rnd.randrange(0, 16)]
        elif u < 0.15:
            rec = [rnd.uniform(-1, 1)]  # short record
        else:
            rec = [round(rnd.uniform(-1, 1), 3), round(rnd.uniform(-1, 1), 3), rnd.choice([0, 0, 0, 1, 2, 4, 3, 7])]
        tape.append(rec)
    return {"kind": "tape", "inputs": tape}


def _rand_fighter(rnd, kinds):
    k = rnd.choice(kinds)
    if k == "net":
        return {"kind": "net", "genome": _rand_genome(rnd), "skills": _rand_skills(rnd)}
    if k == "bot":
        return {"kind": "bot", "id": rnd.choice(sim.BOTS)["id"]}
    if k == "rival":
        return dict(rnd.choice(sim.rivals)["fighter"])
    return _rand_tape(rnd)


def _rand_seed(rnd):
    u = rnd.random()
    if u < 0.05:
        return rnd.choice([0, 1, 2 ** 32 - 1, -1, -12345, 2 ** 32 + 7])
    return rnd.randrange(0, 2 ** 32)


def _build_job(n, seed=20261213):
    rnd = random.Random(seed)
    matches = []
    # guaranteed coverage: every bot vs every bot (both mirror settings), every bot vs random nets
    for a in sim.BOTS:
        for b in sim.BOTS:
            for mirror in (False, True):
                matches.append({"a": {"kind": "bot", "id": a["id"]}, "b": {"kind": "bot", "id": b["id"]},
                                "seed": _rand_seed(rnd), "mirror": mirror})
    for bt in sim.BOTS:
        for _ in range(6):
            net = {"kind": "net", "genome": _rand_genome(rnd), "skills": _rand_skills(rnd)}
            pair = (net, {"kind": "bot", "id": bt["id"]}) if rnd.random() < 0.5 else ({"kind": "bot", "id": bt["id"]}, net)
            matches.append({"a": pair[0], "b": pair[1], "seed": _rand_seed(rnd), "mirror": rnd.random() < 0.5})
    # a pair played normally and as its mirror image (the arena's exact usage)
    while len(matches) < n:
        u = rnd.random()
        if u < 0.45:
            kinds_a, kinds_b = ["net"], ["net"]
        elif u < 0.7:
            kinds_a, kinds_b = ["net"], ["bot"]
        elif u < 0.8:
            kinds_a, kinds_b = ["rival"], ["net", "bot", "rival"]
        elif u < 0.9:
            kinds_a, kinds_b = ["tape"], ["bot", "net", "tape"]
        else:
            kinds_a, kinds_b = ["bot"], ["bot"]
        a, b = _rand_fighter(rnd, kinds_a), _rand_fighter(rnd, kinds_b)
        if rnd.random() < 0.5:
            a, b = b, a
        s = _rand_seed(rnd)
        matches.append({"a": a, "b": b, "seed": s, "mirror": False})
        matches.append({"a": b, "b": a, "seed": s, "mirror": True})
    return {
        "matches": matches[:n],
        "genomeSeeds": [rnd.randrange(0, 2 ** 32) for _ in range(40)] + [0, 1, -1, 2 ** 32 - 1],
        "hashGenomes": [_rand_genome(rnd) for _ in range(40)] + [[0.0] * sim.GENOME_LEN, [-0.0000004] * 5, [1e-7, -1e-7, 123456.789]],
        "rngSeeds": [rnd.randrange(0, 2 ** 32) for _ in range(40)] + [0, 1, -1, 2 ** 32 - 1],
    }


def _run_node(job):
    with tempfile.TemporaryDirectory() as td:
        p = os.path.join(td, "job.json")
        with open(p, "w", encoding="utf-8") as fh:
            json.dump(job, fh)
        res = subprocess.run([NODE, os.path.join(HERE, "js_runner.js"), p], capture_output=True, text=True, check=True,
                             timeout=1800)
    return json.loads(res.stdout)


@needs_node
def test_live_crosscheck_against_js():
    job = _build_job(N_LIVE)
    js = _run_node(job)
    assert js["version"] == sim.SIM_VERSION_VERIFIED, "sim.js VERSION changed: re-run and re-pin " + js["version"]
    diverged = []
    stats = {"out": 0, "time": 0, "mirror": 0}
    for m, want in zip(job["matches"], js["matches"]):
        got = sim.run_match(m["a"], m["b"], m["seed"], _opts(m))
        if got != want:
            diverged.append((m["a"]["kind"], m["b"]["kind"], m["seed"], m.get("mirror"), got, want))
        stats["time" if got["ticks"] == sim.MAX_TICKS else "out"] += 1
        stats["mirror"] += 1 if m.get("mirror") else 0
    assert len(js["matches"]) == len(job["matches"]) == N_LIVE
    assert not diverged, "%d divergences, first: %r" % (len(diverged), diverged[:3])
    # the sample must exercise both endings
    assert stats["out"] > 0 and stats["time"] > 0 and stats["mirror"] > 0
    print("live cross-check: %d matches identical (%r)" % (len(job["matches"]), stats))

    for s, want in zip(job["genomeSeeds"], js["genomes"]):
        g = sim.new_genome(s)
        assert g == want["g"]  # exact double equality
        assert sim.genome_hash(g) == want["h"]
    for g, want in zip(job["hashGenomes"], js["hashes"]):
        assert sim.genome_hash(g) == want
    for s, want in zip(job["rngSeeds"], js["rng"]):
        r = sim.rng(s)
        assert [r() for _ in range(16)] == want


def test_mirror_symmetry_python():
    """Mirror semantics: run_match(B, A, s, mirror) is the exact mirror image of run_match(A, B, s)."""
    rnd = random.Random(7)
    for _ in range(20):
        a = {"kind": "net", "genome": _rand_genome(rnd), "skills": _rand_skills(rnd)}
        b = {"kind": "bot", "id": rnd.choice(sim.BOTS)["id"]}
        s = rnd.randrange(0, 2 ** 32)
        r1 = sim.run_match(a, b, s)
        r2 = sim.run_match(b, a, s, {"mirror": True})
        assert r1["ticks"] == r2["ticks"] and r1["winner"] == 1 - r2["winner"]
