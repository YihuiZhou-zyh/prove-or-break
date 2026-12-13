#!/usr/bin/env python3
"""Small read-only helpers for run_localnet.sh (bittensor SDK 11 reads; no transactions).

  wait-chain                       block until the endpoint answers, print the block
  ss58 WALLET HOTKEY cold|hot      print an ss58 address from the wallet path
  netuid-of OWNER_COLDKEY_SS58     newest netuid owned by that coldkey (or nothing)
  status NETUID                    neurons (uid, hotkey, permit, stake, axon, incentive), hyperparameters
  wait-permit NETUID HOTKEY [S]    wait (max S seconds) until the hotkey has a validator permit
  weights NETUID                   weights rows set on chain + incentive/dividends
"""
import json
import os
import sys
import time

import bittensor as bt

NET = os.environ.get("POB_NETWORK", "ws://127.0.0.1:9944")
WP = os.path.expanduser(os.environ.get("POB_WALLET_PATH", "~/.bittensor/wallets-local"))


def sub():
    return bt.Subtensor(NET, fallback_endpoints=[], archive_endpoints=[])


def main(argv):
    cmd = argv[0]
    if cmd == "wait-chain":
        for _ in range(120):
            try:
                print(sub().block)
                return 0
            except Exception as e:
                last = e
                time.sleep(2)
        print(f"chain not reachable at {NET}: {last}", file=sys.stderr)
        return 1
    if cmd == "ss58":
        w = bt.Wallet(argv[1], argv[2], path=WP)
        print(w.coldkeypub.ss58_address if argv[3] == "cold" else w.hotkey.ss58_address)
        return 0
    s = sub()
    if cmd == "netuid-of":
        # SubnetOwner map (netuid -> owner coldkey); subnets.all() needs newer runtime storage than the localnet image has
        owned = [int(k) for k, v in s.query_map(bt.storage.SubtensorModule.SubnetOwner) if int(k) != 0 and str(v) == argv[1]]
        if owned:
            print(max(owned))
        return 0
    netuid = int(argv[1])
    if cmd == "status":
        mg = s.subnets.metagraph(netuid, commitments=False)
        print(f"netuid {netuid} block {mg.block} tempo {mg.tempo} neurons {mg.num_uids} owner_hotkey {mg.owner_hotkey}")
        for n in mg.neurons:
            print(f"  uid {n.uid:>2} {n.hotkey} permit={n.validator_permit!s:<5} stake={n.total_stake.rao / 1e9:>12.4f} "
                  f"axon={n.axon} incentive={n.incentive:.4f} dividends={n.dividends:.4f} emission={n.emission.rao / 1e9:.4f} last_update={n.last_update}")
        hp = s.subnets.subnet_hyperparameters(netuid) or {}
        keys = ["tempo", "weights_rate_limit", "weights_version", "commit_reveal_weights_enabled", "commit_reveal_period",
                "min_allowed_weights", "max_weights_limit", "immunity_period", "registration_allowed", "max_validators"]
        print("  hyperparameters:", json.dumps({k: hp.get(k) for k in keys}))
        return 0
    if cmd == "wait-permit":
        deadline = time.time() + (float(argv[3]) if len(argv) > 3 else 600)
        while time.time() < deadline:
            mg = s.subnets.metagraph(netuid, commitments=False)
            n = mg.by_hotkey(argv[2])
            if n and n.validator_permit:
                print(f"uid {n.uid} has a validator permit at block {mg.block}")
                return 0
            time.sleep(3)
        print("no validator permit yet", file=sys.stderr)
        return 1
    if cmd == "weights":
        mg = s.subnets.metagraph(netuid, commitments=False)
        print(f"block {mg.block}")
        rows = s.query_map(bt.storage.SubtensorModule.Weights, [netuid])
        for key, val in rows:
            print(f"  weights row of uid {key}: {val}")
        for n in mg.neurons:
            print(f"  uid {n.uid}: incentive={n.incentive:.4f} dividends={n.dividends:.4f} consensus={n.consensus:.4f} "
                  f"trust={n.trust:.4f} emission={n.emission.rao / 1e9:.6f} last_update={n.last_update}")
        return 0
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
