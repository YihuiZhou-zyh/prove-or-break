#!/usr/bin/env python3
"""Prove-or-Break validator.

Each round (every --neuron.round_blocks blocks):
  1. beacon  = hash of the round's first block -> tasks_for_round(beacon)  (all validators agree)
  2. commit  : query every served miner endpoint, collect hotkey-bound commitments until the commit deadline
  3. reveal  : after the deadline, ask for (calls, salt); verify against the commitment with the metagraph hotkey
  4. replay  : engine.replay each valid reveal; split each task's score equally among its finders
  5. weights : moving average per uid; set on chain via bt.SetWeights (respects the weights rate limit and
               version key; SetWeights uses timelocked commit-reveal automatically when the subnet enables it)
"""
from __future__ import annotations

import os
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import bittensor as bt  # noqa: E402

from pob.chain import hotkey_ss58  # noqa: E402
from pob.config import base_parser, make_chain_and_signer, setup_logging  # noqa: E402
from pob.protocol import SPEC_VERSION, BreakTask  # noqa: E402
from pob.scoring import score_round, update_moving_average  # noqa: E402
from pob.tasks import round_start, tasks_for_round  # noqa: E402
from pob.transport import query  # noqa: E402


def get_args(argv=None):
    p = base_parser("Prove-or-Break validator")
    p.add_argument("--neuron.round_blocks", dest="round_blocks", type=int, default=20,
                   help="Blocks per round (all validators of a subnet must use the same value). "
                        "20 blocks = 4 min at 12 s/block, 5 s on a fast-blocks localnet: raise it there.")
    p.add_argument("--neuron.commit_blocks", dest="commit_blocks", type=int, default=0,
                   help="Commit window in blocks from round start (0 = round_blocks // 2).")
    p.add_argument("--neuron.tasks_per_round", dest="tasks_per_round", type=int, default=4)
    p.add_argument("--neuron.timeout", dest="timeout", type=float, default=12.0, help="HTTP timeout per query (s).")
    p.add_argument("--neuron.moving_average_alpha", dest="alpha", type=float, default=0.3)
    p.add_argument("--neuron.axon_host_override", dest="host_override", default=None,
                   help="Replace the host of every on-chain axon (e.g. 127.0.0.1 when all neurons run on one machine).")
    p.add_argument("--neuron.max_rounds", dest="max_rounds", type=int, default=0, help="Stop after N rounds (0 = forever).")
    p.add_argument("--neuron.disable_set_weights", dest="no_weights", action="store_true")
    p.add_argument("--neuron.version_key", dest="version_key", type=int, default=SPEC_VERSION,
                   help="weights version key (must be >= the subnet's weights_version hyperparameter).")
    return p.parse_args(argv)


