"""Real localhost round trip: miner HTTP servers + validator, btauth/1 signatures with real SDK keypairs
(well-known dev URIs //Alice etc., in memory only), stub chain (no network, no funds)."""
import json
import logging
import threading

import pytest
from bittensor.http_auth import InMemoryNonceStore
from bittensor.keyfiles import Keypair

from neurons import miner as miner_mod
from neurons import validator as validator_mod
from pet import sim
from pet.chain import NeuronView
from pet.protocol import ArenaEntry, verify_reveal
from pet.transport import MinerServer, query


class StubChain:
    def __init__(self):
        self.n = 1000
        self.neuron_list = []
        self.weights = []
        self.lock = threading.Lock()

    def block(self):
        with self.lock:
            self.n += 1
            return self.n

    final_block = block

    def block_time(self):
        return 0.01

    def block_hash(self, n):
        return "0x%064x" % (n * 7919)

    def neurons(self, netuid):
        return list(self.neuron_list)

    def hyperparams(self, netuid):
        return {"weights_rate_limit": 0, "weights_version": 0, "commit_reveal_weights_enabled": False}

    def set_weights(self, wallet, netuid, weights, version_key):
        self.weights.append((dict(weights), version_key))
        return {"success": True}


@pytest.fixture()
def net(tmp_path):
    chain = StubChain()
    val, strong, weak, copy, outsider = (Keypair.create_from_uri(u) for u in ("//Alice", "//Bob", "//Charlie", "//Eve", "//Dave"))
    rival = sim.rivals[-1]  # strongest pre-trained pet, exported like the web game would
    export = tmp_path / "pet.json"
    export.write_text(json.dumps({"genome": rival["fighter"]["genome"], "skills": rival["fighter"]["skills"], "name": rival["name"]}))
    bare = tmp_path / "bare.json"
    bare.write_text(json.dumps(rival["fighter"]["genome"]))
    log = logging.getLogger("test")
    servers, miners = [], {}
    specs = [(strong, ["--genome.file", str(export)]), (weak, ["--train.generations", "0"]), (copy, ["--genome.file", str(bare)])]
    for kp, extra in specs:
        args = miner_mod.get_args(["--axon.port", "0", "--neuron.round_blocks", "10", "--wallet.hotkey", kp.ss58_address[:6],
                                   "--genome.out", str(tmp_path / ("g-%s.json" % kp.ss58_address[:6]))] + extra)
        m = miner_mod.Miner(args, chain, kp, log)
        srv = MinerServer("127.0.0.1", 0, m)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        servers.append(srv)
        miners[kp.ss58_address] = (m, f"127.0.0.1:{srv.server_address[1]}")
    chain.neuron_list = [NeuronView(0, val.ss58_address, None, True, 1000.0)] + [
        NeuronView(i + 1, hk, ep, False, 0.0) for i, (hk, (m, ep)) in enumerate(miners.items())]
    for m, _ in miners.values():
        m.sync()
    yield chain, val, strong, weak, copy, outsider, miners, tmp_path
    for s in servers:
        s.shutdown()


def test_full_round_over_http(net):
    chain, val, strong, weak, copy, outsider, miners, tmp = net
    args = validator_mod.get_args(["--neuron.round_blocks", "10", "--neuron.timeout", "10", "--arena.k", "2",
                                   "--neuron.state_file", str(tmp / "state.json"), "--wallet.hotkey", "t"])
    v = validator_mod.Validator(args, chain, val, logging.getLogger("test.validator"))
    res = v.run_round(1000)
    by = {x.uid: x for x in res.verdicts}
    # uid 1 (game export) and uid 3 (same genome, bare array) committed at the same block: they split
    assert by[1].status == by[3].status == "played" and by[1].owners == 2
    assert abs(by[1].score - by[3].score) < 1e-12
    assert by[2].status == "played" and by[1].win_rate > by[2].win_rate  # trained pet beats a newborn
    assert len(res.players) == 2 and len(res.digest) == 64
    # a second validator replaying the same reveals gets the same round digest
    args2 = validator_mod.get_args(["--neuron.round_blocks", "10", "--arena.k", "2",
                                    "--neuron.state_file", str(tmp / "state2.json"), "--wallet.hotkey", "t2"])
    v2 = validator_mod.Validator(args2, chain, val, logging.getLogger("test.validator2"))
    chain.n = 1000  # same round, replayed
    res2 = v2.run_round(1000)
    assert res2.digest == res.digest
    v.maybe_set_weights()
    weights, vk = chain.weights[-1]
    assert vk == args.version_key and weights[1] > weights.get(2, 0)


def test_blacklist_signatures_and_reveal(net):
    chain, val, strong, weak, copy, outsider, miners, tmp = net
    m, ep = miners[strong.ss58_address]
    chain.n = 5000
    e = ArenaEntry("r5000", "commit", 5005)
    resp, err = query(val, val.ss58_address, ep, strong.ss58_address, e, 10, InMemoryNonceStore())
    assert err is None and resp.commitment and resp.genome is None  # commit returns only the hash
    resp, err = query(outsider, outsider.ss58_address, ep, strong.ss58_address, e, 10, InMemoryNonceStore())
    assert resp is None and "403" in err  # unregistered caller
    resp, err = query(weak, weak.ss58_address, ep, strong.ss58_address, e, 10, InMemoryNonceStore())
    assert resp is None and "403" in err  # registered, no validator permit
    resp, err = query(val, val.ss58_address, ep, weak.ss58_address, e, 10, InMemoryNonceStore())
    assert resp is None and "401" in err  # signed for another receiver
    r = ArenaEntry("r5000", "reveal", 5009)
    resp, err = query(val, val.ss58_address, ep, strong.ss58_address, r, 10, InMemoryNonceStore())
    assert err is None and resp.genome is None  # commit deadline not reached: reveal refused
    chain.n, m.block_read_at = 6000, 0.0
    c = query(val, val.ss58_address, ep, strong.ss58_address, ArenaEntry("r6000", "commit", 6005), 10, InMemoryNonceStore())[0].commitment
    chain.n, m.block_read_at = 6005, 0.0
    resp, err = query(val, val.ss58_address, ep, strong.ss58_address, ArenaEntry("r6000", "reveal", 6009), 10, InMemoryNonceStore())
    assert err is None and verify_reveal(c, resp.genome, resp.skills, resp.salt, strong.ss58_address)[0]
    assert not verify_reveal(c, resp.genome, resp.skills, resp.salt, weak.ss58_address)[0]
