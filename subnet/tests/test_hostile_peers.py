"""Hostile miners and callers: one bad peer must cost only itself, never the round or an honest miner's secret."""
import json
import logging
import socket
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import bittensor as bt
import pytest
from bittensor.http_auth import InMemoryNonceStore
from bittensor.keyfiles import Keypair

from neurons import miner as miner_mod
from neurons import validator as validator_mod
from pet import sim, transport
from pet.chain import NeuronView
from pet.protocol import ArenaEntry, check_genome, verify_reveal
from pet.transport import RESPONSE_PATH, MinerServer, query

LOG = logging.getLogger("test.hostile")
VAL, HONEST, EVIL = (Keypair.create_from_uri(u) for u in ("//Alice", "//Bob", "//Mallory"))


class Chain:
    """Block height moves only when the test moves it, or by `step` on every read."""

    def __init__(self, n=1000, step=0):
        self.n, self.step, self.neuron_list, self.hash_reads = n, step, [], []
        self.lock = threading.Lock()

    def block(self):
        with self.lock:
            self.n += self.step
            return self.n

    final_block = block

    def block_time(self):
        return 0.01

    def block_hash(self, n):
        self.hash_reads.append((n, self.n))
        return "0x%064x" % (n * 7919)

    def neurons(self, netuid):
        return list(self.neuron_list)


def start(server):
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return f"127.0.0.1:{server.server_address[1]}"


def make_miner(chain, kp, tmp_path, *extra):
    args = miner_mod.get_args(["--train.generations", "0", "--neuron.round_blocks", "10",
                               "--genome.out", str(tmp_path / f"g-{kp.ss58_address[:6]}.json"), *extra])
    return miner_mod.Miner(args, chain, kp, LOG)


def evil_server(make_body, drip=0.0):
    """A registered miner that signs whatever make_body(request) returns."""

    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_POST(self):
            req = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            body = make_body(req)
            self.send_response(200)
            for k, v in bt.http_auth.sign(EVIL, method="POST", path=RESPONSE_PATH, body=body,
                                          receiver_ss58=VAL.ss58_address).items():
                self.send_header(k, v)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            try:
                if drip:
                    for b in body:
                        self.wfile.write(bytes([b]))
                        self.wfile.flush()
                        time.sleep(drip)
                else:
                    self.wfile.write(body)
            except OSError:
                pass

    return ThreadingHTTPServer(("127.0.0.1", 0), H)


def body(req, **over):
    return json.dumps({**req, **over}).encode()


HOSTILE = {
    "integer commitment": lambda r: body(r, commitment=1),
    "huge integer weight": lambda r: body(r, commitment="a" * 64, genome=[10 ** 400] * sim.GENOME_LEN, skills=[], salt="a" * 16),
    "lone surrogate salt": lambda r: body(r, commitment="a" * 64, genome=[0.0] * sim.GENOME_LEN, skills=[], salt="\ud800" * 16),
    "unhashable skills": lambda r: body(r, commitment="a" * 64, genome=[0.0] * sim.GENOME_LEN, skills=[{}], salt="a" * 16),
    "deeply nested json": lambda r: b'{"round_id":' + b"[" * 30000 + b"]" * 30000 + b"}",
}


@pytest.mark.parametrize("name", HOSTILE)
def test_should_finish_round_when_one_miner_answers_garbage(name, tmp_path):
    chain = Chain(step=1)
    good, bad = MinerServer("127.0.0.1", 0, make_miner(chain, HONEST, tmp_path)), evil_server(HOSTILE[name])
    chain.neuron_list = [NeuronView(0, VAL.ss58_address, None, True, 1.0), NeuronView(1, HONEST.ss58_address, start(good), False, 0.0),
                         NeuronView(2, EVIL.ss58_address, start(bad), False, 0.0)]
    good.app.sync()
    chain.n = 1000
    v = validator_mod.Validator(validator_mod.get_args(["--neuron.round_blocks", "10", "--arena.k", "1", "--neuron.axon_host_override",
                                                        "127.0.0.1", "--neuron.state_file", str(tmp_path / "s.json")]), chain, VAL, LOG)
    try:
        res = v.run_round(1000)
    finally:
        good.shutdown(), bad.shutdown()
    status = {x.uid: x.status for x in res.verdicts}
    assert status[1] == "played" and status[2] != "played"
    assert res.scores[2] == 0


