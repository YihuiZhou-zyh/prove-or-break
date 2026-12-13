"""Validator scoring path, shared by neurons/validator.py and scripts/local_demo.py.

Per task: every miner whose reveal matches its own (hotkey-bound) commitment is replayed
with engine.replay. Miners whose replay breaks the invariant are the task's finders; each
finder gets `score / len(finders)` (equal split among everyone who broke the same task,
as in engine.js runEpoch). A round's score per uid is the mean over the round's tasks.
"""
from __future__ import annotations

from dataclasses import dataclass, field

from . import engine
from .protocol import verify_reveal
from .tasks import build


@dataclass
class Verdict:
    uid: int
    task_id: str
    status: str  # 'no-commit' | 'no-reveal' | 'bad-reveal' | 'replayed'
    reason: str = ""
    broken: bool = False
    severity: float = 0.0
    score: float = 0.0
    share: float = 0.0
    calls: list = field(default_factory=list)


def score_round(task_specs: list, hotkeys: dict, commits: dict, reveals: dict) -> tuple:
    """hotkeys {uid: ss58}; commits {uid: {task_id: hex}}; reveals {uid: {task_id: (calls, salt)}}.

    Returns (round_scores {uid: float in [0,1]}, verdicts [Verdict]).
    """
    verdicts = []
    totals = {uid: 0.0 for uid in hotkeys}
    for spec in task_specs:
        tid = spec["task_id"]
        task = build(spec)
        found = []
        for uid, hk in hotkeys.items():
            c = commits.get(uid, {}).get(tid)
            r = reveals.get(uid, {}).get(tid)
            if not c:
                verdicts.append(Verdict(uid, tid, "no-commit"))
                continue
            if r is None:
                verdicts.append(Verdict(uid, tid, "no-reveal"))
                continue
            calls, salt = r
            ok, why = verify_reveal(tid, c, calls, salt, hk)
            if not ok:
                verdicts.append(Verdict(uid, tid, "bad-reveal", why, calls=list(calls or [])[:8]))
                continue
            res = engine.replay(task, calls)
            v = Verdict(uid, tid, "replayed", res["detail"], res["broken"], float(res["severity"]), float(res["score"]), calls=list(calls))
            verdicts.append(v)
            if res["broken"] and res["score"] > 0:
                found.append(v)
        for v in found:
            v.share = v.score / len(found)
            totals[v.uid] += v.share
    n = max(1, len(task_specs))
    return {uid: s / n for uid, s in totals.items()}, verdicts


def update_moving_average(scores: dict, round_scores: dict, alpha: float) -> dict:
    out = dict(scores)
    for uid, s in round_scores.items():
        out[uid] = alpha * s + (1 - alpha) * out.get(uid, 0.0)
    return out
