// Every failure as a sentence that says what happened and what to do next.
import { decodeErrorResult } from 'viem';
import { ALL_ERRORS } from './contracts.js';
import { OPS, TIERS, roleLabel } from './types.js';
import { bytes32Text, formatDecimal, formatDuration, formatTime, shortAddress as a } from './units.js';

const usd = (v) => `${formatDecimal(v, 6)} pbUSD`;
const tao = (v) => `${formatDecimal(v, 18, { max: 9 })} TAO`;

export const PARAMETERS = {
  redeemFeeBps: ['赎回手续费', 'percent'], mintLimit: ['铸造限额', 'pbusd'], redeemLimit: ['赎回限额', 'pbusd'],
  markupBps: ['加价比例', 'percent'], price: ['动作价格', 'pbusd'], minInterval: ['最短间隔', 'duration'],
  freePerDay: ['每日免费次数', 'count'], actionsPerDay: ['每日动作上限', 'count'], discountBps: ['费用折扣', 'percent'],
  maxGasPrice: ['gas 单价上限', 'gwei'], maxPerTx: ['单笔报销上限', 'tao'], dailyBudget: ['每日总预算', 'tao'], dailyFreeBudget: ['每日免费预算', 'tao'],
  challengePeriod: ['挑战期', 'duration'], baseGas: ['基础 gas 开销', 'gas'], paidGas: ['收费 gas 开销', 'gas'], sessionGas: ['会话密钥 gas 开销', 'gas'],
};
const param = (name) => { const k = bytes32Text(name); return PARAMETERS[k]?.[0] ?? k; };

