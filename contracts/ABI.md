# Contract ABI for the relayer

Source of truth: `src/interfaces/*.sol` (structs in `src/interfaces/Intents.sol`). JSON ABIs after `forge build`:
`out/<Name>.sol/<Name>.json`. Chain ids: 945 (Subtensor testnet), 31337 (anvil). `EVM = cancun`.

The relayer only ever calls **PetGateway**. Everything else here is for reading state and decoding events and errors.

## EIP-712

### User intents: signed against `IntentVerifier`, not the gateway

```
name: "ProveOrBreak"   version: "1"   chainId: <chain>   verifyingContract: <IntentVerifier address>
```

Exact type strings:

```
Action(address user,uint8 kind,bytes32 ref,uint256 maxFee,uint256 nonce,uint256 deadline)
Transfer(address user,address to,uint256 amount,uint256 maxFee,uint256 nonce,uint256 deadline)
Redeem(address user,address to,uint256 amount,uint256 maxFee,uint256 nonce,uint256 deadline)
Claim(address user,address to,uint256 round,uint256 amount,uint256 nonce,uint256 deadline)
Delegate(address user,address key,uint256 kinds,uint256 spendLimit,uint256 expiry,uint256 maxFee,uint256 nonce,uint256 deadline)
CancelNonces(address user,uint256 newNonce,uint256 deadline)
```

- `kind`: 0 Hatch, 1 Train, 2 Enter, 3 EnergyRefill.
- `nonce` must equal `IntentVerifier.nonces(user)`. One sequence per user, shared by all intent types and by session keys.
- `deadline` is a unix timestamp; valid while `block.timestamp <= deadline`.
- Signatures are 65-byte `r || s || v`, low-s, EOA keys only. ERC-1271 wallets and EIP-2098 compact signatures are not supported.
- Only `Action` may be signed by a session key. Everything else needs the user's own key.

### ERC-2612 permit: signed against `PbUSD`

```
name: "Prove or Break USD"   version: "1"   chainId: <chain>   verifyingContract: <PbUSD address>
Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)
```

`spender` is the PetGateway. `nonce` is `PbUSD.nonces(owner)`, a different counter from the intent nonce.
A permit somebody already submitted, or a broken one, is ignored; the call then depends on the existing allowance.

### Validator results: signed against `ResultOracle`

```
name: "ProveOrBreakResults"   version: "1"   chainId: <chain>   verifyingContract: <ResultOracle address>
Result(uint256 round,bytes32 root,uint256 total)
```

## PetGateway: functions

```solidity
struct Permit { uint256 value; uint256 deadline; uint8 v; bytes32 r; bytes32 s; }   // deadline = 0 means "no permit"

executeAction(Action a, bytes sig, Permit permit)
executeTransfer(Transfer t, bytes sig, Permit permit)
executeRedeem(Redeem r, bytes sig, Permit permit)
executeClaim(Claim c, bytes32[] proof, bytes sig, Permit permit)
executeDelegate(Delegate d, bytes sig, Permit permit)
```

Struct fields are in the same order as the type strings. All are non-payable.

Who may call: a registered relayer (reimbursed from GasTank in the same transaction), or `msg.sender == user`
(not reimbursed, pays no gas component in the fee). Anyone else gets `NotAuthorisedSubmitter`.

| Call | What the user pays (pbUSD, 6 decimals) | Allowance to the gateway needed |
| --- | --- | --- |
| executeAction | `maxFee = 0`: nothing, ever. `maxFee > 0`: the fee | fee |
| executeTransfer | fee, on top of `amount` | `amount + fee` |
| executeRedeem | fee, on top of `amount`; 0.3% is taken out of `amount` | `amount + fee` |
| executeClaim | nothing | `amount` only if `to != user` |
| executeDelegate | same rule as executeAction | fee |

- **The signed `maxFee` chooses the mode of an Action or Delegate** (also when a session key signs):
  - `maxFee = 0`: free only. Uses one free action of the user and the tank's daily free budget. If the quota or the
    budget is used up, or the op can never be free (EnergyRefill), it reverts with `FreeActionUnavailable(user)`.
    The user is never charged, and an attached permit is ignored.
  - `maxFee > 0`: paid. Charged at most `maxFee`; the free quota and the free budget are not touched.
- fee = max(base price, gas cost x rate x (1 + markup)), rounded up. Above `maxFee` the whole call reverts.
- The VIP discount applies to paid Actions and Delegates only, not to Transfer or Redeem. When it pushes the fee below
  the gas cost, the whole gas cost counts against the tank's **free budget** (`Settled.subsidised = true`), not against the
  user's free quota. Once that budget is used up, the VIP pays the plain gas fee (still at most `maxFee`).
- For Redeem, `maxFee` must cover the 0.3% redemption fee **plus** the service fee.
- "Redeem everything" or "send everything" must leave room for the fee.
- Per-user limits: a daily number of actions and a minimum interval between two Actions/Delegates of one user
  (1 second by default, so **two actions of one user cannot land in the same block**, unless VIP). Submit them one after the other.
