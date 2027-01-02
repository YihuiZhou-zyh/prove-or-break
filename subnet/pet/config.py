"""Shared CLI flags (template-style dotted names) and logging setup."""
from __future__ import annotations

import argparse
import logging
import os
import re
import sys


def base_parser(description: str) -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description=description, formatter_class=argparse.ArgumentDefaultsHelpFormatter)
    p.add_argument("--netuid", type=int, default=1, help="Subnet netuid.")
    p.add_argument("--subtensor.network", dest="network", default="local",
                   help="finney | test | local | ws://host:port (local = ws://127.0.0.1:9944 or $BT_CHAIN_ENDPOINT).")
    p.add_argument("--subtensor.chain_endpoint", dest="chain_endpoint", default=None,
                   help="Explicit ws:// endpoint; overrides --subtensor.network.")
    p.add_argument("--wallet.name", dest="wallet_name", default="default", help="Coldkey wallet name.")
    p.add_argument("--wallet.hotkey", dest="wallet_hotkey", default="default", help="Hotkey name.")
    p.add_argument("--wallet.path", dest="wallet_path", default=os.path.expanduser("~/.bittensor/wallets"),
                   help="Wallet directory.")
    p.add_argument("--neuron.round_blocks", dest="round_blocks", type=int, default=50,
                   help="Blocks per round (every neuron of a subnet must use the same value).")
    p.add_argument("--neuron.commit_blocks", dest="commit_blocks", type=int, default=0,
                   help="Commit window in blocks from round start (0 = round_blocks // 2; same value everywhere).")
    p.add_argument("--mock", action="store_true", help="Offline mode: MockChain + in-memory dev key, no network.")
    p.add_argument("--mock.metagraph", dest="mock_metagraph", default=None, help="JSON metagraph file for --mock.")
    p.add_argument("--mock.uri", dest="mock_uri", default=None, help="Dev key URI for --mock, e.g. //Alice.")
    p.add_argument("--logging.debug", dest="debug", action="store_true", help="Debug logging.")
    return p


def commit_window(args) -> int:
    """Blocks from the start of a round to its commit deadline."""
    return args.commit_blocks or max(1, args.round_blocks // 2)


def state_name(args, kind: str, hotkey: str) -> str:
    """File name of per-neuron state. Carries network and netuid, so that one subnet's state is never loaded on another."""
    net = "mock" if args.mock else (args.chain_endpoint or args.network)
    return f"{kind}-{re.sub(r'[^A-Za-z0-9]+', '_', net)}-{args.netuid}-{hotkey}.json"


def setup_logging(debug: bool, name: str) -> logging.Logger:
    logging.basicConfig(level=logging.DEBUG if debug else logging.INFO, stream=sys.stdout,
                        format="%(asctime)s %(levelname)-7s %(name)s | %(message)s")
    if not debug:
        logging.getLogger("bittensor").setLevel(logging.WARNING)
    return logging.getLogger(name)


def make_chain_and_signer(args):
    """(chain, signer). Real: ChainIO + bt.Wallet. Mock: MockChain + Keypair.create_from_uri."""
    from .chain import ChainIO, MockChain

    if args.mock:
        from bittensor.keyfiles import Keypair

        if not (args.mock_metagraph and args.mock_uri):
            raise SystemExit("--mock needs --mock.metagraph and --mock.uri")
        return MockChain(args.mock_metagraph), Keypair.create_from_uri(args.mock_uri)
    import bittensor as bt

    wallet = bt.Wallet(args.wallet_name, args.wallet_hotkey, path=os.path.expanduser(args.wallet_path))
    return ChainIO(args.chain_endpoint or args.network), wallet
