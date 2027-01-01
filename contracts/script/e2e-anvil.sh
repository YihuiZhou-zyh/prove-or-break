#!/usr/bin/env bash
# Deploy to a throwaway local anvil, run one real transaction per operation, and compare every reimbursement with the
# relayer's receipt. Starts and stops its own anvil. Uses anvil's public test keys only.
set -euo pipefail
cd "$(dirname "$0")/.."
export NO_PROXY='*'
PORT="${PORT:-8599}"
RPC="http://127.0.0.1:$PORT"
LOG="$(mktemp -d)"

anvil --port "$PORT" --gas-price 10000000000 --silent &
ANVIL_PID=$!
trap 'kill "$ANVIL_PID" 2>/dev/null || true; rm -rf "$LOG"' EXIT
for _ in $(seq 50); do cast chain-id --rpc-url "$RPC" >/dev/null 2>&1 && break; sleep 0.1; done

# anvil accounts 0 (deployer), 1 (relayer), 2-4 (validators), 5 (guardian)
export DEPLOYER_PRIVATE_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
export RELAYER_KEY=0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d
V2=0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a
V3=0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6
export VALIDATOR_KEYS="$V2,$V3"
RELAYER="$(cast wallet address "$RELAYER_KEY")"; export RELAYER
VALIDATORS="$(cast wallet address "$V2"),$(cast wallet address "$V3"),0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65"; export VALIDATORS
export GUARDIAN=0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc
export MIN_DELAY=60 CHALLENGE_PERIOD=600 TANK_FUND=1000000000000000000 MOCK_MINT=1000000000000

run() { forge script "$1" --rpc-url "$RPC" --broadcast --slow --legacy --with-gas-price 10gwei "${@:2}"; }

run script/Deploy.s.sol > "$LOG/deploy" 2>&1 || { cat "$LOG/deploy"; exit 1; }
grep -E '^ *[A-Z_]+=' "$LOG/deploy" | sed 's/^ */  /'
PET_GATEWAY="$(grep -oE 'PET_GATEWAY=0x[0-9a-fA-F]+' "$LOG/deploy" | cut -d= -f2)"; export PET_GATEWAY
TANK="$(grep -oE 'GAS_TANK=0x[0-9a-fA-F]+' "$LOG/deploy" | cut -d= -f2)"
DEPLOY_GAS=$(jq -r '.receipts[].gasUsed' broadcast/Deploy.s.sol/31337/run-latest.json | while read -r g; do echo $((g)); done | paste -sd+ - | bc)
echo "deployment: $(jq '.receipts | length' broadcast/Deploy.s.sol/31337/run-latest.json) transactions, $DEPLOY_GAS gas"

TOPIC="$(cast keccak 'Reimbursed(address,uint256,uint256,bool)')"
FAILED=0
# step <label> <solidity signature> <args...>
step() {
  local label="$1" sig="$2"; shift 2
  cast rpc --rpc-url "$RPC" evm_increaseTime 5 >/dev/null; cast rpc --rpc-url "$RPC" evm_mine >/dev/null
  run script/Smoke.s.sol --sig "$sig" "$@" > "$LOG/step" 2>&1 || { cat "$LOG/step"; exit 1; }
  local file="broadcast/Smoke.s.sol/31337/${sig%%(*}-latest.json"
  [ "$label" = - ] && return
  local used paid diff
  used=$(( $(jq -r '.receipts[-1].gasUsed' "$file") ))
  paid=$(jq -r --arg t "$TOPIC" --arg a "$(echo "$TANK" | tr 'A-F' 'a-f')" \
    '.receipts[-1].logs[] | select(.topics[0]==$t and (.address|ascii_downcase)==$a) | .data' "$file")
  paid=$(( $(cast to-dec "0x${paid:66:64}") / 10000000000 ))
  diff=$((paid - used))
  printf '%-34s receipt %7d  reimbursed %7d  difference %6d gas (%s%%)\n' "$label" "$used" "$paid" "$diff" \
    "$(echo "scale=2; $diff * 100 / $used" | bc)"
  # Once in its life the tank writes a fresh storage slot, which it does not see (17k gas).
  if [ "$label" != 'free action, first of the system' ] && { [ "$diff" -gt 5000 ] || [ "$diff" -lt -500 ]; }; then FAILED=1; fi
}

step - 'prepare(uint256)' 1
step - 'prepare(uint256)' 2
cast rpc --rpc-url "$RPC" evm_increaseTime 600 >/dev/null
step 'free action, first of the system' 'action(uint8,bool,uint256,uint256)' 0 false 0 0
step 'free action'                      'action(uint8,bool,uint256,uint256)' 1 false 0 0
step 'free delegate'                    'delegate(uint256,uint256)' 15 0
step 'paid action, first permit'        'action(uint8,bool,uint256,uint256)' 3 false 1000000000 5000000
step 'paid action'                      'action(uint8,bool,uint256,uint256)' 1 false 0 5000000
step 'paid action by session key'       'action(uint8,bool,uint256,uint256)' 1 true 0 5000000
step 'paid revoke of a session key'     'delegate(uint256,uint256)' 0 5000000
step 'transfer to a new address'        'send(uint256)' 1000000
step 'transfer'                         'send(uint256)' 1000000
step 'redeem, first'                    'redeem(uint256)' 10000000
step 'redeem'                           'redeem(uint256)' 10000000
step 'claim to self'                    'claim(uint256,address)' 1 0x0000000000000000000000000000000000000000
step 'claim to another address'         'claim(uint256,address)' 2 0x00000000000000000000000000000000c0c00000
step - 'vip(uint8)' 1
step 'free action of a VIP'             'action(uint8,bool,uint256,uint256)' 1 false 0 0
exit "$FAILED"
