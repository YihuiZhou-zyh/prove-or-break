"""Wire protocol for Prove-or-Break.

bittensor SDK 11 removed `bt.Synapse` / `bt.Axon` / `bt.Dendrite`; its replacement is
`bt.http_auth` (the `btauth/1` hotkey-signed HTTP scheme: "the identity layer that
replaced the v10 Axon/Dendrite stack"). So `BreakTask` is a plain, JSON-serialisable
dataclass carried in the body of a btauth-signed HTTP POST to `/break`:

    validator -> miner : request body  = BreakTask (request fields), headers signed by the validator hotkey
    miner -> validator : response body = BreakTask (request + response fields), headers signed by the miner hotkey

Commitment = sha256 over canonical JSON of [task_id, calls, miner_hotkey, salt]. The
validator recomputes it with the miner hotkey taken from the metagraph (never from the
response), so a copied commitment cannot be revealed by another hotkey.
"""
from __future__ import annotations

import hashlib
import json
import secrets
from dataclasses import asdict, dataclass, field
from typing import Optional

PATH = "/break"
MAX_CALLS = 32
MAX_CALL_LEN = 64
PROTOCOL_VERSION = 1
# u64 weights version key sent with set_weights (must be >= the subnet's `weights_version`).
SPEC_VERSION = 100


@dataclass
class BreakTask:
    # validator -> miner
    task_key: str
    variant: int
    task_id: str
    phase: str  # 'commit' | 'reveal'
    deadline: int  # block number after which the validator stops accepting this phase
    version: int = PROTOCOL_VERSION
    # miner -> validator
    commitment: Optional[str] = None  # hex sha256, commit phase
    calls: Optional[list] = None  # action ids, reveal phase
    salt: Optional[str] = None  # reveal phase

    def to_json(self) -> bytes:
        return json.dumps(asdict(self), separators=(",", ":"), ensure_ascii=False).encode()

    @classmethod
    def from_json(cls, raw: bytes) -> "BreakTask":
        d = json.loads(raw)
        if not isinstance(d, dict):
            raise ValueError("BreakTask must be a JSON object")
        known = {f for f in cls.__dataclass_fields__}
        t = cls(**{k: v for k, v in d.items() if k in known})
        t.validate_request()
        return t

    def validate_request(self) -> None:
        if not isinstance(self.task_key, str) or not isinstance(self.task_id, str) or len(self.task_id) > 128:
            raise ValueError("bad task_key/task_id")
        if not isinstance(self.variant, int) or isinstance(self.variant, bool):
            raise ValueError("bad variant")
        if self.phase not in ("commit", "reveal"):
            raise ValueError("phase must be 'commit' or 'reveal'")
        if not isinstance(self.deadline, int):
            raise ValueError("bad deadline")

    def request_only(self) -> "BreakTask":
        return BreakTask(self.task_key, self.variant, self.task_id, self.phase, self.deadline, self.version)


def valid_calls(calls) -> bool:
    return (isinstance(calls, list) and 0 < len(calls) <= MAX_CALLS
            and all(isinstance(c, str) and 0 < len(c) <= MAX_CALL_LEN for c in calls))


def new_salt() -> str:
    return secrets.token_hex(16)


def commitment_of(task_id: str, calls: list, hotkey: str, salt: str) -> str:
    """sha256(canonical_json([task_id, calls, hotkey, salt])) as hex."""
    payload = json.dumps([task_id, list(calls), hotkey, salt], separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(payload.encode()).hexdigest()


def verify_reveal(task_id: str, commitment: Optional[str], calls, salt, hotkey: str) -> tuple:
    """(ok, reason). `hotkey` must be the miner hotkey from the metagraph, not from the response."""
    if not commitment:
        return False, "no commitment in commit phase"
    if not valid_calls(calls):
        return False, "malformed calls"
    if not isinstance(salt, str) or not 8 <= len(salt) <= 128:
        return False, "malformed salt"
    if commitment_of(task_id, calls, hotkey, salt) != commitment:
        return False, "reveal does not match commitment (wrong calls/salt or other hotkey)"
    return True, "ok"
