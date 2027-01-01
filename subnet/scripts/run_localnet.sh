#!/usr/bin/env bash
# Pet Arena (智宠擂台) subnet on a local subtensor chain, end to end:
#   chain (docker) -> wallets -> fund from Alice -> create + start subnet -> register 1 validator + 3 miners
#   -> stake for a validator permit -> run 3 training miners (budgets 20 / 5 / 1 generations per round)
#   + validator in the background -> wait for weights on chain.
# Optional: SECOND_VALIDATOR=1 registers + stakes a second validator hotkey (pob-val/v2) and runs it too,
# to compare round digests. Wallet / container names keep their historical "pob" prefix.
#
# Follows the official local-build docs (docker image ghcr.io/opentensor/subtensor-localnet:devnet-ready,
# `btcli wallet create --uri alice`, transfers from Alice, `btcli subnet create/start`) with the flags of the
# installed btcli 9.23.2. Wallets live in a SEPARATE path ($WALLET_PATH, default ~/.bittensor/wallets-local).
#
# Usage:   subnet/scripts/run_localnet.sh            (idempotent: reuses chain, wallets, subnet if present)
# Stop:    subnet/scripts/run_localnet.sh stop       (kills neurons, stops the chain container)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SUBNET="$ROOT/subnet"
PY="${PY:-$ROOT/.venv/bin/python}"
BTCLI="${BTCLI:-$ROOT/.venv/bin/btcli}"
export POB_WALLET_PATH="${WALLET_PATH:-$HOME/.bittensor/wallets-local}"
export POB_NETWORK="${NETWORK:-ws://127.0.0.1:9944}"
export NO_PROXY='*'          # never send the local websocket through a system proxy
WP="$POB_WALLET_PATH"; NET="$POB_NETWORK"
CONTAINER="${CONTAINER:-pob_localnet}"
IMAGE="ghcr.io/opentensor/subtensor-localnet:devnet-ready"
LOGS="$SUBNET/logs"; mkdir -p "$LOGS" "$WP"
ROUND_BLOCKS="${ROUND_BLOCKS:-60}"   # localnet block rate varied 0.1-3 blocks/s under load: 60 blocks = 20 s .. 8 min
H="$PY $SUBNET/scripts/localnet_helper.py"
say() { printf '\n\033[1m== %s\033[0m\n' "$*"; }
cli() { echo "+ btcli $*" | sed "s#$WP#\$WP#g"; "$BTCLI" "$@" < /dev/null; }

