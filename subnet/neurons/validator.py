#!/usr/bin/env python3
"""Pet Arena validator.

Each round (every --neuron.round_blocks blocks):
  1. commit  : ask every served miner for sha256(genome bytes || hotkey || salt) until the commit deadline
  2. reveal  : after the deadline, ask for genome + skills + salt; check the commitment with the metagraph hotkey,
               reject malformed genomes, de-duplicate by behaviour (earliest commit keeps the score)
  3. seed    = round_seed(hash of the commit-deadline block, once finalized)  (unknown while commits are open)
  4. arena   : round-robin, every pair plays K seeds normally and mirrored; plus a bot calibration block
               (minority share of the score); round digest = sha256 over all match digests
  5. weights : moving average of the reward (exponential in the win rate) per uid -> set on chain (respects the weights rate limit and
               version key; SDK SetWeights uses timelocked commit-reveal when the subnet enables it)
"""
from __future__ import annotations

import ipaddress
import json
import os
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor, wait

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import bittensor as bt  # noqa: E402

from pet import sim  # noqa: E402
from pet.chain import hotkey_ss58  # noqa: E402
from pet.config import base_parser, commit_window, make_chain_and_signer, setup_logging, state_name  # noqa: E402
from pet.protocol import SPEC_VERSION, ArenaEntry  # noqa: E402
from pet.scoring import (DEFAULT_CALIB_SHARE, DEFAULT_K, REWARD_STEEPNESS, Entry, GenomeRegistry, pairing_table,  # noqa: E402
                         round_seed, score_round, update_moving_average)
from pet.transport import query  # noqa: E402

POOL_SIZE = 32
NODE_LAG_BLOCKS = 2  # public nodes disagree about the height by a block or two
RATE_WAIT_BLOCKS = 10  # wait for the weights rate limit if this little is left, rather than lose a whole round
SUBNET_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def round_start(block: int, round_blocks: int) -> int:
    return block - block % round_blocks


