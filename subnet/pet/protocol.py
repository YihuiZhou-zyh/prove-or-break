"""Wire protocol for the Pet Arena subnet.

bittensor SDK 11 removed `bt.Synapse` / `bt.Axon` / `bt.Dendrite`; its replacement is `bt.http_auth`
(the `btauth/1` hotkey-signed HTTP scheme). So `ArenaEntry` is a plain JSON dataclass carried in the body
of a btauth-signed HTTP POST to `/arena`:

    validator -> miner : request  (round_id, phase, deadline), headers signed by the validator hotkey
    miner -> validator : response (+ commitment | genome, skills, salt), headers signed by the miner hotkey

Commitment = sha256( genome_bytes(genome, skills) || hotkey (utf-8) || salt (utf-8) ), hex.
genome_bytes is canonical: b"petarena-genome-v1" + 1 byte skill mask + GENOME_LEN little-endian float64.
The validator recomputes it with the miner hotkey from the metagraph (never from the response), so a
copied commitment cannot be revealed under another hotkey.
"""
from __future__ import annotations

import hashlib
import json
import math
import re
import secrets
import struct
from dataclasses import asdict, dataclass
from typing import Optional

from . import sim

PATH = "/arena"
PROTOCOL_VERSION = 1
# u64 weights version key sent with set_weights (must be >= the subnet's `weights_version`).
SPEC_VERSION = 110
GENOME_ABS_MAX = 64.0  # sane range for a weight (trained rivals stay below 12)
GENOME_TAG = b"petarena-genome-v1"
_COMMITMENT = re.compile(r"[0-9a-f]{64}")
_ROUND_ID = re.compile(r"r(0|[1-9][0-9]{0,15})")


@dataclass
class ArenaEntry:
    # validator -> miner
    round_id: str
    phase: str  # 'commit' | 'reveal'
    deadline: int  # commit phase: last block of the commit window; reveal phase: last block of the round
    version: int = PROTOCOL_VERSION
    # miner -> validator
    commitment: Optional[str] = None  # hex sha256, commit phase (and echoed in reveal)
    genome: Optional[list] = None  # GENOME_LEN floats, reveal phase
    skills: Optional[list] = None  # subset of ['dash', 'brace', 'feint'], reveal phase
    salt: Optional[str] = None  # reveal phase

    def to_json(self) -> bytes:
        return json.dumps(asdict(self), separators=(",", ":"), allow_nan=False).encode()

    @classmethod
    def from_json(cls, raw: bytes) -> "ArenaEntry":
        d = json.loads(raw, parse_constant=lambda c: float(c))
        if not isinstance(d, dict):
            raise ValueError("ArenaEntry must be a JSON object")
        known = set(cls.__dataclass_fields__)
        e = cls(**{k: v for k, v in d.items() if k in known})
        e.validate_request()
        return e

    def validate_request(self) -> None:
        if not isinstance(self.round_id, str) or not 0 < len(self.round_id) <= 64:
            raise ValueError("bad round_id")
        if self.phase not in ("commit", "reveal"):
            raise ValueError("phase must be 'commit' or 'reveal'")
        if not isinstance(self.deadline, int) or isinstance(self.deadline, bool):
            raise ValueError("bad deadline")
        if self.commitment is not None and not (isinstance(self.commitment, str) and _COMMITMENT.fullmatch(self.commitment)):
            raise ValueError("bad commitment")

    def request_only(self) -> "ArenaEntry":
        return ArenaEntry(self.round_id, self.phase, self.deadline, self.version)


def round_start_of(round_id: str) -> Optional[int]:
    """First block named by a round id ('r<block>'), or None when it is not one."""
    m = _ROUND_ID.fullmatch(round_id)
    return int(m.group(1)) if m else None


def check_genome(genome, skills) -> tuple:
    """(ok, reason). Rejects wrong length, non-numbers, non-finite or out-of-range weights, bad skill lists."""
    if not isinstance(genome, list):
        return False, "genome is not a list"
    if len(genome) != sim.GENOME_LEN:
        return False, f"genome length {len(genome)} != {sim.GENOME_LEN}"
    for x in genome:
        if isinstance(x, bool) or not isinstance(x, (int, float)):
            return False, "genome holds a non-number"
        if abs(x) > GENOME_ABS_MAX:  # first: a huge int overflows math.isfinite
            return False, f"genome value outside +-{GENOME_ABS_MAX}"
        if not math.isfinite(x):
            return False, "genome holds a non-finite value"
    if not isinstance(skills, list) or len(skills) > 3 or len(set(map(str, skills))) != len(skills):
        return False, "skills must be a list of distinct skill ids"
    for s in skills:
        if s not in sim.SKILL_IDS:
            return False, f"unknown skill {s!r}"
    return True, "ok"


def canonical_skills(skills) -> list:
    return [s for s in sim.SKILL_IDS if s in skills]


def genome_bytes(genome, skills) -> bytes:
    mask = sim.skill_mask({"kind": "net", "skills": list(skills)})
    return GENOME_TAG + bytes([mask]) + struct.pack("<%dd" % sim.GENOME_LEN, *[float(x) for x in genome])


def new_salt() -> str:
    return secrets.token_hex(16)


def commitment_of(genome, skills, hotkey: str, salt: str) -> str:
    h = hashlib.sha256()
    h.update(genome_bytes(genome, skills))
    h.update(hotkey.encode())
    h.update(salt.encode())
    return h.hexdigest()


def verify_reveal(commitment: Optional[str], genome, skills, salt, hotkey: str) -> tuple:
    """(ok, reason). `hotkey` must be the miner hotkey from the metagraph, not from the response."""
    if not commitment:
        return False, "no commitment in commit phase"
    ok, why = check_genome(genome, skills)
    if not ok:
        return False, "malformed genome: " + why
    if not isinstance(salt, str) or not salt.isascii() or not 8 <= len(salt) <= 128:
        return False, "malformed salt"
    if commitment_of(genome, skills, hotkey, salt) != commitment:
        return False, "reveal does not match commitment (other genome/salt, or other hotkey)"
    return True, "ok"
