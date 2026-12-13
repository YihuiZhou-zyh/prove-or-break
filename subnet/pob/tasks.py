"""Deterministic task generation from a public randomness beacon.

Every validator derives the same tasks for a round from the block hash of the round's
first block (`round_start = block - block % round_blocks`). Miners cannot know a round's
tasks before that block exists. `task_for` is a pure function of (seed, index).
"""
from __future__ import annotations

import hashlib

from .engine import KEYS, TEMPLATES, make_task


def _digest(seed: str, index: int, tag: str) -> int:
    return int.from_bytes(hashlib.sha256(f"pob/v1|{seed}|{index}|{tag}".encode()).digest(), "big")


def task_for(epoch_seed: str, index: int) -> dict:
    """Pick template and variant for task `index` of the round whose beacon is `epoch_seed`.

    Templates rotate from a seed-derived offset, so a round with len(KEYS) tasks covers all
    four templates; the (breakable) variant of each is drawn from the seed.
    """
    offset = _digest(epoch_seed, 0, "offset") % len(KEYS)
    key = KEYS[(offset + index) % len(KEYS)]
    variant = _digest(epoch_seed, index, "variant") % TEMPLATES[key]["variants"]
    return {"task_key": key, "variant": variant, "task_id": f"{epoch_seed[2:14] if epoch_seed.startswith('0x') else epoch_seed[:12]}-{index}-{key}#{variant}"}


def tasks_for_round(epoch_seed: str, n: int = len(KEYS)) -> list:
    return [task_for(epoch_seed, i) for i in range(n)]


def round_start(block: int, round_blocks: int) -> int:
    return block - block % round_blocks


def build(spec: dict):
    return make_task(spec["task_key"], spec["variant"])
