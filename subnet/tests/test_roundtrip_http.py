"""Real localhost round trip: miner HTTP servers + validator, btauth/1 signatures with real SDK
keypairs (well-known dev URIs //Alice etc., in memory only), stub chain (no network, no funds)."""
import logging
import threading

import pytest
from bittensor.keyfiles import Keypair

from neurons import miner as miner_mod
from neurons import validator as validator_mod
from pob.chain import NeuronView
from pob.protocol import BreakTask
from pob.transport import MinerServer, query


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
def net():
    chain = StubChain()
    val, honest, weak, outsider = (Keypair.create_from_uri(u) for u in ("//Alice", "//Bob", "//Charlie", "//Dave"))
    servers = []
    log = logging.getLogger("test")
    miners = {}
    for kp, budget in ((honest, 20000), (weak, 40)):
        args = miner_mod.get_args(["--axon.port", "0", "--search.budget", str(budget), "--blacklist.force_validator_permit"])
        m = miner_mod.Miner(args, chain, kp, log)
        srv = MinerServer("127.0.0.1", 0, m)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        servers.append(srv)
        miners[kp.ss58_address] = (m, f"127.0.0.1:{srv.server_address[1]}")
    chain.neuron_list = [NeuronView(0, val.ss58_address, None, True, 1000.0)] + [
        NeuronView(i + 1, hk, ep, False, 0.0) for i, (hk, (m, ep)) in enumerate(miners.items())]
    for m, _ in miners.values():
        m.sync()
    yield chain, val, honest, weak, outsider, miners
    for s in servers:
        s.shutdown()


def test_full_round_over_http(net):
    chain, val, honest, weak, outsider, miners = net
    args = validator_mod.get_args(["--neuron.round_blocks", "10", "--neuron.timeout", "10"])
    v = validator_mod.Validator(args, chain, val, logging.getLogger("test.validator"))
    rs = v.run_round(1000)
    assert rs[1] > 0.5  # deep searcher breaks all four tasks
    assert rs[1] > rs[2] >= 0  # budget 40 cannot solve oracle / inflate
    v.maybe_set_weights()
    weights, vk = chain.weights[-1]
    assert vk == args.version_key and weights[1] > weights.get(2, 0)


def test_blacklist_and_signatures(net):
    chain, val, honest, weak, outsider, miners = net
    m, ep = miners[honest.ss58_address]
    from bittensor.http_auth import InMemoryNonceStore

    task = BreakTask("access", 0, "t-0-access#0", "commit", 10**9)
    resp, err = query(val, val.ss58_address, ep, honest.ss58_address, task, 10, InMemoryNonceStore())
    assert err is None and resp.commitment and resp.calls is None  # commit returns only the hash
    # unregistered caller -> 403
    resp, err = query(outsider, outsider.ss58_address, ep, honest.ss58_address, task, 10, InMemoryNonceStore())
    assert resp is None and "403" in err
    # registered but no validator permit (a miner hotkey) -> 403 under --blacklist.force_validator_permit
    resp, err = query(weak, weak.ss58_address, ep, honest.ss58_address, task, 10, InMemoryNonceStore())
    assert resp is None and "403" in err
    # request signed for another receiver -> 401
    resp, err = query(val, val.ss58_address, ep, weak.ss58_address, task, 10, InMemoryNonceStore())
    assert resp is None and "401" in err
    # the reveal comes back signed by the miner hotkey and opens the commitment
    from pob.protocol import verify_reveal

    r = BreakTask("access", 0, task.task_id, "reveal", 10**9)
    resp, err = query(val, val.ss58_address, ep, honest.ss58_address, r, 10, InMemoryNonceStore())
    assert err is None and resp.calls is None  # commit deadline (block 1e9) not reached: reveal refused
    t2 = BreakTask("reentry", 1, "t-1-reentry#1", "commit", 0)
    resp, err = query(val, val.ss58_address, ep, honest.ss58_address, t2, 10, InMemoryNonceStore())
    c = resp.commitment
    r2 = BreakTask("reentry", 1, t2.task_id, "reveal", 0)
    resp, err = query(val, val.ss58_address, ep, honest.ss58_address, r2, 10, InMemoryNonceStore())
    assert err is None and verify_reveal(t2.task_id, c, resp.calls, resp.salt, honest.ss58_address)[0]
    assert not verify_reveal(t2.task_id, c, resp.calls, resp.salt, weak.ss58_address)[0]