export const ERROR_TEXT = {
  AccessManagerAlreadyScheduled: () => '同样的操作已经在队列里了，不能重复排队。',
  AccessManagerBadConfirmation: () => '确认地址和当前账户不一致。',
  AccessManagerExpired: () => '这条排队操作已过期，需要重新排队。',
  AccessManagerInvalidInitialAdmin: () => '初始管理员地址无效。',
  AccessManagerLockedRole: (r) => `${roleLabel(r)} 是内置角色，不能这样修改。`,
  AccessManagerNotReady: () => '还没到可执行时间，请等倒计时结束。',
  AccessManagerNotScheduled: () => '链上没有这条排队记录，可能已执行或已取消；带延时的操作要先排队。',
  AccessManagerUnauthorizedAccount: (who, r) => `账户 ${a(who)} 没有所需的角色：${roleLabel(r)}。`,
  AccessManagerUnauthorizedCall: (who) => `账户 ${a(who)} 无权安排这个操作。`,
  AccessManagerUnauthorizedCancel: (who) => `账户 ${a(who)} 不能取消这条操作；只有发起人、总管理员或守护者可以。`,
  AccessManagerUnauthorizedConsume: () => '目标合约不能消费这条排队记录。',
  AccessManagedInvalidAuthority: () => '新的权限合约地址上没有代码。',
  AccessManagedRequiredDelay: (_, d) => `这个操作要先排队 ${formatDuration(d)}。`,
  AccessManagedUnauthorized: (who) => `账户 ${a(who)} 没有调用这个功能的角色，链上已拒绝。`,
  AddressEmptyCode: (t) => `地址 ${a(t)} 上没有合约代码。`,
  DelayTooShort: (r, _, min) => `${roleLabel(r)} 的执行延时不能短于 ${formatDuration(min)}。`,
  FailedCall: () => '合约内部的一次调用失败，对方没有给出原因。',
  GuardianCannotBlockOwnRemoval: () => '守护者不能取消针对守护者角色的撤销操作。',
  GuardianIsFixed: () => '守护者的取消权写死在合约里，不能改。',
  InsufficientBalance: (have, need) => `合约余额不足：现有 ${tao(have)}，需要 ${tao(need)}。`,
  LastAdmin: () => '这是最后一位总管理员，撤销后没人能管理系统，合约拒绝。',
  MulticallDisabled: () => '权限合约关闭了批量调用。',
  ReservedAddress: (x) => `地址 ${x} 是零地址或系统预留地址，不能使用。`,
  SafeCastOverflowedUintDowncast: () => '数值超出合约能保存的范围。',
  ERC20InsufficientAllowance: (_, have, need) => `授权额度不足：已授权 ${usd(have)}，需要 ${usd(need)}。请先授权。`,
  ERC20InsufficientBalance: (who, have, need) => `${a(who)} 余额不足：现有 ${usd(have)}，需要 ${usd(need)}。`,
  ERC20InvalidApprover: () => '授权人地址无效。',
  ERC20InvalidReceiver: () => '收款地址无效。',
  ERC20InvalidSender: () => '付款地址无效。',
  ERC20InvalidSpender: () => '被授权地址无效。',
  ERC2612ExpiredSignature: () => 'permit 签名已过期。',
  ERC2612InvalidSigner: () => 'permit 签名人不对。',
  ERC5267ExtensionsNotSupported: () => '签名域带有不支持的扩展。',
  ECDSAInvalidSignature: () => '签名无效。',
  ECDSAInvalidSignatureLength: () => '签名长度不对。',
  ECDSAInvalidSignatureS: () => '签名格式不规范，合约拒绝。',
  InvalidAccountNonce: () => 'permit 的 nonce 不对。',
  InvalidShortString: () => '合约内部字符串无效。',
  StringTooLong: () => '字符串过长。',
  NotATestChain: (c) => `测试代币不能用在链 ${c} 上。`,
  OnlyMinter: () => '只有部署者能铸造测试代币。',
  OnlyReservePool: () => '只有储备池能铸造和销毁 pbUSD。',
  BadReserveDecimals: () => '储备代币的小数位数不是 6。',
  EnforcedPause: () => '这个模块已暂停。',
  ExpectedPause: () => '这个模块没有暂停，不需要解除。',
  NotALowering: () => '“调低限额”里有一项比现在高。调高请用“调高限额”。',
  NotARaise: () => '“调高限额”里有一项比现在低。调低请用“调低限额”。',
  ParameterOutOfBounds: (n) => `${param(n)} 超出合约写死的上下限。`,
  RedeemTooSmall: () => '赎回金额太小，全被手续费吃掉了。',
  ReentrancyGuardReentrantCall: () => '检测到重入调用，已拒绝。',
  ReserveShortfall: (r, s) => `储备不足：储备 ${usd(r)}，流通量 ${usd(s)}。`,
  RollingLimitExceeded: (left, need) => `超过 24 小时滚动限额：现在还能用 ${usd(left)}，需要 ${usd(need)}。`,
  SafeERC20FailedOperation: (t) => `代币 ${a(t)} 转账失败。`,
  SlippageExceeded: () => '到手金额低于设定的最小值。',
  UnsupportedReserveToken: () => '储备代币实际到账和转出数量不一致，已拒绝。',
  ZeroAddress: () => '地址不能为零地址。',
  ZeroAmount: () => '金额不能为零。',
  IntentExpired: () => '用户签名已过期。',
  InvalidNonce: (_, want, got) => `签名序号不对：应为 ${want}，给的是 ${got}。`,
  InvalidSigner: () => '签名人和用户不一致。',
  NonceJumpTooLarge: () => '一次作废的序号太多。',
  BadSession: () => '会话密钥的参数无效。',
  InvalidGrantSignature: () => '会话密钥的授权签名无效。',
  SessionKindNotAllowed: () => '会话密钥没有这类动作的权限。',
  SessionLimitExceeded: () => '会话密钥的额度用完了。',
  SessionNotActive: () => '会话密钥未启用、已过期或已撤销。',
  StaleGrant: () => '会话密钥的授权已作废。',
  AccountBlocked: (x) => `地址 ${a(x)} 在黑名单里，操作被拒绝。`,
  BadExpiry: () => 'VIP 到期时间必须晚于现在；移出 VIP 时到期时间必须为 0。',
  BadTier: (t) => `没有等级 ${t}，最高是 ${TIERS.length - 1}。`,
  DailyActionLimit: (u) => `${a(u)} 今天的动作次数已用完。`,
  OrdinaryActionsPaused: () => '普通用户的动作已暂停，只有 VIP 可以继续。',
  ProtectedAccount: (x) => `${a(x)} 是系统合约或总管理员，不能拉黑。`,
  ReasonRequired: () => '必须写明原因。',
  TooFrequent: (_, at) => `操作太频繁，${formatTime(at)} 之后再试。`,
  RateJump: (o, n) => `汇率一次最多变动 10%：现在 ${formatDecimal(o, 6)}，新值 ${formatDecimal(n, 6)}。`,
  RateOutOfBounds: () => '汇率超出合约写死的上下限。',
  RateStale: (at) => `汇率已过期，上次更新是 ${formatTime(at)}。请先更新汇率。`,
  RateTooSoon: (at) => `两次更新汇率至少隔 1 小时，${formatTime(at)} 之后再试。`,
  UnknownOp: (o) => `没有编号为 ${o} 的动作（共 ${OPS.length} 种）。`,
  DailyBudgetExceeded: (left, need) => `超过今日报销预算：还剩 ${tao(left)}，需要 ${tao(need)}。`,
  FreeBudgetExceeded: (left, need) => `超过今日免费预算：还剩 ${tao(left)}，需要 ${tao(need)}。`,
  NotRelayer: (x) => `${a(x)} 不是登记的中继。`,
  UnknownKind: (k) => `没有编号为 ${k} 的动作类型。`,
  BadResult: () => '比赛结果的内容无效。',
  BadValidatorSet: () => '验证者集合无效：地址不能重复，门槛至少为 2 且必须超过半数。',
  NotAValidator: (x) => `${a(x)} 不是当前的验证者。`,
  NotEnoughSignatures: (got, need) => `签名不够：有 ${got} 个，需要 ${need} 个。`,
  NothingToVeto: (r) => `第 ${r} 轮没有处在挑战期内的结果，不能否决。`,
  ResultExists: (r) => `第 ${r} 轮已有结果。`,
  ResultNotFinal: (r) => `第 ${r} 轮的结果还没有最终确定。`,
  ResultWasVetoed: (r) => `第 ${r} 轮的这个结果已被否决，不能再提交。`,
  SignersNotAscending: () => '签名没有按地址从小到大排列，或有重复。',
  AlreadyClaimed: (r) => `第 ${r} 轮的这笔奖金已经领过。`,
  InvalidProof: () => '领奖证明无效。',
  RoundTotalExceeded: (r) => `超过第 ${r} 轮的奖金总额。`,
  RoundUnderfunded: (r, f, t) => `第 ${r} 轮奖金没有注足：已注入 ${usd(f)}，需要 ${usd(t)}。`,
  FreeActionUnavailable: (user) => `${a(user)} 现在不能免费做这个动作：免费次数或今日免费预算已用完，或者这个动作不支持免费。`,
  FeeAboveMax: (fee, max) => `费用 ${usd(fee)} 高于用户签名允许的 ${usd(max)}。`,
  GasOverheadOutOfBounds: () => 'gas 开销超出合约上限。',
  InsufficientAllowance: (have, need) => `给网关的授权不足：已授权 ${usd(have)}，需要 ${usd(need)}。`,
  NotAuthorisedSubmitter: (x) => `${a(x)} 不是登记的中继，也不是用户本人。`,
};

