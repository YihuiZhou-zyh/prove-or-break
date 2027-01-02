#!/usr/bin/env python3
"""Pet Arena miner: trains a pet brain and enters it in every round over btauth-signed HTTP.

Training : a background thread runs the honest (1 + lambda) evolution strategy of pet/trainer.py on the
           Python sim, --train.generations generations per round (its compute budget), always continuing
           from its current best genome, which is persisted to --genome.out after every cycle.
commit   : snapshot the current best genome for this round, return only sha256(genome bytes || hotkey || salt)
reveal   : after the commit deadline block, return genome + skills + salt for that round
Round and deadline come from this miner's own chain view and --neuron.round_blocks, never from the caller: a caller
that could name them would get the brain before commitments close.
--genome.file serves a fixed brain exported from the web game instead (no training).
"""
from __future__ import annotations

import argparse
import os
import secrets
import sys
import threading
import time

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import bittensor as bt  # noqa: E402

from pet import sim  # noqa: E402
from pet.chain import hotkey_ss58  # noqa: E402
from pet.config import base_parser, commit_window, make_chain_and_signer, setup_logging, state_name  # noqa: E402
from pet.protocol import ArenaEntry, check_genome, commitment_of, new_salt, round_start_of  # noqa: E402
from pet.trainer import Trainer, load_game_export  # noqa: E402
from pet.transport import MinerServer  # noqa: E402

