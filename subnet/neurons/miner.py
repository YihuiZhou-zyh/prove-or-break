#!/usr/bin/env python3
"""Prove-or-Break miner: serves BreakTask over btauth-signed HTTP.

commit : run the budget-limited search, keep (calls, salt) keyed by task_id, return only the commitment
reveal : return calls + salt for a task this miner committed to (only after the commit deadline block)
"""
from __future__ import annotations

import hashlib
import os
import sys
import threading
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import bittensor as bt  # noqa: E402

from pob import engine  # noqa: E402
from pob.chain import hotkey_ss58  # noqa: E402
from pob.config import base_parser, make_chain_and_signer, setup_logging  # noqa: E402
from pob.protocol import BreakTask, commitment_of, new_salt  # noqa: E402
from pob.transport import MinerServer  # noqa: E402


def get_args(argv=None):
    p = base_parser("Prove-or-Break miner")
    p.add_argument("--axon.ip", dest="axon_ip", default="0.0.0.0", help="Interface the HTTP server binds to.")
    p.add_argument("--axon.port", dest="axon_port", type=int, default=8091, help="Port the HTTP server listens on.")
    p.add_argument("--axon.external_ip", dest="external_ip", default=None,
                   help="Public IP published on chain via serve_axon. If omitted, nothing is published.")
    p.add_argument("--axon.external_port", dest="external_port", type=int, default=None,
                   help="Public port published on chain (default: --axon.port).")
    p.add_argument("--search.budget", dest="budget", type=int, default=20000,
                   help="Node budget of the iterative-deepening search per task.")
    p.add_argument("--search.max_len", dest="max_len", type=int, default=6, help="Max sequence length searched.")
    p.add_argument("--blacklist.force_validator_permit", dest="force_permit", action="store_true",
                   help="Only answer callers holding a validator permit.")
    p.add_argument("--blacklist.allow_non_registered", dest="allow_unregistered", action="store_true",
                   help="Answer callers not registered on the subnet (unsafe; for local testing).")
    p.add_argument("--blacklist.min_stake", dest="min_stake", type=float, default=0.0,
                   help="Minimum caller stake (subnet alpha units). 0 suits a fresh testnet/localnet subnet.")
    p.add_argument("--neuron.sync_seconds", dest="sync_seconds", type=float, default=30.0,
                   help="Metagraph / block refresh period.")
    return p.parse_args(argv)


