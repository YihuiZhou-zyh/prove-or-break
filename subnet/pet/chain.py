"""Thin chain-access layer over the bittensor SDK 11 API, plus an offline MockChain.

Real path (`ChainIO`), all verified against the installed SDK source:
  - bt.Subtensor(network)                      blocking client ('finney' | 'test' | 'local' | ws://...)
  - .block / .block_info(n).hash               current block, beacon block hash
  - .subnets.metagraph(netuid, commitments=False) -> Metagraph (neurons: uid, hotkey, axon 'ip:port', validator_permit, total_stake)
  - .subnets.subnet_hyperparameters(netuid)    flat dict: weights_rate_limit, weights_version, commit_reveal_weights_enabled, tempo, ...
  - .execute(bt.ServeAxon(netuid, ip, port), wallet)            publish the miner endpoint (hotkey-signed)
  - .execute(bt.SetWeights(netuid, weights={uid: w}, version_key), wallet)
        SetWeights conforms weights to the subnet limits, preflights registration and the
        weights rate limit, and picks plaintext set_weights or timelocked commit-reveal
        (auto-revealed by the chain at the drand round) from the subnet's on-chain setting.

MockChain reads a JSON metagraph file and fakes blocks from wall-clock time; used for the
offline localhost round trip (no wallet, no funds, no network).
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import time
from dataclasses import dataclass
from typing import Optional

log = logging.getLogger("pet.chain")


@dataclass
class NeuronView:
    uid: int
    hotkey: str
    axon: Optional[str]  # 'ip:port' or None
    validator_permit: bool
    stake: float  # total stake in the subnet's units (alpha), as a float


def hotkey_ss58(signer) -> str:
    """ss58 of a bt.Wallet's hotkey, or of a raw Keypair."""
    hk = getattr(signer, "hotkey", None)
    if hk is not None and hasattr(hk, "ss58_address"):
        return hk.ss58_address
    return signer.ss58_address


class ChainIO:
    def __init__(self, network: str):
        import bittensor as bt

        self.bt = bt
        self.sub = bt.Subtensor(network)
        self.network = network

    def block(self) -> int:
        return int(self.sub.block)

    def final_block(self) -> int:
        return int(self.sub.finalized_block)

    def block_hash(self, n: int) -> str:
        info = self.sub.block_info(n)
        if info is None or not info.hash:
            raise RuntimeError(f"no hash for block {n}")
        return str(info.hash)

    def block_time(self) -> float:
        return float(self.sub.block_time())

    def neurons(self, netuid: int) -> list:
        mg = self.sub.subnets.metagraph(netuid, commitments=False)
        if mg is None:
            raise RuntimeError(f"subnet {netuid} does not exist on {self.network}")
        return [NeuronView(n.uid, n.hotkey, n.axon, bool(n.validator_permit), n.total_stake.rao / 1e9) for n in mg.neurons]

    def hyperparams(self, netuid: int) -> dict:
        return self.sub.subnets.subnet_hyperparameters(netuid) or {}

    def serve_axon(self, wallet, netuid: int, ip: str, port: int):
        res = self.sub.execute(self.bt.ServeAxon(netuid=netuid, ip=ip, port=port), wallet)
        return res.raise_for_failure()

    def set_weights(self, wallet, netuid: int, weights: dict, version_key: int):
        intent = self.bt.SetWeights(netuid=netuid, weights=weights, version_key=version_key)
        try:
            return self.sub.execute(intent, wallet, retries=2).raise_for_failure()
        except Exception as e:
            # SDK 11's SetWeights preflight reads storage (e.g. SubtensorModule.SubnetEpochConsensus) that older
            # runtimes such as the current subtensor-localnet image (spec 424) do not have. Fall back to the
            # plain legacy `set_weights` extrinsic there; it cannot do timelocked commit-reveal.
            if "not found" not in str(e) or type(e).__name__ not in ("StorageFunctionNotFound", "ChainError", "RpcError"):
                raise
            log.warning("SetWeights intent unsupported by this runtime (%s); using legacy set_weights extrinsic", e)
            return self._legacy_set_weights(wallet, netuid, weights, version_key)

    def _legacy_set_weights(self, wallet, netuid: int, weights: dict, version_key: int):
        from bittensor.intents.weights import clip_to_max_weight, normalize

        hp = self.hyperparams(netuid)
        if hp.get("commit_reveal_weights_enabled"):
            raise RuntimeError("commit-reveal is enabled on this subnet but the runtime is too old for the SDK's "
                               "timelocked path; disable it (btcli sudo set --param commit_reveal_weights_enabled --value false)")
        uids = sorted(int(u) for u in weights)
        vals = [float(weights[u]) for u in uids]
        limit = int(hp.get("max_weights_limit") or 65535)
        if limit < 65535 and len(uids) > 1:
            vals = clip_to_max_weight(vals, limit / 65535)
        dests, u16 = normalize(uids, vals)
        call = self.bt.calls.SubtensorModule.set_weights(netuid=netuid, dests=dests, weights=u16, version_key=version_key)
        return self.sub.submit_call(call, wallet, signer="hotkey").raise_for_failure()


class MockChain:
    """Offline stand-in. File format: {"block_time": 1.0, "neurons": [{uid, hotkey, axon, validator_permit, stake}]}"""

    def __init__(self, path: str):
        self.path = path
        with open(path) as f:
            self.cfg = json.load(f)
        self.t0 = self.cfg.get("genesis_time", os.path.getmtime(path))
        self.weights_log = []

    def block_time(self) -> float:
        return float(self.cfg.get("block_time", 1.0))

    def block(self) -> int:
        return int((time.time() - self.t0) / self.block_time())

    def final_block(self) -> int:
        return self.block()

    def block_hash(self, n: int) -> str:
        return "0x" + hashlib.sha256(f"mock-block-{n}".encode()).hexdigest()

    def neurons(self, netuid: int) -> list:
        return [NeuronView(n["uid"], n["hotkey"], n.get("axon"), bool(n.get("validator_permit")), float(n.get("stake", 0)))
                for n in self.cfg["neurons"]]

    def hyperparams(self, netuid: int) -> dict:
        return {"weights_rate_limit": 0, "weights_version": 0, "commit_reveal_weights_enabled": False, "tempo": 10,
                "min_allowed_weights": 1}

    def serve_axon(self, wallet, netuid: int, ip: str, port: int):
        log.info("[mock] serve_axon %s:%s (not sent anywhere)", ip, port)
        return {"success": True, "mock": True}

    def set_weights(self, wallet, netuid: int, weights: dict, version_key: int):
        self.weights_log.append(dict(weights))
        log.info("[mock] set_weights %s (not sent anywhere)", weights)
        return {"success": True, "mock": True}
