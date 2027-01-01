// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IAccessManager} from "@openzeppelin/contracts/access/manager/IAccessManager.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {PausableModule, Module} from "./Module.sol";
import {Roles} from "./lib/Roles.sol";
import "./interfaces/Intents.sol";
import {IPbUSD} from "./interfaces/IPbUSD.sol";
import {IReservePool} from "./interfaces/IReservePool.sol";
import {IIntentVerifier} from "./interfaces/IIntentVerifier.sol";
import {IDelegationRegistry} from "./interfaces/IDelegationRegistry.sol";
import {IAccountPolicy} from "./interfaces/IAccountPolicy.sol";
import {IFeeOracle} from "./interfaces/IFeeOracle.sol";
import {IGasTank} from "./interfaces/IGasTank.sol";
import {IActionLedger} from "./interfaces/IActionLedger.sol";
import {IPrizePool} from "./interfaces/IPrizePool.sol";
import {IPetGateway} from "./interfaces/IPetGateway.sol";

/// @title Entry point: turns one signed intent into one atomic run over the modules
/// @notice Keeps no funds. Users approve this contract, so it only ever moves the tokens of an account whose signature
///         was verified in the same call, and it offers no arbitrary external calls.
contract PetGateway is PausableModule, ReentrancyGuardTransient, IPetGateway {
    using SafeERC20 for IPbUSD;

    struct Modules {
        IPbUSD pbUSD;
        IReservePool pool;
        address treasury;
        IIntentVerifier verifier;
        IDelegationRegistry delegations;
        IAccountPolicy policy;
        IFeeOracle feeOracle;
        IGasTank tank;
        IActionLedger ledger;
        IPrizePool prizePool;
    }

    /// @dev What _settle needs to know about the intent being run.
    struct Ctx {
        uint256 gasStart;
        bool relayed;
        bool canSubsidise; // the tank's free budget has room
        uint256 refund; // storage refund that gasleft() cannot show
        address user;
        address signer;
        uint8 op;
        uint256 nonce;
        uint256 maxFee;
        bool free;
        uint256 discountBps;
    }

    uint32 public constant MAX_GAS_OVERHEAD = 150_000;

    IPbUSD public immutable pbUSD;
    IReservePool public immutable pool;
    address public immutable treasury;
    IIntentVerifier public immutable verifier;
    IDelegationRegistry public immutable delegations;
    IAccountPolicy public immutable policy;
    IFeeOracle public immutable feeOracle;
    IGasTank public immutable tank;
    IActionLedger public immutable ledger;
    IPrizePool public immutable prizePool;

    /// @dev base: gas outside the measured part of every call, apart from calldata; it decides the reimbursement.
    ///      paid, session: allowance for the steps after the fee is fixed; they only affect what the user pays.
    ///      uint24, so that all three share a slot with the authority and the pause flag.
    uint24 private _baseGas;
    uint24 private _paidGas;
    uint24 private _sessionGas;

    constructor(address manager, Modules memory m, uint32 baseGas, uint32 paidGas, uint32 sessionGas) Module(manager) {
        pbUSD = m.pbUSD;
        pool = m.pool;
        treasury = m.treasury;
        verifier = m.verifier;
        delegations = m.delegations;
        policy = m.policy;
        feeOracle = m.feeOracle;
        tank = m.tank;
        ledger = m.ledger;
        prizePool = m.prizePool;
        _setGasOverheads(baseGas, paidGas, sessionGas);
    }

    function executeAction(Action calldata a, bytes calldata sig, Permit calldata permit)
        external
        nonReentrant
        whenNotPaused
    {
        Ctx memory c = _begin(a.user, a.kind, a.nonce, a.maxFee);
        if (a.kind >= KIND_COUNT) revert UnknownKind(a.kind);
        c.signer = verifier.verifyAction(a, sig);
        // Whether this key may sign for the user is decided in _settle, by DelegationRegistry.spend.
        if (c.signer != a.user) policy.requireAllowed(c.signer, a.user);
        _meter(c);
        ledger.record(a.user, c.signer, a.kind, a.ref, a.nonce);
        if (!c.free) _tryPermit(a.user, permit);
        _settle(c, 0);
    }

    function executeTransfer(Transfer calldata t, bytes calldata sig, Permit calldata permit)
        external
        nonReentrant
        whenNotPaused
    {
        Ctx memory c = _begin(t.user, OP_TRANSFER, t.nonce, t.maxFee);
        verifier.verifyTransfer(t, sig);
        _tryPermit(t.user, permit);
        _pull(t.user, t.to, t.amount);
        _settle(c, 0);
    }

    function executeRedeem(Redeem calldata r, bytes calldata sig, Permit calldata permit)
        external
        nonReentrant
        whenNotPaused
    {
        Ctx memory c = _begin(r.user, OP_REDEEM, r.nonce, r.maxFee);
        verifier.verifyRedeem(r, sig);
        _tryPermit(r.user, permit);
        uint256 redeemFee = pool.redeemFee(r.amount);
        c.refund = _roundTripRefund(address(this));
        _pull(r.user, address(this), r.amount);
        pool.redeem(r.amount, r.to, 0); // the user's protection is maxFee, which also covers redeemFee
        _settle(c, redeemFee);
    }

    function executeClaim(Claim calldata c_, bytes32[] calldata proof, bytes calldata sig, Permit calldata permit)
        external
        nonReentrant
        whenNotPaused
    {
        Ctx memory c = _begin(c_.user, OP_CLAIM, c_.nonce, 0);
        c.free = true; // naturally limited: each leaf can be claimed once
        verifier.verifyClaim(c_, sig);
        if (c_.to != c_.user) c.refund = _roundTripRefund(c_.user);
        prizePool.claim(c_.round, c_.user, c_.amount, proof);
        if (c_.to != c_.user) {
            _tryPermit(c_.user, permit);
            _pull(c_.user, c_.to, c_.amount);
        }
        _settle(c, 0);
    }

    function executeDelegate(Delegate calldata d, bytes calldata sig, Permit calldata permit)
        external
        nonReentrant
        whenNotPaused
    {
        Ctx memory c = _begin(d.user, OP_DELEGATE, d.nonce, d.maxFee);
        verifier.verifyDelegate(d, sig);
        // Revoking (kinds = 0) must work even for a blacklisted key.
        if (d.kinds != 0) policy.requireAllowed(d.key, d.user);
        _meter(c);
        delegations.setSessionBySig(d, sig);
        if (!c.free) _tryPermit(d.user, permit);
        _settle(c, 0);
    }

    function setGasOverheads(uint32 newBase, uint32 newPaid, uint32 newSession) external restricted {
        _setGasOverheads(newBase, newPaid, newSession);
    }

    function gasOverheads() external view returns (uint32 base, uint32 paid, uint32 session) {
        return (_baseGas, _paidGas, _sessionGas);
    }

    // ---- internals ----

    function _begin(address user, uint8 op, uint256 nonce, uint256 maxFee) private view returns (Ctx memory c) {
        c.gasStart = gasleft();
        (bool isRelayer,) = IAccessManager(authority()).hasRole(Roles.RELAYER, msg.sender);
        if (!isRelayer && msg.sender != user) revert NotAuthorisedSubmitter(msg.sender);
        c.relayed = isRelayer;
        if (isRelayer) c.canSubsidise = tank.canSubsidise();
        c.user = user;
        c.signer = user;
        c.op = op;
        c.nonce = nonce;
        c.maxFee = maxFee;
    }

    /// @dev Count the action. The signed maxFee decides how it is paid: 0 means "free or not at all", anything else
    ///      means "charge me" and leaves the free quota alone.
    function _meter(Ctx memory c) private {
        bool wantFree = c.maxFee == 0;
        (c.free, c.discountBps) = policy.consume(c.user, wantFree);
        if (wantFree) {
            (, bool freeEligible) = feeOracle.priceOf(c.op);
            bool budgetOk = !c.relayed || c.canSubsidise;
            if (!c.free || !freeEligible || !budgetOk) revert FreeActionUnavailable(c.user);
        }
    }

    /// @dev Charge the user, then pay the relayer. The fee has to be fixed before it is collected, so it uses an
    ///      estimate that errs upwards. The reimbursement is measured after everything else has happened.
    function _settle(Ctx memory c, uint256 otherFees) private {
        uint256 fee = 0;
        uint256 gasCost = 0;
        bool subsidised = c.free && c.relayed;
        uint256 fixedGas = c.relayed ? _baseGas + _calldataGas() : 0;

        if (!c.free) {
            if (c.relayed) {
                uint256 estimate = fixedGas + c.gasStart - gasleft() + _paidGas;
                if (c.signer != c.user) estimate += _sessionGas;
                gasCost = tank.costOf(estimate);
            }
            (fee, subsidised) = feeOracle.quote(c.op, gasCost, c.discountBps, c.canSubsidise);
            if (fee + otherFees > c.maxFee) revert FeeAboveMax(fee + otherFees, c.maxFee);
        }

        if (c.signer != c.user) delegations.spend(c.user, c.signer, c.op, fee);
        if (fee != 0) _pull(c.user, treasury, fee);
        if (c.relayed) {
            uint256 gasUsed = fixedGas + c.gasStart - gasleft() - c.refund;
            gasCost = tank.reimburse(payable(msg.sender), gasUsed, subsidised);
        }
        emit Settled(c.user, msg.sender, c.op, c.nonce, fee, gasCost, subsidised);
    }

    /// @dev Exact price of this call's calldata: 4 gas per byte plus 12 per non-zero byte. Counting instead of
    ///      assuming means that padding the calldata earns a relayer nothing.
    function _calldataGas() private pure returns (uint256 gasCost) {
        assembly ("memory-safe") {
            let ones := 0x0101010101010101010101010101010101010101010101010101010101010101
            let size := calldatasize()
            let nonZero := 0
            for { let i := 0 } lt(i, size) { i := add(i, 32) } {
                let word := calldataload(i)
                // fold every byte into its lowest bit, then add up the 32 bits
                word := or(word, shr(4, word))
                word := or(word, shr(2, word))
                word := or(word, shr(1, word))
                nonZero := add(nonZero, shr(248, mul(and(word, ones), ones)))
            }
            gasCost := add(mul(size, 4), mul(nonZero, 12))
        }
    }

    /// @dev Refund (EIP-3529) for a pbUSD balance that goes up and back to its old value within this call.
    function _roundTripRefund(address account) private view returns (uint256) {
        return pbUSD.balanceOf(account) == 0 ? 19_900 : 2_800;
    }

    /// @dev Anyone can submit a permit they see in the mempool. Its failure must not matter if the allowance is there.
    function _tryPermit(address owner, Permit calldata p) private {
        if (p.deadline == 0) return;
        try pbUSD.permit(owner, address(this), p.value, p.deadline, p.v, p.r, p.s) {} catch {}
    }

    /// @dev `from` is always the user of an intent whose signature was verified in this call.
    function _pull(address from, address to, uint256 amount) private {
        uint256 allowance = pbUSD.allowance(from, address(this));
        if (allowance < amount) revert InsufficientAllowance(allowance, amount);
        pbUSD.safeTransferFrom(from, to, amount);
    }

    function _setGasOverheads(uint32 newBase, uint32 newPaid, uint32 newSession) private {
        if (newBase > MAX_GAS_OVERHEAD || newPaid > MAX_GAS_OVERHEAD || newSession > MAX_GAS_OVERHEAD) {
            revert GasOverheadOutOfBounds();
        }
        emit ParameterChanged("baseGas", _baseGas, newBase, msg.sender);
        emit ParameterChanged("paidGas", _paidGas, newPaid, msg.sender);
        emit ParameterChanged("sessionGas", _sessionGas, newSession, msg.sender);
        (_baseGas, _paidGas, _sessionGas) = (uint24(newBase), uint24(newPaid), uint24(newSession));
    }
}