def test_should_reject_odd_numbers_and_salts_without_raising():
    g = [0.0] * sim.GENOME_LEN
    assert not check_genome([10 ** 400] + g[1:], [])[0]
    assert not verify_reveal("a" * 64, g, [], "\ud800" * 16, HONEST.ss58_address)[0]


def test_should_give_up_when_miner_drips_its_response(tmp_path):
    srv = evil_server(lambda r: body(r, commitment="a" * 64), drip=0.2)
    t0 = time.monotonic()
    resp, err = query(VAL, VAL.ss58_address, start(srv), EVIL.ss58_address, ArenaEntry("r1000", "commit", 1005), 1.0, InMemoryNonceStore())
    srv.shutdown()
    assert resp is None and err and time.monotonic() - t0 < 3


def test_should_not_follow_redirects_from_a_miner():
    hits = []

    class Internal(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_GET(self):
            hits.append(self.path)
            self.send_response(200)
            self.end_headers()

    inner = ThreadingHTTPServer(("127.0.0.1", 0), Internal)
    target = start(inner)

    class Redirect(Internal):
        def do_POST(self):
            self.send_response(302)
            self.send_header("Location", f"http://{target}/admin")
            self.end_headers()

    outer = ThreadingHTTPServer(("127.0.0.1", 0), Redirect)
    resp, err = query(VAL, VAL.ss58_address, start(outer), EVIL.ss58_address, ArenaEntry("r1000", "commit", 1005), 2.0, InMemoryNonceStore())
    inner.shutdown(), outer.shutdown()
    assert resp is None and err and hits == []


def test_should_keep_genome_secret_when_caller_sends_an_early_deadline(tmp_path):
    chain = Chain(n=1001)
    m = make_miner(chain, HONEST, tmp_path)
    caller = VAL.ss58_address
    assert m.forward(ArenaEntry("r1000", "commit", 0), caller).commitment
    assert m.forward(ArenaEntry("r1000", "reveal", 0), caller).genome is None  # real deadline is block 1005
    chain.n, m.block_read_at = 1005, 0.0  # height is re-read at most once a second
    assert m.forward(ArenaEntry("r1000", "reveal", 0), caller).genome is not None


@pytest.mark.parametrize("round_id", ["r1010", "r990", "r1003", "r-10", "x", "r1000 ", "r٣"])
def test_should_refuse_commit_for_any_round_but_the_current_one(round_id, tmp_path):
    m = make_miner(Chain(n=1001), HONEST, tmp_path)
    assert m.forward(ArenaEntry(round_id, "commit", 10 ** 9), VAL.ss58_address).commitment is None
    assert not m.store


def test_should_draw_the_seed_only_after_commitments_are_closed(tmp_path):
    chain = Chain(step=1)
    srv = MinerServer("127.0.0.1", 0, make_miner(chain, HONEST, tmp_path))
    chain.neuron_list = [NeuronView(1, HONEST.ss58_address, start(srv), False, 0.0)]
    srv.app.sync()
    chain.n = 1000
    v = validator_mod.Validator(validator_mod.get_args(["--neuron.round_blocks", "10", "--arena.k", "1", "--neuron.state_file",
                                                        str(tmp_path / "s.json")]), chain, VAL, LOG)
    v.run_round(1000)
    srv.shutdown()
    (seed_block, read_at), = chain.hash_reads
    assert seed_block >= 1005 and read_at > seed_block


def make_validator(chain, tmp_path, *extra):
    return validator_mod.Validator(validator_mod.get_args(["--neuron.round_blocks", "10", "--neuron.state_file",
                                                           str(tmp_path / "s.json"), *extra]), chain, VAL, LOG)


def test_should_let_the_average_fade_when_a_miner_stops_serving(tmp_path):
    chain = Chain(step=1)
    chain.neuron_list = [NeuronView(1, HONEST.ss58_address, None, False, 0.0)]
    v = make_validator(chain, tmp_path)
    v.scores = {1: 0.9, 7: 0.9}  # uid 7 is not on this subnet
    v.run_round(1000)
    assert v.scores == {1: pytest.approx(0.63)}


def test_should_ask_again_when_the_miner_is_a_block_behind_at_the_start_of_a_round(tmp_path):
    chain = Chain(step=1)
    m = make_miner(chain, HONEST, tmp_path)
    srv = MinerServer("127.0.0.1", 0, m)
    chain.neuron_list = [NeuronView(0, VAL.ss58_address, None, True, 1000.0),
                         NeuronView(1, HONEST.ss58_address, start(srv), False, 0.0)]
    m.sync()
    chain.n = m.block = 999

    def refresh_block():
        m.block = chain.n - 2  # the miner's node lags the validator's by two blocks
        return m.block

    m.refresh_block = refresh_block
    v = make_validator(chain, tmp_path, "--arena.k", "1")
    res = v.run_round(1000)
    srv.shutdown()
    assert [x.status for x in res.verdicts] == ["played"]


def test_should_count_the_weights_rate_limit_from_the_block_of_inclusion(tmp_path):
    chain, sent = Chain(n=1000), []

    def set_weights(wallet, netuid, weights, version_key):
        if sent and chain.n - sent[-1] < 100:  # the chain counts from the block that holds the extrinsic
            raise RuntimeError("rate limit")
        sent.append(chain.n + 2)
        return {"success": True, "extrinsic_id": f"{chain.n + 2}-0006"}

    def wait_for_block(target, final=False):
        chain.n = max(chain.n, target)
        return chain.n

    chain.hyperparams = lambda netuid: {"weights_rate_limit": 100}
    chain.set_weights = set_weights
    v = make_validator(chain, tmp_path)
    v.wait_for_block = wait_for_block
    v.scores, v.hotkey_of = {1: 0.5}, {1: HONEST.ss58_address}
    for block in (1000, 1050, 1100):
        chain.n = block
        v.maybe_set_weights()
    assert sent == [1002, 1104]


def test_should_only_dial_public_addresses_on_public_networks(tmp_path):
    v = make_validator(Chain(), tmp_path, "--subtensor.network", "test")
    for private in ("127.0.0.1:80", "169.254.169.254:80", "192.168.1.1:80", "10.0.0.1:80", "[::1]:80"):
        assert v.endpoint(private) is None
    assert v.endpoint("8.8.8.8:8091") == "8.8.8.8:8091"
    v.args.host_override = "127.0.0.1"
    assert v.endpoint("203.0.113.1:8092") == "127.0.0.1:8092" and v.endpoint("8.8.8.8:8091") == "8.8.8.8:8091"


def test_should_keep_state_of_different_subnets_apart():
    from pet.config import state_name
    names = {state_name(validator_mod.get_args(a), "validator-state", "5X") for a in (
        ["--netuid", "2"], ["--netuid", "3"], ["--netuid", "2", "--subtensor.network", "test"])}
    assert len(names) == 3


def test_should_drop_connections_over_the_limit_and_recover(tmp_path, monkeypatch):
    monkeypatch.setattr(transport, "MAX_CONNECTIONS", 4)
    monkeypatch.setattr(transport, "CONNECTION_SECONDS", 1.0)
    chain = Chain(n=1001)
    srv = MinerServer("127.0.0.1", 0, make_miner(chain, HONEST, tmp_path))
    chain.neuron_list = [NeuronView(0, VAL.ss58_address, None, True, 1.0)]
    srv.app.sync()
    ep = start(srv)
    before = threading.active_count()
    socks = [socket.create_connection(("127.0.0.1", srv.server_address[1])) for _ in range(40)]
    time.sleep(0.3)
    assert threading.active_count() - before <= 8  # 4 handlers and their timers
    time.sleep(1.5)  # stalled connections are cut off after CONNECTION_SECONDS
    resp, err = query(VAL, VAL.ss58_address, ep, HONEST.ss58_address, ArenaEntry("r1000", "commit", 1005), 5, InMemoryNonceStore())
    for s in socks:
        s.close()
    srv.shutdown()
    assert err is None and resp.commitment