- Claim: if someone already claimed for the user, it reverts with `AlreadyClaimed`; the prize is then already in the user's account.
- Days are UTC days (`block.timestamp / 86400`).

Gas: always simulate with `eth_call` / `eth_estimateGas` from the relayer address first, with the real gas price set
(the fee depends on `tx.gasprice`). A reverted transaction is not reimbursed. The first transaction on a new user costs more.
Measured with receipts on anvil, in gas: free action 149k (new user 183k), paid action 185k (+65k with the first permit),
by session key 210k, Transfer 166k, Redeem 218k, Claim 194k, Delegate 205k. Set the gas limit from the estimate plus a margin.
Do not rely on revert data for safety: chain 945 has been seen to return it empty. A failed simulation means "do not send".

## Views the relayer needs

```solidity
IntentVerifier.nonces(address user) -> uint256
IntentVerifier.domainSeparator() -> bytes32
AccountPolicy.isBlacklisted(address) -> bool
AccountPolicy.remainingToday(address user) -> (uint256 actionsLeft, uint256 freeLeft)
AccountPolicy.tierOf(address) -> uint8;  tierConfig(uint8) -> (uint32 freePerDay, uint32 actionsPerDay, uint16 discountBps)
FeeOracle.quote(uint8 op, uint256 gasCostWei, uint256 discountBps, bool canSubsidise) -> (uint256 fee, bool subsidised)
FeeOracle.priceOf(uint8 op) -> (uint256 price, bool freeEligible)
FeeOracle.rate() / rateUpdatedAt() / markupBps()
GasTank.limits() -> (uint64 maxGasPrice, uint64 maxPerTx, uint96 dailyBudget, uint96 dailyFreeBudget)
GasTank.budgetLeft() -> (uint256 total, uint256 free);  canSubsidise() -> bool
DelegationRegistry.session(address user, address key) -> (uint128 remaining, uint64 expiry, uint8 kinds)   // kinds = 0: none or revoked
ReservePool.redeemFee(uint256 amount) -> uint256;  redeemAvailable() / mintAvailable() -> uint256
PrizePool.isClaimed(uint256 round, address account, uint256 amount) -> bool;  leafOf(...) -> bytes32;  funded(round) / claimed(round)
ResultOracle.finalResult(uint256 round) -> (bytes32 root, uint256 total)   // reverts ResultNotFinal until final
ResultOracle.resultOf(uint256 round) -> (bytes32 root, uint128 total, uint64 finalAt)
PetGateway.paused() -> bool, AccountPolicy.paused() -> bool (the latter stops non-VIP actions only)
```

Op ids for `FeeOracle` and `Settled.op`: 0-3 the action kinds, 4 Transfer, 5 Redeem, 6 Delegate, 7 Claim (no price).

To suggest a `maxFee`: `quote(op, estimatedGas * min(gasPrice, limits.maxGasPrice), discountBps, false).fee`, plus
`redeemFee(amount)` for Redeem, plus some headroom.

Nonce cancellation (not through the gateway, not reimbursed):
`IntentVerifier.cancelNonces(uint256 newNonce)` by the user, or
`IntentVerifier.cancelNoncesBySig(address user, uint256 newNonce, uint256 deadline, bytes sig)` by anyone.
`newNonce` must be above the current nonce by at most 1000.

## Merkle leaves (PrizePool)

`keccak256(bytes.concat(keccak256(abi.encode(block.chainid, prizePoolAddress, round, account, amount))))`, sorted-pair
hashing (OpenZeppelin `MerkleProof`). Types: `uint256,address,uint256,address,uint256`. Put each account in a round once.

## Events

```solidity
// PetGateway
Settled(address indexed user, address indexed submitter, uint8 indexed op, uint256 nonce, uint256 fee, uint256 gasCost, bool subsidised)
// ActionLedger
ActionRecorded(address indexed user, uint8 indexed kind, bytes32 indexed ref, address signer, uint256 nonce)   // (user, nonce) is unique
// IntentVerifier
NonceUsed(address indexed user, uint256 nonce, bytes32 structHash)
NoncesCancelled(address indexed user, uint256 oldNonce, uint256 newNonce)
// GasTank
Funded(address indexed from, uint256 amount)
Reimbursed(address indexed relayer, uint256 gasUsed, uint256 amount, bool subsidised)
// DelegationRegistry
SessionSet(address indexed user, address indexed key, uint256 kinds, uint256 spendLimit, uint256 expiry)
SessionRevoked(address indexed user, address indexed key)
SessionSpent(address indexed user, address indexed key, uint8 kind, uint256 amount, uint256 remaining)
// ReservePool
Deposited(address indexed from, address indexed to, uint256 amount)
Redeemed(address indexed from, address indexed to, uint256 amount, uint256 fee, uint256 paid)   // from = gateway when relayed
// PrizePool
PrizeFunded(uint256 indexed round, address indexed sponsor, uint256 amount, uint256 totalFunded)
PrizeClaimed(uint256 indexed round, address indexed account, uint256 amount, address indexed submitter)
// ResultOracle
ResultSubmitted(uint256 indexed round, bytes32 root, uint256 total, uint256 finalAt)
ResultVetoed(uint256 indexed round, bytes32 root, bytes32 indexed reason, address indexed by)
// AccountPolicy
Blacklisted(address indexed account, bytes32 indexed reason, address indexed by)
Unblacklisted(address indexed account, bytes32 indexed reason, address indexed by)
VipSet(address indexed account, uint8 oldTier, uint64 oldExpiry, uint8 newTier, uint64 newExpiry, address indexed by)
// any module, for every scalar setting
ParameterChanged(bytes32 indexed name, uint256 oldValue, uint256 newValue, address indexed by)   // name = bytes32("markupBps") etc.
```

