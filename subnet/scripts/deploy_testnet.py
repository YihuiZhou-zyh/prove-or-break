#!/usr/bin/env python3
"""Pet Arena on the public Bittensor testnet: create, activate, fund, register, stake. Safe to re-run.

  deploy_testnet.py status            read-only: balances, live prices, what is still missing
  deploy_testnet.py deploy            run every missing step (sends testnet transactions)

With --wait it waits for the network-wide subnet slot (one creation per NetworkRateLimit blocks) and for the
registration price, which starts near 1 TAO on a new subnet and halves about every 72 minutes, to fall
under --max-burn. Every step first checks the chain and is skipped when already done. Prices are read live and the script
stops when one exceeds its cap. It refuses to run against anything but the testnet.
Wallets: pet-owner/default, pet-val/default+v2, pet-miner/m1+m2+m3 (see subnet/README.md).
"""
from __future__ import annotations

import argparse
import os
import sys
import time

import bittensor as bt

NETWORK = "test"
VALIDATORS = ("default", "v2")
MINERS = ("m1", "m2", "m3")
FEE_MARGIN = 0.02  # TAO kept on each coldkey for transaction fees


def tao(x) -> float:
    return x.rao / 1e9


class Deployer:
    def __init__(self, args):
        self.a = args
        self.sub = bt.Subtensor(NETWORK)
        self.owner = self.wallet("pet-owner", "default")
        self.vals = [self.wallet("pet-val", h) for h in VALIDATORS]
        self.miners = [self.wallet("pet-miner", h) for h in MINERS]

    def wallet(self, name, hotkey):
        return bt.Wallet(name, hotkey, path=os.path.expanduser(self.a.wallet_path))

    # ------------------------------------------------------------- reads
    def balance(self, w) -> float:
        return tao(self.sub.balances.get(w.coldkeypub.ss58_address))

    def subnet_cost(self) -> float:
        return tao(self.sub.subnets.subnet_registration_cost())

    def netuid(self):
        if self.a.netuid:
            return self.a.netuid
        me = self.owner.coldkeypub.ss58_address
        owned = [int(k) for k, v in self.sub.query_map(bt.storage.SubtensorModule.SubnetOwner) if str(v) == me]
        return max(owned) if owned else None

    def metagraph(self, netuid):
        return self.sub.subnets.metagraph(netuid, commitments=False)

    def started(self, netuid) -> bool:
        return self.sub.query(bt.storage.SubtensorModule.FirstEmissionBlockNumber, [netuid]) is not None

    def blocks_until_slot(self) -> int:
        S = bt.storage.SubtensorModule
        last = max((int(v) for k, v in self.sub.query_map(S.LastRateLimitedBlock) if "NetworkLastRegistered" in str(k)), default=0)
        return max(0, last + int(self.sub.query(S.NetworkRateLimit)) + 1 - self.sub.block)

    # ------------------------------------------------------------- writes
    def send(self, what, intent, wallet):
        print(f"-> {what}", flush=True)
        res = self.sub.execute(intent, wallet, retries=1).raise_for_failure()
        print(f"   ok: extrinsic {res.extrinsic_id}", flush=True)
        return res

    def top_up(self, wallet, need: float):
        have = self.balance(wallet)
        if have < need:
            self.send(f"fund {wallet.name} with {need - have:.4f} TAO",
                      bt.Transfer(dest_ss58=wallet.coldkeypub.ss58_address, amount_tao=round(need - have, 6)), self.owner)

    def register(self, netuid, wallets):
        known = {n.hotkey for n in self.metagraph(netuid).neurons}
        for w in wallets:
            if w.hotkey.ss58_address in known:
                print(f"   {w.name}/{w.hotkey_str} already registered", flush=True)
                continue
            price = tao(self.sub.subnets.burn(netuid))
            while price > self.a.max_burn:
                if not self.a.wait:
                    raise SystemExit(f"registration costs {price} TAO, above --max-burn {self.a.max_burn}")
                print(f"   registration costs {price:.4f} TAO, waiting for {self.a.max_burn}", flush=True)
                time.sleep(300)
                price = tao(self.sub.subnets.burn(netuid))
            self.top_up(w, price * 1.1 + FEE_MARGIN)
            self.send(f"register {w.name} hotkey {w.hotkey.ss58_address[:8]} ({price:.6f} TAO)",
                      bt.BurnedRegister(netuid=netuid, max_burn_tao=self.a.max_burn), w)

    def stake(self, netuid):
        for w, amount in zip(self.vals, (self.a.stake, self.a.stake / 2)):
            n = self.metagraph(netuid).by_hotkey(w.hotkey.ss58_address)
            if n and n.total_stake.rao > 0:
                print(f"   validator uid {n.uid} already has stake {tao(n.total_stake):.4f}")
                continue
            self.top_up(w, amount + FEE_MARGIN)
            self.send(f"stake {amount} TAO on validator {w.hotkey.ss58_address[:8]}",
                      bt.AddStake(hotkey_ss58=w.hotkey.ss58_address, netuid=netuid, amount_tao=amount,
                                  rate_tolerance=self.a.slippage), w)

    # ------------------------------------------------------------- commands
    def status(self):
        print(f"testnet block {self.sub.block}, runtime {self.sub.spec_version}")
        for w in (self.owner, self.vals[0], self.miners[0]):
            print(f"  {w.name:<10} {w.coldkeypub.ss58_address}  {self.balance(w):.6f} TAO")
        print(f"  creating a subnet costs {self.subnet_cost():.6f} TAO now")
        netuid = self.netuid()
        if netuid is None:
            print("  no subnet owned by pet-owner yet")
            return
        print(f"  netuid {netuid}, started: {self.started(netuid)}")
        for n in self.metagraph(netuid).neurons:
            print(f"    uid {n.uid:>3} {n.hotkey} permit={n.validator_permit!s:<5} stake={tao(n.total_stake):.4f} "
                  f"incentive={n.incentive:.4f} dividends={n.dividends:.4f} axon={n.axon} last_update={n.last_update}")

    def create_subnet(self):
        while True:
            left = self.blocks_until_slot()
            if left and not self.a.wait:
                raise SystemExit(f"the network-wide subnet slot opens in {left} blocks (~{left * 12 // 60} min); use --wait")
            if left:
                print(f"   subnet slot opens in {left} blocks", flush=True)
                time.sleep(min(600, max(3, (left - 2) * 12)))
                continue
            cost = self.subnet_cost()  # may have doubled if someone else took the slot
            if cost > self.a.max_cost:
                raise SystemExit(f"creating a subnet costs {cost} TAO, above --max-cost {self.a.max_cost}")
            try:
                return self.send(f"create subnet ({cost:.4f} TAO)", bt.RegisterSubnet(), self.owner)
            except bt.ChainError as e:
                if self.netuid() is not None:  # landed although the client saw an error
                    return None
                if not self.a.wait or "rate limit" not in str(e):
                    raise
                print("   someone else took the slot, waiting for the next one", flush=True)
                time.sleep(12)

    def deploy(self):
        netuid = self.netuid()
        if netuid is None:
            cost = self.subnet_cost()
            if cost > self.a.max_cost:
                raise SystemExit(f"creating a subnet costs {cost} TAO, above --max-cost {self.a.max_cost}")
            if self.balance(self.owner) < cost + FEE_MARGIN:
                raise SystemExit(f"pet-owner needs at least {cost + FEE_MARGIN:.3f} TAO, has {self.balance(self.owner):.6f}. "
                                 f"Send testnet TAO to {self.owner.coldkeypub.ss58_address}")
            self.create_subnet()
            for _ in range(20):
                netuid = self.netuid()
                if netuid is not None:
                    break
                time.sleep(6)
            if netuid is None:
                raise SystemExit("subnet transaction succeeded but no owned netuid is visible yet; re-run")
        print(f"netuid {netuid}")
        if not self.started(netuid):
            self.send("start the subnet", bt.StartCall(netuid=netuid), self.owner)
        self.register(netuid, self.vals + self.miners)
        self.stake(netuid)
        self.status()


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("command", choices=("status", "deploy"))
    p.add_argument("--netuid", type=int, default=None, help="Use this subnet instead of looking up the owner's newest.")
    p.add_argument("--wallet-path", default="~/.bittensor/wallets")
    p.add_argument("--max-cost", type=float, default=2.0, help="Most TAO to pay for creating the subnet.")
    p.add_argument("--max-burn", type=float, default=0.5, help="Most TAO to pay per registration.")
    p.add_argument("--wait", action="store_true", help="Wait for the subnet slot and for prices under the caps.")
    p.add_argument("--stake", type=float, default=0.2, help="TAO staked on the first validator (the second gets half).")
    p.add_argument("--slippage", type=float, default=0.5, help="Stake price tolerance; a fresh pool is very shallow.")
    args = p.parse_args()
    return getattr(Deployer(args), args.command)()


if __name__ == "__main__":
    sys.exit(main())
