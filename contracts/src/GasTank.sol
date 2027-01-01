// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IAccessManager} from "@openzeppelin/contracts/access/manager/IAccessManager.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {Address} from "@openzeppelin/contracts/utils/Address.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {PausableModule, Module} from "./Module.sol";
import {Roles} from "./lib/Roles.sol";
import {IGasTank} from "./interfaces/IGasTank.sol";

/// @title Holds TAO and pays relayers back for gas
/// @notice Does not trust the gateway: it applies its own gas-price, per-transaction and daily caps and pays registered
///         relayers only. A malicious gateway together with a malicious relayer can take one daily budget per UTC day.
contract GasTank is PausableModule, ReentrancyGuardTransient, IGasTank {
    /// @dev Subtensor balances have 9 decimals: anything below 1e9 wei is cut off when TAO moves.
    uint256 public constant UNIT = 1e9;
    uint256 public constant MAX_GAS_PRICE = 500 gwei;
    uint256 public constant MAX_PER_TX = 0.1 ether;
    uint256 public constant MAX_DAILY_BUDGET = 100 ether;

    struct Spent {
        uint32 day;
        uint112 total;
        uint112 free;
    }

    /// @dev Same as Limits, but in one slot. _setLimits checks that every value is far below these sizes.
    struct PackedLimits {
        uint48 maxGasPrice;
        uint64 maxPerTx;
        uint72 dailyBudget;
        uint72 dailyFreeBudget;
    }

    PackedLimits private _limits;
    Spent private _spent;

    constructor(address manager, Limits memory limits_) Module(manager) {
        _setLimits(limits_);
    }

    receive() external payable {
        emit Funded(msg.sender, msg.value);
    }

    function reimburse(address payable relayer, uint256 gasUsed, bool subsidised)
        external
        restricted
        whenNotPaused
        nonReentrant
        returns (uint256 paid)
    {
        (bool isRelayer,) = IAccessManager(authority()).hasRole(Roles.RELAYER, relayer);
        if (!isRelayer) revert NotRelayer(relayer);

        PackedLimits memory l = _limits;
        paid = _cost(gasUsed, l);
        Spent memory s = _spentToday();
        uint256 left = _left(l.dailyBudget, s.total);
        if (paid > left) revert DailyBudgetExceeded(left, paid);
        // Casts are safe: paid <= MAX_PER_TX and the totals stay below MAX_DAILY_BUDGET + MAX_PER_TX.
        s.total += uint112(paid);
        if (subsidised) {
            left = _left(l.dailyFreeBudget, s.free);
            if (paid > left) revert FreeBudgetExceeded(left, paid);
            s.free += uint112(paid);
        }
        _spent = s;
        emit Reimbursed(relayer, gasUsed, paid, subsidised);
        Address.sendValue(relayer, paid);
    }

    function setLimits(Limits calldata newLimits) external restricted {
        _setLimits(newLimits);
    }

    function withdraw(uint256 amount) external restricted nonReentrant {
        amount = _toUnits(amount);
        emit Withdrawn(msg.sender, amount, msg.sender);
        Address.sendValue(payable(msg.sender), amount);
    }

    function costOf(uint256 gasUsed) public view returns (uint256) {
        return _cost(gasUsed, _limits);
    }

    function canSubsidise() external view returns (bool) {
        return _spentToday().free + uint256(_limits.maxPerTx) <= _limits.dailyFreeBudget;
    }

    function budgetLeft() external view returns (uint256 total, uint256 free) {
        Spent memory s = _spentToday();
        total = _left(_limits.dailyBudget, s.total);
        free = Math.min(total, _left(_limits.dailyFreeBudget, s.free));
    }

    function limits() public view returns (Limits memory) {
        PackedLimits memory l = _limits;
        return Limits(l.maxGasPrice, l.maxPerTx, l.dailyBudget, l.dailyFreeBudget);
    }

    function _setLimits(Limits memory l) private {
        _requireInRange("maxGasPrice", l.maxGasPrice, 1, MAX_GAS_PRICE);
        _requireInRange("maxPerTx", l.maxPerTx, 1, MAX_PER_TX);
        _requireInRange("dailyBudget", l.dailyBudget, 0, MAX_DAILY_BUDGET);
        _requireInRange("dailyFreeBudget", l.dailyFreeBudget, 0, l.dailyBudget);
        emit LimitsSet(limits(), l, msg.sender);
        _limits = PackedLimits(uint48(l.maxGasPrice), l.maxPerTx, uint72(l.dailyBudget), uint72(l.dailyFreeBudget));
    }

    function _spentToday() private view returns (Spent memory s) {
        s = _spent;
        uint32 today = uint32(block.timestamp / 1 days);
        if (s.day != today) s = Spent(today, 0, 0);
    }

    function _cost(uint256 gasUsed, PackedLimits memory l) private view returns (uint256) {
        uint256 gasPrice = Math.min(tx.gasprice, l.maxGasPrice);
        return _toUnits(Math.min(Math.saturatingMul(gasUsed, gasPrice), l.maxPerTx));
    }

    function _toUnits(uint256 amount) private pure returns (uint256) {
        return amount - (amount % UNIT);
    }

    function _left(uint256 budget, uint256 spent) private pure returns (uint256) {
        return spent >= budget ? 0 : budget - spent;
    }
}