`by` is the PetAccessManager when an operation was run with `execute()`; match it to `OperationScheduled` there.

## Custom errors by contract

Any recipient, token or role holder below `0x10000` (zero address, precompiles) is refused with `ReservedAddress(address)`.
Reimbursements are rounded down to whole multiples of 1e9 wei (1 rao).

| Contract | Errors |
| --- | --- |
| PetGateway | `NotAuthorisedSubmitter(address)`, `UnknownKind(uint8)`, `FreeActionUnavailable(address user)`, `FeeAboveMax(uint256 fee,uint256 maxFee)`, `InsufficientAllowance(uint256 allowance,uint256 needed)`, `GasOverheadOutOfBounds()`, `EnforcedPause()` |
| IntentVerifier | `IntentExpired(uint256)`, `InvalidNonce(address user,uint256 expected,uint256 given)`, `InvalidSigner(address user,address recovered)`, `NonceJumpTooLarge(uint256,uint256)`, `ECDSAInvalidSignature()`, `ECDSAInvalidSignatureLength(uint256)`, `ECDSAInvalidSignatureS(bytes32)` |
| DelegationRegistry | `SessionNotActive(address,address)`, `SessionKindNotAllowed(address,address,uint8)`, `SessionLimitExceeded(address,address,uint256 remaining,uint256 amount)`, `BadSession()`, `StaleGrant(address,uint256)`, `InvalidGrantSignature(address,address)` |
| AccountPolicy | `AccountBlocked(address)`, `OrdinaryActionsPaused()`, `DailyActionLimit(address)`, `TooFrequent(address,uint256 retryAt)`, `ReasonRequired()`, `ProtectedAccount(address)`, `BadTier(uint8)`, `BadExpiry(uint64)` |
| FeeOracle | `RateStale(uint256 updatedAt)`, `RateOutOfBounds(uint256)`, `RateJump(uint256,uint256)`, `RateTooSoon(uint256)`, `UnknownOp(uint8)` |
| GasTank | `NotRelayer(address)`, `DailyBudgetExceeded(uint256 left,uint256 needed)`, `FreeBudgetExceeded(uint256 left,uint256 needed)`, `EnforcedPause()` |
| ReservePool | `ZeroAmount()`, `ZeroAddress()`, `RedeemTooSmall(uint256,uint256)`, `SlippageExceeded(uint256,uint256)`, `UnsupportedReserveToken(uint256,uint256)`, `ReserveShortfall(uint256,uint256)`, `RollingLimitExceeded(uint256 available,uint256 needed)` |
| PrizePool | `AlreadyClaimed(uint256,address)`, `InvalidProof()`, `RoundUnderfunded(uint256,uint256,uint256)`, `RoundTotalExceeded(uint256,uint256,uint256)` |
| ResultOracle | `ResultNotFinal(uint256)`, `ResultExists(uint256)`, `ResultWasVetoed(uint256,bytes32)`, `NotEnoughSignatures(uint256,uint256)`, `NotAValidator(address)`, `SignersNotAscending()` |
| any managed module | `ParameterOutOfBounds(bytes32 name,uint256 value)`, `AccessManagedUnauthorized(address caller)` |
| PbUSD | ERC-6093 errors: `ERC20InsufficientBalance(address,uint256,uint256)`, `ERC20InsufficientAllowance(...)`, ...; `AccountBlocked(address)` from AccountPolicy |

Errors raised inside a module bubble up unchanged through the gateway, so decode against the union of all ABIs.
Retryable later: `RateStale`, `FreeActionUnavailable` (next UTC day, or sign again with `maxFee > 0`), `DailyBudgetExceeded`, `FreeBudgetExceeded`, `TooFrequent`, `EnforcedPause`, `OrdinaryActionsPaused`, `RollingLimitExceeded`.
Needs a new signature: `IntentExpired`, `InvalidNonce`, `FeeAboveMax`.