class Miner:
    def __init__(self, args, chain, signer, log):
        self.args, self.chain, self.signer, self.log = args, chain, signer, log
        self.hotkey = hotkey_ss58(signer)
        self.nonce_store = bt.http_auth.InMemoryNonceStore()
        self.by_hotkey = {}
        self.block = 0
        self.store = {}  # task_id -> {calls, salt, commitment, deadline}
        self.lock = threading.Lock()
        self.served = 0

    # ------------------------------------------------------------- chain sync
    def sync(self):
        neurons = self.chain.neurons(self.args.netuid)
        self.by_hotkey = {n.hotkey: n for n in neurons}
        self.block = self.chain.block()
        return neurons

    def sync_loop(self, stop: threading.Event):
        while not stop.wait(self.args.sync_seconds):
            try:
                self.sync()
                self.log.info("sync: block %d, %d neurons, %d tasks stored, %d requests served",
                              self.block, len(self.by_hotkey), len(self.store), self.served)
            except Exception as e:
                self.log.warning("sync failed: %s", e)

    # ------------------------------------------------------------- hooks
    def blacklist(self, caller: str):
        n = self.by_hotkey.get(caller)
        if n is None:
            return (False, "unregistered allowed") if self.args.allow_unregistered else (True, "not registered on subnet")
        if self.args.force_permit and not n.validator_permit:
            return True, "no validator permit"
        if n.stake < self.args.min_stake:
            return True, f"stake {n.stake:.3f} < {self.args.min_stake}"
        return False, "ok"

    def priority(self, caller: str) -> float:
        n = self.by_hotkey.get(caller)
        return n.stake if n else 0.0

    def forward(self, task: BreakTask, caller: str) -> BreakTask:
        out = task.request_only()
        self.served += 1
        if task.phase == "commit":
            with self.lock:
                rec = self.store.get(task.task_id)
            if rec is None:
                try:
                    inst = engine.make_task(task.task_key, task.variant)
                except ValueError as e:
                    self.log.warning("commit %s: unknown task (%s)", task.task_id, e)
                    return out
                seed = int.from_bytes(hashlib.sha256((task.task_id + self.hotkey).encode()).digest()[:4], "big")
                t0 = time.time()
                r = engine.search(inst, self.args.budget, engine.rng(seed), self.args.max_len)
                if not r["seq"]:
                    self.log.info("commit %s: no break found (%d nodes, %.3fs)", task.task_id, r["nodes"], time.time() - t0)
                    return out
                salt = new_salt()
                rec = {"calls": r["seq"], "salt": salt, "deadline": task.deadline,
                       "commitment": commitment_of(task.task_id, r["seq"], self.hotkey, salt)}
                with self.lock:
                    rec = self.store.setdefault(task.task_id, rec)
                    if len(self.store) > 2000:
                        for k in list(self.store)[:1000]:
                            self.store.pop(k, None)
                self.log.info("commit %s: found %s (score %.3f, %d nodes) -> commitment %s… for %s",
                              task.task_id, rec["calls"], r["score"], r["nodes"], rec["commitment"][:16], caller[:8])
            out.commitment = rec["commitment"]
            return out
        # reveal
        with self.lock:
            rec = self.store.get(task.task_id)
        if rec is None:
            self.log.info("reveal %s: nothing committed", task.task_id)
            return out
        if self.block and self.block < rec["deadline"]:
            try:
                self.block = self.chain.block()
            except Exception:
                pass
            if self.block < rec["deadline"]:
                self.log.warning("reveal %s refused: block %d < commit deadline %d", task.task_id, self.block, rec["deadline"])
                return out
        out.calls, out.salt, out.commitment = rec["calls"], rec["salt"], rec["commitment"]
        self.log.info("reveal %s: %s to %s", task.task_id, rec["calls"], caller[:8])
        return out


def main(argv=None):
    args = get_args(argv)
    log = setup_logging(args.debug, "pob.miner")
    chain, signer = make_chain_and_signer(args)
    miner = Miner(args, chain, signer, log)
    log.info("miner hotkey %s, netuid %d, network %s, search budget %d",
             miner.hotkey, args.netuid, "mock" if args.mock else (args.chain_endpoint or args.network), args.budget)
    neurons = miner.sync()
    me = miner.by_hotkey.get(miner.hotkey)
    if me is None:
        log.error("hotkey %s is not registered on netuid %d. Register first: btcli subnets register --netuid %d ...",
                  miner.hotkey, args.netuid, args.netuid)
        return 1
    log.info("registered as uid %d (%d neurons on subnet)", me.uid, len(neurons))
    if args.external_ip:
        port = args.external_port or args.axon_port
        if me.axon == f"{args.external_ip}:{port}":
            log.info("axon %s already published on chain", me.axon)
        else:
            try:
                res = chain.serve_axon(signer, args.netuid, args.external_ip, port)
                log.info("serve_axon %s:%d -> %s", args.external_ip, port, res)
            except Exception as e:
                log.error("serve_axon failed: %s", e)
    else:
        log.warning("no --axon.external_ip: endpoint not published on chain (on-chain axon is %s)", me.axon)
    server = MinerServer(args.axon_ip, args.axon_port, miner)
    stop = threading.Event()
    threading.Thread(target=miner.sync_loop, args=(stop,), daemon=True).start()
    log.info("serving BreakTask on http://%s:%d/break", args.axon_ip, args.axon_port)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        log.info("shutting down")
    finally:
        stop.set()
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