class Validator:
    def __init__(self, args, chain, signer, log):
        self.args, self.chain, self.signer, self.log = args, chain, signer, log
        self.hotkey = hotkey_ss58(signer)
        self.nonce_store = bt.http_auth.InMemoryNonceStore()
        self.scores = {}
        self.hotkey_of = {}
        self.last_set_block = 0
        self.pool = ThreadPoolExecutor(max_workers=32)
        self.block_time = max(0.05, chain.block_time())

    def wait_for_block(self, target: int):
        while True:
            b = self.chain.block()
            if b >= target:
                return b
            time.sleep(min(self.block_time, 2.0) / 2)

    def endpoint(self, axon: str) -> str:
        if self.args.host_override:
            return f"{self.args.host_override}:{axon.rsplit(':', 1)[1]}"
        return axon

    def collect(self, phase: str, specs: list, miners: list, deadline: int) -> dict:
        jobs = {}
        for n in miners:
            for s in specs:
                t = BreakTask(s["task_key"], s["variant"], s["task_id"], phase, deadline)
                jobs[(n.uid, s["task_id"])] = self.pool.submit(
                    query, self.signer, self.hotkey, self.endpoint(n.axon), n.hotkey, t, self.args.timeout, self.nonce_store)
        out = {}
        for (uid, tid), fut in jobs.items():
            resp, err = fut.result()
            if err:
                self.log.info("  %s uid %d %s: error %s", phase, uid, tid, err)
                continue
            out.setdefault(uid, {})[tid] = resp
        return out

    def run_round(self, start: int):
        a = self.args
        commit_blocks = a.commit_blocks or max(1, a.round_blocks // 2)
        seed = self.chain.block_hash(start)
        specs = tasks_for_round(seed, a.tasks_per_round)
        neurons = self.chain.neurons(a.netuid)
        me = next((n for n in neurons if n.hotkey == self.hotkey), None)
        miners = [n for n in neurons if n.axon and n.hotkey != self.hotkey]
        self.log.info("round @%d beacon %s… tasks %s", start, seed[:18], [s["task_id"] for s in specs])
        self.log.info("  %d neurons, %d with a served axon (queried), my uid %s, permit %s",
                      len(neurons), len(miners), me.uid if me else None, me.validator_permit if me else None)
        for n in neurons:  # reset history when a uid changes hands
            if self.hotkey_of.get(n.uid) not in (None, n.hotkey):
                self.log.info("  uid %d hotkey changed, resetting its score", n.uid)
                self.scores.pop(n.uid, None)
            self.hotkey_of[n.uid] = n.hotkey
        if not miners:
            return {}

        commit_deadline, reveal_deadline = start + commit_blocks, start + a.round_blocks - 1
        raw_commits = self.collect("commit", specs, miners, commit_deadline)
        received_at = self.chain.block()
        commits = {}
        for uid, per in raw_commits.items():
            for tid, r in per.items():
                if r.commitment:
                    commits.setdefault(uid, {})[tid] = r.commitment
                    self.log.info("  commit uid %d %s: %s…", uid, tid, r.commitment[:16])
        if received_at > commit_deadline:
            self.log.warning("  commits finished at block %d after deadline %d: discarding them", received_at, commit_deadline)
            commits = {}
        self.log.info("  waiting for commit deadline block %d (now %d)", commit_deadline, received_at)
        self.wait_for_block(commit_deadline)

        raw_reveals = self.collect("reveal", specs, [n for n in miners if n.uid in commits], reveal_deadline)
        reveals = {uid: {tid: (r.calls, r.salt) for tid, r in per.items() if r.calls is not None}
                   for uid, per in raw_reveals.items()}
        hotkeys = {n.uid: n.hotkey for n in miners}
        round_scores, verdicts = score_round(specs, hotkeys, commits, reveals)
        for v in verdicts:
            if v.status == "replayed":
                self.log.info("  replay uid %d %s: broken=%s severity=%.3f score=%.3f share=%.3f calls=%s | %s",
                              v.uid, v.task_id, v.broken, v.severity, v.score, v.share, v.calls, v.reason)
            elif v.status == "bad-reveal":
                self.log.info("  reveal REJECTED uid %d %s: %s", v.uid, v.task_id, v.reason)
        self.scores = update_moving_average(self.scores, round_scores, a.alpha)
        self.log.info("  round scores %s", {u: round(s, 4) for u, s in sorted(round_scores.items())})
        self.log.info("  moving avg   %s", {u: round(s, 4) for u, s in sorted(self.scores.items())})
        return round_scores

    def maybe_set_weights(self):
        if self.args.no_weights:
            return
        hp = self.chain.hyperparams(self.args.netuid)
        rate = int(hp.get("weights_rate_limit") or 0)
        required = int(hp.get("weights_version") or 0)
        cr = bool(hp.get("commit_reveal_weights_enabled"))
        block = self.chain.block()
        if self.args.version_key < required:
            self.log.error("version_key %d < subnet weights_version %d: the chain would reject weights",
                           self.args.version_key, required)
            return
        if self.last_set_block and block - self.last_set_block < rate:
            self.log.info("  weights: rate limit %d blocks, %d to go", rate, rate - (block - self.last_set_block))
            return
        current = {u for u, hk in self.hotkey_of.items()}
        weights = {u: s for u, s in self.scores.items() if s > 0 and u in current}
        if not weights:
            self.log.info("  weights: all scores zero, nothing to set")
            return
        self.log.info("  set_weights (%s path, version_key %d): %s", "timelocked commit-reveal" if cr else "plaintext",
                      self.args.version_key, {u: round(w, 4) for u, w in sorted(weights.items())})
        try:
            res = self.chain.set_weights(self.signer, self.args.netuid, weights, self.args.version_key)
        except Exception as e:
            self.log.error("  set_weights failed: %s: %s", type(e).__name__, e)
            return
        self.last_set_block = block
        info = res if isinstance(res, dict) else {"success": res.success, "block_hash": res.block_hash,
                                                  "extrinsic_id": res.extrinsic_id, "data": res.data}
        self.log.info("  set_weights OK at block %d: %s", block, info)


def main(argv=None):
    args = get_args(argv)
    log = setup_logging(args.debug, "pob.validator")
    chain, signer = make_chain_and_signer(args)
    v = Validator(args, chain, signer, log)
    log.info("validator hotkey %s, netuid %d, network %s, round %d blocks, block time %.2fs",
             v.hotkey, args.netuid, "mock" if args.mock else (args.chain_endpoint or args.network), args.round_blocks, v.block_time)
    neurons = chain.neurons(args.netuid)
    if not any(n.hotkey == v.hotkey for n in neurons):
        log.error("hotkey %s is not registered on netuid %d", v.hotkey, args.netuid)
        return 1
    hp = chain.hyperparams(args.netuid)
    log.info("hyperparameters: tempo=%s weights_rate_limit=%s weights_version=%s commit_reveal=%s min_allowed_weights=%s",
             hp.get("tempo"), hp.get("weights_rate_limit"), hp.get("weights_version"),
             hp.get("commit_reveal_weights_enabled"), hp.get("min_allowed_weights"))
    last, rounds = None, 0
    try:
        while True:
            block = chain.block()
            start = round_start(block, args.round_blocks)
            commit_blocks = args.commit_blocks or max(1, args.round_blocks // 2)
            if start == last or block >= start + commit_blocks - 1:  # joined too late for this commit window
                if start != last:
                    log.info("block %d: too late for round @%d, waiting for round @%d", block, start, start + args.round_blocks)
                last = start
                v.wait_for_block(start + args.round_blocks)
                continue
            last = start
            try:
                v.run_round(start)
                v.maybe_set_weights()
            except Exception as e:
                log.exception("round @%d failed: %s", start, e)
            rounds += 1
            if args.max_rounds and rounds >= args.max_rounds:
                break
    except KeyboardInterrupt:
        log.info("shutting down")
    return 0


if __name__ == "__main__":
    sys.exit(main())