if [[ "${1:-}" == "stop" ]]; then
  for f in "$LOGS"/*.pid; do [[ -f "$f" ]] && ps -p "$(cat "$f")" -o command= 2>/dev/null | grep -q "$SUBNET/neurons/" && kill "$(cat "$f")" && echo "stopped $(basename "$f" .pid)"; rm -f "$f"; done
  docker stop "$CONTAINER" 2>/dev/null || true
  exit 0
fi

say "1. local chain ($IMAGE, fast blocks) on 9944/9945"
if ! docker ps --format '{{.Names}}' | grep -qx "$CONTAINER"; then
  docker run -d --rm --name "$CONTAINER" -p 127.0.0.1:9944:9944 -p 127.0.0.1:9945:9945 "$IMAGE"
fi
echo "chain block: $($H wait-chain)"

say "2. wallets in $WP (mnemonics go to $WP/create.log, mode 600)"
umask 077
[[ -f "$WP/alice/coldkey" ]] || cli wallet create --uri alice --wallet.name alice --hotkey default --wallet-path "$WP" --no-use-password
for w in pob-owner pob-val; do
  [[ -f "$WP/$w/coldkey" ]] || cli wallet create --wallet.name "$w" --hotkey default --wallet-path "$WP" --no-use-password --n-words 12 >> "$WP/create.log" 2>&1
done
[[ -f "$WP/pob-miner/coldkey" ]] || cli wallet create --wallet.name pob-miner --hotkey m1 --wallet-path "$WP" --no-use-password --n-words 12 >> "$WP/create.log" 2>&1
for h in m2 m3; do
  [[ -f "$WP/pob-miner/hotkeys/$h" ]] || cli wallet new-hotkey --wallet.name pob-miner --hotkey "$h" --wallet-path "$WP" --no-use-password --n-words 12 >> "$WP/create.log" 2>&1
done
umask 022

say "3. fund from Alice"
for w in pob-owner pob-val pob-miner; do
  [[ -f "$LOGS/funded-$w" ]] && { echo "$w already funded"; continue; }
  addr="$($H ss58 "$w" default cold 2>/dev/null || $H ss58 "$w" m1 cold)"
  cli wallet transfer --wallet.name alice --wallet-path "$WP" --destination "$addr" --amount "${FUND:-5000}" --network "$NET" --no-prompt && touch "$LOGS/funded-$w"
done
cli wallet balance --wallet.name pob-owner --wallet-path "$WP" --network "$NET"

say "4. create subnet"
OWNER_CK="$($H ss58 pob-owner default cold)"
NETUID="${NETUID:-$($H netuid-of "$OWNER_CK")}"
if [[ -z "$NETUID" ]]; then
  cli subnets burn-cost --network "$NET"
  # optional identity fields (github/contact/discord/logo/...) are answered with Enter = empty
  echo "+ btcli subnets create --subnet-name pet-arena ... (identity prompts answered empty)"
  printf '\n%.0s' {1..40} | "$BTCLI" subnets create --subnet-name pet-arena --wallet.name pob-owner --hotkey default \
      --wallet-path "$WP" --network "$NET" --no-mev-protection --no-prompt \
      --description "Pet Arena: trained pet brains fight deterministic, replayable sumo matches"
  NETUID="$($H netuid-of "$OWNER_CK")"
fi
[[ -n "$NETUID" ]] || { echo "could not find the new netuid"; exit 1; }
echo "NETUID=$NETUID" | tee "$LOGS/netuid"

say "5. start subnet (retries until the start delay has passed)"
for i in $(seq 1 60); do
  if cli subnets start --netuid "$NETUID" --wallet.name pob-owner --wallet-path "$WP" --network "$NET" --no-prompt 2>&1 | tee "$LOGS/start.out" | grep -qiE "success|started|already"; then break; fi
  cli subnets check-start --netuid "$NETUID" --network "$NET" || true
  sleep 5
done

say "6. register validator + 3 miners (btcli 9 sometimes reports a websocket error although the extrinsic landed: verify and retry)"
REG="pob-val:default pob-miner:m1 pob-miner:m2 pob-miner:m3"
if [[ "${SECOND_VALIDATOR:-0}" == 1 ]]; then
  [[ -f "$WP/pob-val/hotkeys/v2" ]] || (umask 077; cli wallet new-hotkey --wallet.name pob-val --hotkey v2 --wallet-path "$WP" --no-use-password --n-words 12 >> "$WP/create.log" 2>&1)
  REG="$REG pob-val:v2"
fi
for wh in $REG; do
  w="${wh%%:*}"; h="${wh##*:}"
  hk="$($H ss58 "$w" "$h" hot)"
  for i in 1 2 3 4 5; do
    if $H status "$NETUID" | grep -q "$hk"; then echo "$w/$h registered"; break; fi
    cli subnets register --netuid "$NETUID" --wallet.name "$w" --hotkey "$h" --wallet-path "$WP" --network "$NET" --no-prompt || true
    sleep 2
  done
done

say "6b. owner: disable commit-reveal weights (this localnet runtime is too old for SDK 11's timelocked path)"
if $H status "$NETUID" | grep -q '"commit_reveal_weights_enabled": true'; then
  cli sudo set --netuid "$NETUID" --param commit_reveal_weights_enabled --value false --wallet.name pob-owner \
      --wallet-path "$WP" --network "$NET" --no-prompt
fi

say "7. stake to the validator hotkey for a permit"
VAL_HK="$($H ss58 pob-val default hot)"
if ! $H wait-permit "$NETUID" "$VAL_HK" 1 2>/dev/null; then
cli stake add --netuid "$NETUID" --amount "${STAKE:-1000}" --wallet.name pob-val --hotkey default --wallet-path "$WP" \
    --network "$NET" --no-safe-staking --no-mev-protection --no-prompt
fi
$H wait-permit "$NETUID" "$VAL_HK" 600
if [[ "${SECOND_VALIDATOR:-0}" == 1 ]]; then
  VAL2_HK="$($H ss58 pob-val v2 hot)"
  if ! $H wait-permit "$NETUID" "$VAL2_HK" 1 2>/dev/null; then
    cli stake add --netuid "$NETUID" --amount "${STAKE2:-500}" --wallet.name pob-val --hotkey v2 --wallet-path "$WP" \
        --network "$NET" --no-safe-staking --no-mev-protection --no-prompt
  fi
  $H wait-permit "$NETUID" "$VAL2_HK" 600
fi
$H status "$NETUID"

say "8. run 3 miners + validator in the background (logs in $LOGS)"
start_bg() { local name="$1"; shift; if [[ -f "$LOGS/$name.pid" ]] && kill -0 "$(cat "$LOGS/$name.pid")" 2>/dev/null; then echo "$name already running"; return; fi
  nohup "$PY" "$@" > "$LOGS/$name.log" 2>&1 & echo $! > "$LOGS/$name.pid"; echo "$name pid $(cat "$LOGS/$name.pid")"; }
# subtensor rejects 127.0.0.1 in serve_axon ("An invalid IP address is passed to the serve function"),
# so publish this machine's LAN address; the miners bind 0.0.0.0 and the validator dials the on-chain axon.
EXTERNAL_IP="${EXTERNAL_IP:-$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || hostname -I 2>/dev/null | awk '{print $1}')}"
echo "publishing miner axons at the LAN address of this machine"
port=8091
for h in m1 m2 m3; do
  gens=$([[ $h == m1 ]] && echo 20 || ([[ $h == m2 ]] && echo 5 || echo 1))   # training budget per round
  start_bg "miner-$h" "$SUBNET/neurons/miner.py" --netuid "$NETUID" --subtensor.network "$NET" \
      --wallet.name pob-miner --wallet.hotkey "$h" --wallet.path "$WP" \
      --axon.port "$port" --axon.external_ip "$EXTERNAL_IP" --train.generations "$gens" \
      --neuron.round_blocks "$ROUND_BLOCKS" --neuron.sync_seconds 10
  port=$((port + 1))
done
sleep 8
start_bg validator "$SUBNET/neurons/validator.py" --netuid "$NETUID" --subtensor.network "$NET" \
    --wallet.name pob-val --wallet.hotkey default --wallet.path "$WP" \
    --neuron.round_blocks "$ROUND_BLOCKS"
if [[ "${SECOND_VALIDATOR:-0}" == 1 ]]; then
  start_bg validator-v2 "$SUBNET/neurons/validator.py" --netuid "$NETUID" --subtensor.network "$NET" \
      --wallet.name pob-val --wallet.hotkey v2 --wallet.path "$WP" \
      --neuron.round_blocks "$ROUND_BLOCKS"
fi

say "9. wait for set_weights OK in the validator log"
for i in $(seq 1 120); do grep -q "set_weights OK" "$LOGS/validator.log" && break; sleep 5; done
grep -E "set_weights" "$LOGS/validator.log" | tail -3
$H weights "$NETUID"
echo "stop everything with: $0 stop"
