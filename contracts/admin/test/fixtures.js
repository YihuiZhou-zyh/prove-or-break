// A plausible state without a chain.
import { getAddress } from 'viem';
import { CONTRACT_NAMES } from '../src/lib/contracts.js';

export const A = (n) => getAddress(`0x${(0x100000 + n).toString(16).padStart(40, '0')}`);
export const addresses = Object.fromEntries(CONTRACT_NAMES.map((n, i) => [n, A(i + 1)]));
export const NOW = 1_800_000_000n;
export const state = () => ({
  addresses, adminCount: 1n, supply: 1_000_000000n, treasuryBalance: 5_000000n, head: { number: 5000n, timestamp: NOW },
  consts: { minDelay: 3600n, expiration: 604800n, MAX_REDEEM_FEE_BPS: 100n, MAX_MINT_LIMIT: 10_000_000_000000n, MIN_REDEEM_LIMIT: 20_000_000000n, MAX_REDEEM_LIMIT: 100_000_000_000000n,
    MAX_TIER: 3n, MAX_FREE_PER_DAY: 100n, MAX_ACTIONS_PER_DAY: 10_000n, MAX_MIN_INTERVAL: 3600n, MIN_RATE: 1_000000n, MAX_RATE: 100_000_000000n, MAX_RATE_CHANGE_BPS: 1000n,
    MIN_RATE_INTERVAL: 3600n, MAX_RATE_AGE: 86400n, MAX_PRICE: 100_000000n, MAX_MARKUP_BPS: 10_000n, UNIT: 10n ** 9n, MAX_GAS_PRICE: 500n * 10n ** 9n, MAX_PER_TX: 10n ** 17n, MAX_DAILY_BUDGET: 100n * 10n ** 18n,
    MAX_VALIDATORS: 32n, MIN_CHALLENGE_PERIOD: 600n, MAX_CHALLENGE_PERIOD: 604800n, MAX_GAS_OVERHEAD: 150_000n },
  pool: { redeemFeeBps: 30n, mintLimit: 1_000_000_000000n, redeemLimit: 1_000_000_000000n, mintAvailable: 500_000_000000n, redeemAvailable: 500_000_000000n, reserves: 1_000_000000n },
  tank: { balance: 2n * 10n ** 18n, limits: { maxGasPrice: 30n * 10n ** 9n, maxPerTx: 10n ** 16n, dailyBudget: 5n * 10n ** 17n, dailyFreeBudget: 2n * 10n ** 17n }, left: { total: 5n * 10n ** 17n, free: 2n * 10n ** 17n } },
  oracle: { rate: 300_000000n, rateUpdatedAt: NOW - 7200n, markupBps: 1000n, prices: Array.from({ length: 7 }, () => ({ price: 100000n, free: true })) },
  policy: { minInterval: 1n, tiers: Array.from({ length: 4 }, (_, i) => ({ freePerDay: 3 + i, actionsPerDay: 200, discountBps: i * 1000 })) },
  results: { epoch: 1n, threshold: 2n, challengePeriod: 3600n }, overheads: { base: 60000, paid: 30000, session: 15000 }, validators: null,
  paused: Object.fromEntries(['ReservePool', 'AccountPolicy', 'GasTank', 'ResultOracle', 'PrizePool', 'PetGateway'].map((n) => [n, false])),
});