SUBNET_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def get_args(argv=None):
    p = base_parser("Pet Arena miner")
    p.add_argument("--axon.ip", dest="axon_ip", default="0.0.0.0", help="Interface the HTTP server binds to.")
    p.add_argument("--axon.port", dest="axon_port", type=int, default=8091, help="Port the HTTP server listens on.")
    p.add_argument("--axon.external_ip", dest="external_ip", default=None,
                   help="Public IP published on chain via serve_axon. If omitted, nothing is published.")
    p.add_argument("--axon.external_port", dest="external_port", type=int, default=None,
                   help="Public port published on chain (default: --axon.port).")
    p.add_argument("--train.generations", dest="generations", type=int, default=10,
                   help="Training compute: evolution-strategy generations per round (and once at start-up).")
    p.add_argument("--train.seed", dest="train_seed", type=int, default=None,
                   help="Seed of the trainer (default: random).")
    p.add_argument("--genome.out", dest="genome_out", default=None,
                   help="Where the best genome is persisted (default: logs/genome-<network>-<netuid>-<hotkey>.json). "
                        "Loaded again on restart.")
    p.add_argument("--genome.file", dest="genome_file", default=None,
                   help="Serve a fixed brain exported from the web game (JSON array, {genome, skills, name} "
                        "or the game's saved state); disables training.")
    p.add_argument("--genome.skills", dest="skills", default="dash,brace,feint",
                   help="Skills of the pet (comma list) when the genome file / a fresh trainer does not say.")
    p.add_argument("--blacklist.force_validator_permit", dest="force_permit",
                   action=argparse.BooleanOptionalAction, default=True,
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
        self.block_read_at = 0.0
        self.store = {}  # round_id -> {genome, skills, salt, commitment, deadline}
        self.lock = threading.Lock()
        self.served = 0
        self.wake = threading.Event()
        skills = [s for s in args.skills.split(",") if s]
        self.out_path = args.genome_out or os.path.join(SUBNET_DIR, "logs", state_name(args, "genome", self.hotkey))
        seed = args.train_seed if args.train_seed is not None else secrets.randbits(32)
        self.trainer = None
        if args.genome_file:
            g, sk = load_game_export(args.genome_file, skills)
            ok, why = check_genome(g, sk)
            if not ok:
                raise SystemExit(f"--genome.file rejected: {why}")
            self.genome, self.skills = g, sk
            self.log.info("serving fixed brain from %s: genome %s skills %s", os.path.basename(args.genome_file),
                          sim.genome_hash(g), sk)
        else:
            if os.path.exists(self.out_path):
                self.trainer = Trainer.load(self.out_path, seed)
                self.log.info("resumed trainer from %s: gen %d, ladder target %d, genome %s",
                              os.path.basename(self.out_path), self.trainer.gen, self.trainer.target,
                              sim.genome_hash(self.trainer.genome))
            else:
                self.trainer = Trainer(None, skills, seed)
                self.log.info("new trainer (seed %d), genome %s", seed, sim.genome_hash(self.trainer.genome))
            self.genome, self.skills = list(self.trainer.genome), list(self.trainer.skills)

    # ------------------------------------------------------------- training
    def train_cycle(self):
        t0 = time.time()
        tr = self.trainer
        for _ in range(self.args.generations):
            r = tr.step()
            with self.lock:
                self.genome = list(tr.genome)
        tr.save(self.out_path)
        self.log.info("train: %d generations in %.1fs -> gen %d, fitness %.1f, ladder target %s (%s), sigma %.3f, genome %s",
                      self.args.generations, time.time() - t0, tr.gen, tr.fitness, tr.target,
                      sim.BOTS[tr.target]["id"], tr.sigma, sim.genome_hash(tr.genome))

    def train_loop(self, stop: threading.Event):
        while not stop.is_set():
            try:
                self.train_cycle()
            except Exception as e:
                self.log.exception("training failed: %s", e)
            self.wake.wait()  # next cycle after the next round's commit
            self.wake.clear()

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
                self.log.info("sync: block %d, %d neurons, %d rounds entered, %d requests served",
                              self.block, len(self.by_hotkey), len(self.store), self.served)
            except Exception as e:
                self.log.warning("sync failed: %s", e)

    def refresh_block(self):
        """Current height, read from the chain at most once a second however often callers ask."""
        with self.lock:
            if time.monotonic() - self.block_read_at < 1.0:
                return self.block
            self.block_read_at = time.monotonic()
        try:
            self.block = self.chain.block()
        except Exception as e:
            self.log.warning("block height unavailable: %s", type(e).__name__)
        return self.block

    def current_round(self, round_id: str):
        """Start block of `round_id` if that is the round running now, else None."""
        start = round_start_of(round_id)
        if start is None or start % self.args.round_blocks:
            return None
        if not start <= self.block < start + self.args.round_blocks:
            self.refresh_block()
        return start if start <= self.block < start + self.args.round_blocks else None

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

    def forward(self, entry: ArenaEntry, caller: str) -> ArenaEntry:
        out = entry.request_only()
        self.served += 1
        start = self.current_round(entry.round_id)
        if start is None:
            self.log.info("%s refused: %r is not the current round (block %d)", entry.phase, entry.round_id, self.block)
            return out
        deadline = start + commit_window(self.args)
        if entry.phase == "commit":
            with self.lock:
                rec = self.store.get(entry.round_id)
                if rec is None:
                    g, sk, salt = list(self.genome), list(self.skills), new_salt()
                    rec = {"genome": g, "skills": sk, "salt": salt,
                           "commitment": commitment_of(g, sk, self.hotkey, salt)}
                    self.store[entry.round_id] = rec
                    while len(self.store) > 64:
                        self.store.pop(next(iter(self.store)))
                    fresh = True
                else:
                    fresh = False
            if fresh:
                self.log.info("commit %s: genome %s skills %s -> commitment %s… (to %s)", entry.round_id,
                              sim.genome_hash(rec["genome"]), rec["skills"], rec["commitment"][:16], caller[:8])
                if self.trainer is not None:
                    self.wake.set()  # keep improving for the next round
            out.commitment = rec["commitment"]
            return out
        with self.lock:
            rec = self.store.get(entry.round_id)
        if rec is None:
            self.log.info("reveal %s: nothing committed", entry.round_id)
            return out
        if self.block < deadline and self.refresh_block() < deadline:
            self.log.warning("reveal %s refused: block %d < commit deadline %d", entry.round_id, self.block, deadline)
            return out
        out.genome, out.skills, out.salt, out.commitment = rec["genome"], rec["skills"], rec["salt"], rec["commitment"]
        self.log.info("reveal %s: genome %s to %s", entry.round_id, sim.genome_hash(rec["genome"]), caller[:8])
        return out


def main(argv=None):
    args = get_args(argv)
    log = setup_logging(args.debug, "pet.miner")
    chain, signer = make_chain_and_signer(args)
    miner = Miner(args, chain, signer, log)
    log.info("miner hotkey %s, netuid %d, network %s, sim %s, training budget %s generations/round",
             miner.hotkey, args.netuid, "mock" if args.mock else (args.chain_endpoint or args.network),
             sim.SIM_VERSION_VERIFIED, "fixed brain" if args.genome_file else args.generations)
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
            log.info("axon already published on chain")
        else:
            try:
                res = chain.serve_axon(signer, args.netuid, args.external_ip, port)
                log.info("serve_axon port %d -> %s", port, res)
            except Exception as e:
                log.error("serve_axon failed: %s", e)
    else:
        log.warning("no --axon.external_ip: endpoint not published on chain")
    server = MinerServer(args.axon_ip, args.axon_port, miner)
    stop = threading.Event()
    threading.Thread(target=miner.sync_loop, args=(stop,), daemon=True).start()
    if miner.trainer is not None:
        threading.Thread(target=miner.train_loop, args=(stop,), daemon=True).start()
    log.info("serving ArenaEntry on port %d path /arena", args.axon_port)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        log.info("shutting down")
    finally:
        stop.set()
        miner.wake.set()
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