def get_args(argv=None):
    p = base_parser("Pet Arena validator")
    p.add_argument("--arena.k", dest="k", type=int, default=DEFAULT_K, help="Seeds per pair (each played twice: normal + mirrored).")
    p.add_argument("--arena.calib_share", dest="calib_share", type=float, default=DEFAULT_CALIB_SHARE,
                   help="Share of the score from the calibration block vs the reference bots.")
    p.add_argument("--arena.calib_seeds", dest="calib_seeds", type=int, default=1, help="Seeds per reference bot.")
    p.add_argument("--arena.reward_steepness", dest="steepness", type=float, default=REWARD_STEEPNESS,
                   help="Exponent of the reward curve (0 = linear; all validators must use the same value).")
    p.add_argument("--neuron.timeout", dest="timeout", type=float, default=12.0, help="Total time for one query (s).")
    p.add_argument("--neuron.moving_average_alpha", dest="alpha", type=float, default=0.3)
    p.add_argument("--neuron.axon_host_override", dest="host_override", default=None,
                   help="Dial axons whose on-chain address is not public at this host instead (e.g. 127.0.0.1 for "
                        "miners on this machine). Without it such axons are skipped on test and finney.")
    p.add_argument("--neuron.state_file", dest="state_file", default=None,
                   help="Scores + genome registry (default: logs/validator-state-<network>-<netuid>-<hotkey>.json).")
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
        self.scores, self.hotkey_of = {}, {}
        self.registry = GenomeRegistry()
        self.last_set_block = 0
        self.set_count = 0
        self.pool = ThreadPoolExecutor(max_workers=POOL_SIZE)
        self.block_time = max(0.05, chain.block_time())
        self.state_path = args.state_file or os.path.join(SUBNET_DIR, "logs", state_name(args, "validator-state", self.hotkey))
        self.load_state()

    def load_state(self):
        if not os.path.exists(self.state_path):
            return
        with open(self.state_path) as fh:
            d = json.load(fh)
        self.scores = {int(k): float(v) for k, v in d.get("scores", {}).items()}
        self.hotkey_of = {int(k): v for k, v in d.get("hotkey_of", {}).items()}
        self.registry = GenomeRegistry(d.get("registry"))
        self.log.info("loaded state: %d scores, %d genomes in registry", len(self.scores), len(self.registry.first))

    def save_state(self):
        d = os.path.dirname(self.state_path)
        os.makedirs(d, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=d, suffix=".tmp")
        with os.fdopen(fd, "w") as fh:
            json.dump({"scores": self.scores, "hotkey_of": self.hotkey_of, "registry": self.registry.to_dict()}, fh)
        os.replace(tmp, self.state_path)

    def wait_for_block(self, target: int, final: bool = False):
        while True:
            try:
                b = self.chain.final_block() if final else self.chain.block()
            except Exception as e:
                self.log.warning("chain unreachable while waiting for block %d (%s); retrying", target, type(e).__name__)
                time.sleep(5)
                continue
            if b >= target:
                return b
            time.sleep(1.5)  # gentle on the node: a stressed localnet node slows down under fast polling

    def endpoint(self, axon: str):
        """Address to dial, or None: a miner must not be able to point the validator into a private network."""
        host, port = axon.rsplit(":", 1)
        try:
            public = ipaddress.ip_address(host.strip("[]")).is_global
        except ValueError:
            public = False
        if public:
            return axon
        if self.args.host_override:
            return f"{self.args.host_override}:{port}"
        return None if self.args.network in ("test", "finney") and not self.args.chain_endpoint else axon

    def collect(self, phase: str, round_id: str, miners: list, deadline: int) -> dict:
        jobs = {}
        for n in miners:
            ep = self.endpoint(n.axon)
            if ep is None:
                self.log.info("  %s uid %d: skipped, axon address is not public", phase, n.uid)
                continue
            jobs[n.uid] = self.pool.submit(query, self.signer, self.hotkey, ep, n.hotkey,
                                           ArenaEntry(round_id, phase, deadline), self.args.timeout, self.nonce_store)
        # every query ends by itself after connect + timeout; this bounds the phase when many are queued
        wait(jobs.values(), timeout=self.args.timeout * 2 * (1 + len(jobs) // POOL_SIZE))
        out = {}
        for uid, fut in jobs.items():
            if not fut.done():
                fut.cancel()
                self.log.info("  %s uid %d: no answer in time", phase, uid)
                continue
            try:
                resp, err = fut.result()
            except Exception as e:  # one miner's answer must never end the round
                resp, err = None, f"{type(e).__name__}"
            if err:
                self.log.info("  %s uid %d: error %s", phase, uid, err)
                continue
            out[uid] = resp
        return out

    def collect_commits(self, round_id: str, miners: list, deadline: int, entries: dict) -> int:
        """Stores the commitments in `entries`; returns the block by which they had all arrived."""
        raw = self.collect("commit", round_id, miners, deadline)
        received_at = self.chain.block()
        for uid, r in raw.items():
            if r.commitment:
                entries[uid].commitment, entries[uid].commit_block = r.commitment, received_at
                self.log.info("  commit uid %d: %s… (block %d)", uid, r.commitment[:16], received_at)
        return received_at

    def run_round(self, start: int):
        a = self.args
        commit_blocks = commit_window(a)
        round_id = f"r{start}"
        neurons = self.chain.neurons(a.netuid)
        me = next((n for n in neurons if n.hotkey == self.hotkey), None)
        miners = [n for n in neurons if n.axon and n.hotkey != self.hotkey]
        self.log.info("round %s", round_id)
        self.log.info("  %d neurons, %d with a served axon (queried), my uid %s, permit %s",
                      len(neurons), len(miners), me.uid if me else None, me.validator_permit if me else None)
        for n in neurons:  # reset history when a uid changes hands
            if self.hotkey_of.get(n.uid) not in (None, n.hotkey):
                self.log.info("  uid %d hotkey changed, resetting its score", n.uid)
                self.scores.pop(n.uid, None)
            self.hotkey_of[n.uid] = n.hotkey
        present = {n.uid for n in neurons}
        self.scores = {u: s for u, s in self.scores.items() if u in present}
        if not miners:
            self.scores = update_moving_average(self.scores, {u: 0.0 for u in self.scores}, a.alpha)
            self.save_state()
            return None

        commit_deadline, reveal_deadline = start + commit_blocks, start + a.round_blocks - 1
        entries = {n.uid: Entry(n.hotkey) for n in miners}
        received_at = self.collect_commits(round_id, miners, commit_deadline, entries)
        missing = [n for n in miners if not entries[n.uid].commitment]
        if missing and start + NODE_LAG_BLOCKS < commit_deadline - 1:
            # a miner whose node is a block behind does not know the round has begun and refuses the first time
            self.log.info("  no commitment yet from uids %s, asking again", [n.uid for n in missing])
            self.wait_for_block(start + NODE_LAG_BLOCKS)
            received_at = self.collect_commits(round_id, missing, commit_deadline, entries)
        for uid, e in entries.items():  # the deadline block is the seed: nothing may be committed once it exists
            if e.commitment and e.commit_block >= commit_deadline:
                self.log.warning("  commit uid %d arrived by block %d, deadline was %d: discarded", uid, e.commit_block, commit_deadline)
                e.commitment = None
        self.log.info("  waiting for commit deadline block %d (now %d)", commit_deadline, received_at)
        self.wait_for_block(commit_deadline)

        committed = [n for n in miners if entries[n.uid].commitment]
        revealed = self.collect("reveal", round_id, committed, reveal_deadline)
        late = [n for n in committed if n.uid not in revealed or revealed[n.uid].genome is None]
        if late:  # a miner whose node is a block behind refuses the first time
            self.wait_for_block(commit_deadline + NODE_LAG_BLOCKS)
            revealed.update(self.collect("reveal", round_id, late, reveal_deadline))
        for uid, r in revealed.items():
            e = entries[uid]
            if r.genome is not None:
                e.genome, e.skills, e.salt, e.revealed = r.genome, r.skills, r.salt, True
        self.wait_for_block(commit_deadline, final=True)
        bh = self.chain.block_hash(commit_deadline)
        rseed = round_seed(bh)
        self.log.info("  seed block %d hash %s… -> seed %d", commit_deadline, bh[:18], rseed)
        t0 = time.time()
        res = score_round(rseed, entries, self.registry, a.k, a.calib_share, calib_seeds=a.calib_seeds,
                          steepness=a.steepness)
        self.log.info("  arena: %d distinct genomes, %d matches (K=%d, normal+mirrored, calibration share %.0f%%) in %.1fs",
                      len(res.players), len(res.matches), a.k, a.calib_share * 100, time.time() - t0)
        for line in pairing_table(res):
            self.log.info("  pairing %s", line)
        for v in res.verdicts:
            if v.status == "played":
                self.log.info("  uid %d genome %s: arena %d/%d, bots %d/%d -> win rate %.3f, score %.3f %s",
                              v.uid, v.genome_hash, v.arena_wins, v.arena_games, v.bot_wins, v.bot_games,
                              v.win_rate, v.score, v.reason)
            else:
                self.log.info("  uid %d %s %s", v.uid, v.status.upper(), v.reason)
        self.log.info("  round digest %s (sim %s)", res.digest, sim.SIM_VERSION_VERIFIED)
        absent = {u: 0.0 for u in self.scores if u not in entries}  # stopped serving: the old average must fade
        self.scores = update_moving_average(self.scores, {**absent, **res.scores}, a.alpha)
        self.log.info("  round scores %s", {u: round(s, 4) for u, s in sorted(res.scores.items())})
        self.log.info("  moving avg   %s", {u: round(s, 4) for u, s in sorted(self.scores.items())})
        self.save_state()
        return res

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
        to_go = rate - (block - self.last_set_block) if self.last_set_block else 0
        if to_go > RATE_WAIT_BLOCKS:
            self.log.info("  weights: rate limit %d blocks, %d to go", rate, to_go)
            return
        if to_go > 0:  # inclusion takes a block or two, so a fixed rhythm of rounds always lands just short
            block = self.wait_for_block(self.last_set_block + rate)
        weights = {u: s for u, s in self.scores.items() if s > 0 and u in self.hotkey_of}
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
        self.set_count += 1
        info = res if isinstance(res, dict) else {"success": res.success, "block_hash": res.block_hash,
                                                  "extrinsic_id": res.extrinsic_id}
        # the chain counts its rate limit from the block that holds the extrinsic ("<block>-<index>"), not from now
        included = str(info.get("extrinsic_id") or "").split("-")[0]
        self.last_set_block = int(included) if included.isdigit() else self.chain.block()
        self.log.info("  set_weights OK #%d at block %d: %s", self.set_count, block, info)


def main(argv=None):
    args = get_args(argv)
    log = setup_logging(args.debug, "pet.validator")
    chain, signer = make_chain_and_signer(args)
    v = Validator(args, chain, signer, log)
    log.info("validator hotkey %s, netuid %d, network %s, round %d blocks, block time %.2fs, sim %s",
             v.hotkey, args.netuid, "mock" if args.mock else (args.chain_endpoint or args.network), args.round_blocks,
             v.block_time, sim.SIM_VERSION_VERIFIED)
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
            try:
                block = chain.block()
            except Exception as e:  # node restarting / overloaded: retry instead of dying
                log.warning("chain unreachable (%s: %s); retrying in 10 s", type(e).__name__, e)
                time.sleep(10)
                continue
            start = round_start(block, args.round_blocks)
            commit_blocks = commit_window(args)
            if start == last or block >= start + commit_blocks - 1:  # joined too late for this commit window
                if start != last:
                    log.info("block %d: too late for round r%d, waiting for round r%d", block, start, start + args.round_blocks)
                last = start
                v.wait_for_block(start + args.round_blocks)
                continue
            last = start
            try:
                v.run_round(start)
                v.maybe_set_weights()
            except Exception as e:
                log.exception("round r%d failed: %s", start, e)
            rounds += 1
            if args.max_rounds and rounds >= args.max_rounds:
                break
    except KeyboardInterrupt:
        log.info("shutting down")
    return 0


if __name__ == "__main__":
    sys.exit(main())
