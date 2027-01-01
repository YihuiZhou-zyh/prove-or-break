// Only what the relayer calls, reads or decodes. No administrative function appears here, so the
// relayer could not encode one even by mistake. Mirrors contracts/ABI.md.
import { parseAbi } from 'viem';

export const structs = [
  'struct Action { address user; uint8 kind; bytes32 ref; uint256 maxFee; uint256 nonce; uint256 deadline; }',
  'struct Transfer { address user; address to; uint256 amount; uint256 maxFee; uint256 nonce; uint256 deadline; }',
  'struct Redeem { address user; address to; uint256 amount; uint256 maxFee; uint256 nonce; uint256 deadline; }',
  'struct Claim { address user; address to; uint256 round; uint256 amount; uint256 nonce; uint256 deadline; }',
  'struct Delegate { address user; address key; uint256 kinds; uint256 spendLimit; uint256 expiry; uint256 maxFee; uint256 nonce; uint256 deadline; }',
  'struct Permit { uint256 value; uint256 deadline; uint8 v; bytes32 r; bytes32 s; }',
];

export const gatewayAbi = parseAbi([
  ...structs,
  'function executeAction(Action a, bytes sig, Permit permit)',
  'function executeTransfer(Transfer t, bytes sig, Permit permit)',
  'function executeRedeem(Redeem r, bytes sig, Permit permit)',
  'function executeClaim(Claim c, bytes32[] proof, bytes sig, Permit permit)',
  'function executeDelegate(Delegate d, bytes sig, Permit permit)',
  'function paused() view returns (bool)',
  'function verifier() view returns (address)',
  'function policy() view returns (address)',
  'function feeOracle() view returns (address)',
  'function tank() view returns (address)',
  'function delegations() view returns (address)',
  'function pool() view returns (address)',
]);

export const verifierAbi = parseAbi([
  'function nonces(address user) view returns (uint256)',
  'function domainSeparator() view returns (bytes32)',
]);

export const policyAbi = parseAbi([
  'struct Tier { uint32 freePerDay; uint32 actionsPerDay; uint16 discountBps; }',
  'function isBlacklisted(address account) view returns (bool)',
  'function remainingToday(address user) view returns (uint256 actionsLeft, uint256 freeLeft)',
  'function tierOf(address account) view returns (uint8)',
  'function tierConfig(uint8 tier) view returns (Tier)',
  'function paused() view returns (bool)',
]);

export const feeOracleAbi = parseAbi([
  'function quote(uint8 op, uint256 gasCost, uint256 discountBps, bool canSubsidise) view returns (uint256 fee, bool subsidised)',
  'function priceOf(uint8 op) view returns (uint256 price, bool freeEligible)',
  'function rateUpdatedAt() view returns (uint256)',
]);

export const tankAbi = parseAbi([
  'struct Limits { uint64 maxGasPrice; uint64 maxPerTx; uint96 dailyBudget; uint96 dailyFreeBudget; }',
  'function limits() view returns (Limits)',
  'function budgetLeft() view returns (uint256 total, uint256 free)',
  'function canSubsidise() view returns (bool)',
  'function paused() view returns (bool)',
]);

export const registryAbi = parseAbi([
  'struct Session { uint128 remaining; uint64 expiry; uint8 kinds; }',
  'function session(address user, address key) view returns (Session)',
]);

export const reserveAbi = parseAbi(['function redeemFee(uint256 amount) view returns (uint256)']);

/** Union of every custom error a relayed call can surface; modules bubble them up unchanged. */
export const errorsAbi = parseAbi([
  'error NotAuthorisedSubmitter(address caller)',
  'error UnknownKind(uint8 kind)',
  'error FreeActionUnavailable(address user)',
  'error FeeAboveMax(uint256 fee, uint256 maxFee)',
  'error InsufficientAllowance(uint256 allowance, uint256 needed)',
  'error EnforcedPause()',
  'error IntentExpired(uint256 deadline)',
  'error InvalidNonce(address user, uint256 expected, uint256 given)',
  'error InvalidSigner(address user, address recovered)',
  'error ECDSAInvalidSignature()',
  'error ECDSAInvalidSignatureLength(uint256 length)',
  'error ECDSAInvalidSignatureS(bytes32 s)',
  'error SessionNotActive(address user, address key)',
  'error SessionKindNotAllowed(address user, address key, uint8 kind)',
  'error SessionLimitExceeded(address user, address key, uint256 remaining, uint256 amount)',
  'error BadSession()',
  'error StaleGrant(address user, uint256 nonce)',
  'error InvalidGrantSignature(address user, address recovered)',
  'error AccountBlocked(address account)',
  'error OrdinaryActionsPaused()',
  'error DailyActionLimit(address user)',
  'error TooFrequent(address user, uint256 retryAt)',
  'error RateStale(uint256 updatedAt)',
  'error UnknownOp(uint8 op)',
  'error NotRelayer(address account)',
  'error DailyBudgetExceeded(uint256 left, uint256 needed)',
  'error FreeBudgetExceeded(uint256 left, uint256 needed)',
  'error ZeroAmount()',
  'error ZeroAddress()',
  'error ReservedAddress(address account)',
  'error RedeemTooSmall(uint256 amount, uint256 fee)',
  'error RollingLimitExceeded(uint256 available, uint256 needed)',
  'error AlreadyClaimed(uint256 round, address account)',
  'error InvalidProof()',
  'error RoundUnderfunded(uint256 round, uint256 funded, uint256 needed)',
  'error RoundTotalExceeded(uint256 round, uint256 total, uint256 needed)',
  'error ResultNotFinal(uint256 round)',
  'error ERC20InsufficientBalance(address sender, uint256 balance, uint256 needed)',
  'error ERC20InsufficientAllowance(address spender, uint256 allowance, uint256 needed)',
]);
