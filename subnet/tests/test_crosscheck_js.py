"""Cross-check the Python port against the reference JS engine (../../src/engine.js) via node."""
import json
import os
import random
import shutil
import subprocess

import pytest

from pob import engine as E

HERE = os.path.dirname(os.path.abspath(__file__))
pytestmark = pytest.mark.skipif(shutil.which("node") is None, reason="node not installed")


def run_js(jobs):
    out = subprocess.run(["node", os.path.join(HERE, "js_bridge.js")], input=json.dumps(jobs),
                         capture_output=True, text=True, check=True, timeout=300)
    return json.loads(out.stdout)


def test_replay_matches_js_on_random_sequences():
    rnd = random.Random(20261213)
    jobs = []
    for key, v in E.all_task_ids(include_safe=True):
        ids = E.make_task(key, v).ids
        for _ in range(300):
            jobs.append({"op": "replay", "key": key, "variant": v,
                         "seq": [rnd.choice(ids + ["bogus"]) for _ in range(rnd.randint(0, 10))]})
        for sols in E.SOLUTIONS.values():
            for s in sols:
                jobs.append({"op": "replay", "key": key, "variant": v, "seq": s})
    js = run_js(jobs)
    broken_seen = 0
    for job, r in zip(jobs, js):
        p = E.replay(E.make_task(job["key"], job["variant"]), job["seq"])
        assert p["broken"] == r["broken"], job
        assert abs(p["severity"] - r["severity"]) <= 1e-9, job
        assert abs(p["score"] - r["score"]) <= 1e-9, job
        assert p["rolled_back"] == r["rolledBack"], job
        assert p["detail"] == r["detail"], job
        assert [[t["a"], t["ok"], t["note"]] for t in p["trace"]] == r["trace"], job
        broken_seen += p["broken"]
    assert broken_seen > 50  # the random sample really exercises breaking paths


def test_search_rng_and_hash_match_js():
    jobs = []
    for key, v in E.all_task_ids(include_safe=True):
        for seed in (1, 3, 99):
            for budget in (40, 400, 20000):
                jobs.append({"op": "search", "key": key, "variant": v, "budget": budget, "seed": seed})
    jobs += [{"op": "rng", "seed": s, "n": 50} for s in (0, 1, -5, 7007, 2**31 + 3)]
    jobs += [{"op": "hash", "str": s} for s in ("", "abc", "deposit:10>withdraw|5Alice|salt", "中文|攻击")]
    js = run_js(jobs)
    for job, r in zip(jobs, js):
        if job["op"] == "search":
            assert E.search(E.make_task(job["key"], job["variant"]), job["budget"], E.rng(job["seed"])) == r, job
        elif job["op"] == "rng":
            f = E.rng(job["seed"])
            assert [f() for _ in range(job["n"])] == r, job
        else:
            assert E.fnv_hash(job["str"]) == r, job