const PANIC = { 1n: '断言失败', 17n: '数值溢出', 18n: '除以零', 50n: '数组越界' };

/** Revert data -> { name, text }. Never throws. */
export function decodeRevert(data) {
  if (!data || data === '0x') return { name: null, text: '合约拒绝了这次调用，没有给出原因。' };
  try {
    const { errorName, args = [] } = decodeErrorResult({ abi: ALL_ERRORS, data });
    if (errorName === 'Error') return { name: 'Error', text: `合约拒绝：${args[0]}` };
    if (errorName === 'Panic') return { name: 'Panic', text: `合约内部错误：${PANIC[args[0]] ?? `代码 ${args[0]}`}。` };
    return { name: errorName, text: ERROR_TEXT[errorName]?.(...args) ?? `合约拒绝：${errorName}` };
  } catch {
    return { name: null, text: `合约拒绝，错误代码 ${data.slice(0, 10)} 无法识别。` };
  }
}

const chain = (err) => { const out = []; for (let e = err; e && out.length < 12; e = e.cause) out.push(e); return out; };

/** The raw revert bytes anywhere in a viem or wallet error, or null. */
export function revertData(err) {
  for (const e of chain(err)) {
    for (const d of [e.data, e.data?.data, e.data?.originalError?.data, e.error?.data]) {
      if (typeof d === 'string' && /^0x([0-9a-f]{2}){4,}$/i.test(d)) return d;
    }
  }
  return null;
}
export const isRevert = (err) => revertData(err) !== null
  || chain(err).some((e) => e.code === 3 || /execution reverted|vm exception.*revert/i.test(`${e.details ?? ''} ${e.message ?? ''}`));
export const isUserRejection = (err) => chain(err).some((e) => e.code === 4001 || e.code === 'ACTION_REJECTED'
  || /user (rejected|denied)|rejected the request/i.test(e.message ?? ''));

/** Any thrown value -> { kind: rejected | reverted | funds | network, text }. */
export function explain(err) {
  if (isUserRejection(err)) return { kind: 'rejected', text: '你在钱包里拒绝了这笔交易，链上没有任何变化。' };
  const data = revertData(err);
  if (data || isRevert(err)) return { kind: 'reverted', ...decodeRevert(data) };
  const text = chain(err).map((e) => `${e.shortMessage ?? ''} ${e.details ?? ''} ${e.message ?? ''}`).join(' ');
  if (/insufficient funds|gas required exceeds allowance|balance.?(too )?low/i.test(text)) return { kind: 'funds', text: '账户里的 TAO 不够付网络费。' };
  if (/nonce too low|already known|replacement transaction underpriced/i.test(text)) return { kind: 'network', text: '钱包里有一笔交易还没完成，等它完成后再试。' };
  const first = err?.shortMessage ?? err?.message ?? String(err);
  return { kind: 'network', text: `没能完成：${String(first).split('\n')[0].slice(0, 200)}` };
}
