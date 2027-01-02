#!/usr/bin/env bash
# Run 3 miners and 3 validators of the Pet Arena subnet on the public Bittensor testnet, in the background.
#   NETUID=<n> subnet/scripts/run_testnet.sh start | stop | status
# Create the subnet and register the wallets first: subnet/scripts/deploy_testnet.py deploy --wait
#
# EXTERNAL_IP is written on chain, permanently and publicly. The default is a documentation address (RFC 5737) that
# reaches nobody: these validators dial such axons at 127.0.0.1. Set a real public address, with the ports open,
# to let validators on other machines reach the miners.
set -euo pipefail
SUBNET="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PY="${PY:-$(dirname "$SUBNET")/.venv/bin/python}"
LOGS="$SUBNET/logs"; mkdir -p "$LOGS"
ROUND_BLOCKS="${ROUND_BLOCKS:-50}"   # 12 s per block: about 10 minutes
EXTERNAL_IP="${EXTERNAL_IP:-203.0.113.1}"
export NO_PROXY='*'

running() { [[ -f "$LOGS/$1.pid" ]] && ps -p "$(cat "$LOGS/$1.pid")" -o command= 2>/dev/null | grep -q "$SUBNET/neurons/"; }
start_bg() {
  local name="$1"; shift
  if running "$name"; then echo "$name already running"; return; fi
  nohup "$PY" -u "$@" --netuid "$NETUID" --subtensor.network test --neuron.round_blocks "$ROUND_BLOCKS" \
      >> "$LOGS/$name.log" 2>&1 &
  echo $! > "$LOGS/$name.pid"; echo "$name pid $!"
}
NAMES=(testnet-miner-m1 testnet-miner-m2 testnet-miner-m3 testnet-validator-owner testnet-validator testnet-validator-v2)

case "${1:-}" in
  start)
    : "${NETUID:?set NETUID}"
    i=0
    for g in 20 5 1; do   # training generations per round
      i=$((i + 1))
      start_bg "testnet-miner-m$i" "$SUBNET/neurons/miner.py" --wallet.name pet-miner --wallet.hotkey "m$i" \
          --axon.ip "${BIND_IP:-127.0.0.1}" --axon.port $((8090 + i)) --axon.external_ip "$EXTERNAL_IP" --train.generations "$g"
    done
    # The chain hands the voting power of the root validators to the owner's hotkey (ParentKeys). If the owner sets no
    # weights, consensus clips every miner to zero, so the owner must validate too.
    start_bg testnet-validator-owner "$SUBNET/neurons/validator.py" --wallet.name pet-owner --wallet.hotkey default \
        --neuron.axon_host_override 127.0.0.1
    start_bg testnet-validator "$SUBNET/neurons/validator.py" --wallet.name pet-val --wallet.hotkey default \
        --neuron.axon_host_override 127.0.0.1
    start_bg testnet-validator-v2 "$SUBNET/neurons/validator.py" --wallet.name pet-val --wallet.hotkey v2 \
        --neuron.axon_host_override 127.0.0.1 ;;
  stop)
    for n in "${NAMES[@]}"; do if running "$n"; then kill "$(cat "$LOGS/$n.pid")" && echo "stopped $n"; fi; rm -f "$LOGS/$n.pid"; done ;;
  status)
    for n in "${NAMES[@]}"; do if running "$n"; then echo "$n running, pid $(cat "$LOGS/$n.pid")"; else echo "$n not running"; fi; done ;;
  *) sed -n 2,9p "$0"; exit 2 ;;
esac
