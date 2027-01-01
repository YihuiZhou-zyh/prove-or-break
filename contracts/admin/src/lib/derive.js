// Lists rebuilt from events, then confirmed with live reads: an event only says where to look.
import { ROLE } from './contracts.js';
import { buildQueue } from './queue.js';

const uniq = (list) => [...new Map(list.map((a) => [a.toLowerCase(), a])).values()];

export async function deriveAll(chain, logs, state) {
  const read = chain.reader({ blockNumber: state.head.number });
  const now = state.head.timestamp;
  const pick = (...names) => logs.filter((l) => names.includes(l.eventName));

  const pairs = [...new Map(pick('RoleGranted').map((l) => [`${l.args.roleId}:${l.args.account}`, [Number(l.args.roleId), l.args.account]])).values()];
  const blocked = uniq(pick('Blacklisted').map((l) => l.args.account));
  const guarded = uniq(pick('Protected').map((l) => l.args.account));
  const vips = uniq(pick('VipSet').map((l) => l.args.account));
  const rounds = [...new Set(pick('ResultSubmitted', 'PrizeFunded').map((l) => l.args.round))].sort((a, b) => (a < b ? 1 : -1));
  const ops = [...new Set(pick('OperationScheduled').map((l) => l.args.operationId))];
  const lastSet = pick('ValidatorsSet').at(-1);

  const [access, isBlocked, vipNow, roundNow, live] = await Promise.all([
    Promise.all(pairs.map(([role, account]) => read('PetAccessManager', 'getAccess', [BigInt(role), account]))),
    Promise.all(blocked.map((a) => read('AccountPolicy', 'isBlacklisted', [a]))),
    Promise.all(vips.map((a) => read('AccountPolicy', 'vipOf', [a]))),
    Promise.all(rounds.map((r) => Promise.all([read('ResultOracle', 'resultOf', [r]), read('PrizePool', 'funded', [r]), read('PrizePool', 'claimed', [r])]))),
    Promise.all(ops.map((id) => Promise.all([read('PetAccessManager', 'getSchedule', [id]), read('PetAccessManager', 'getNonce', [id])]))),
  ]);

  const holders = pairs.map(([role, account], i) => {
    const [since, delay, pendingDelay, effect] = access[i].map(BigInt);
    return { role, account, since, delay, pendingDelay, effect };
  }).filter((h) => h.since !== 0n);
  const lastOf = (names, account) => pick(...names).filter((l) => l.args.account === account).at(-1);

  return {
    holders,
    relayers: await Promise.all(holders.filter((h) => h.role === ROLE.RELAYER).map(async (h) => ({ account: h.account, balance: await chain.client.getBalance({ address: h.account, blockNumber: state.head.number }) }))),
    blacklist: blocked.filter((_, i) => isBlocked[i]).map((account) => ({ account, log: lastOf(['Blacklisted'], account) })),
    guarded,
    vips: vips.map((account, i) => ({ account, tier: vipNow[i][0], expiry: BigInt(vipNow[i][1]) })).filter((v) => v.tier !== 0),
    validators: lastSet && lastSet.args.epoch === state.results.epoch ? [...lastSet.args.validators] : null,
    rounds: rounds.map((round, i) => {
      const [result, funded, claimed] = roundNow[i];
      const vetoes = pick('ResultVetoed').filter((l) => l.args.round === round);
      const finalAt = BigInt(result.finalAt);
      return { round, root: result.root, total: result.total, finalAt, funded, claimed, vetoes,
        status: finalAt === 0n ? (vetoes.length ? 'vetoed' : 'none') : now < finalAt ? 'challenge' : 'final' };
    }),
    queue: buildQueue(logs, new Map(ops.map((id, i) => [id, { when: BigInt(live[i][0]), nonce: Number(live[i][1]) }])), now, state.consts.expiration),
  };
}
