// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {Module} from "./Module.sol";
import {IFeeOracle} from "./interfaces/IFeeOracle.sol";
import {PRICED_OP_COUNT} from "./interfaces/Intents.sol";

/// @title Prices of operations and the TAO/pbUSD rate
/// @notice The rate is pushed by the RATE role and never read from a DEX. It moves at most 10% per update, at most
///         once per hour, and counts as stale after 24 hours.
contract FeeOracle is Module, IFeeOracle {
    uint256 public constant MIN_RATE = 1e6; // 1 pbUSD per TAO
    uint256 public constant MAX_RATE = 100_000e6;
    uint256 public constant MAX_RATE_CHANGE_BPS = 1_000;
    uint256 public constant MIN_RATE_INTERVAL = 1 hours;
    uint256 public constant MAX_RATE_AGE = 24 hours;
    uint256 public constant MAX_PRICE = 100e6;
    uint256 public constant MAX_MARKUP_BPS = 10_000;

    struct Price {
        uint128 amount;
        bool freeEligible;
    }

    /// @dev Everything a quote needs, in one slot.
    struct State {
        uint128 rate;
        uint64 updatedAt;
        uint64 markupBps;
    }

    State private _state;
    Price[PRICED_OP_COUNT] private _prices;

    constructor(address manager, uint256 rate_, uint256 markupBps_, Price[PRICED_OP_COUNT] memory prices)
        Module(manager)
    {
        if (rate_ < MIN_RATE || rate_ > MAX_RATE) revert RateOutOfBounds(rate_);
        _requireInRange("markupBps", markupBps_, 0, MAX_MARKUP_BPS);
        _state = State(uint128(rate_), uint64(block.timestamp), uint64(markupBps_));
        for (uint8 op = 0; op < PRICED_OP_COUNT; ++op) {
            _setPrice(op, prices[op].amount, prices[op].freeEligible);
        }
    }

    function setRate(uint256 newRate) external restricted {
        uint256 old = _state.rate;
        uint256 nextAllowedAt = _state.updatedAt + MIN_RATE_INTERVAL;
        if (block.timestamp < nextAllowedAt) revert RateTooSoon(nextAllowedAt);
        if (newRate < MIN_RATE || newRate > MAX_RATE) revert RateOutOfBounds(newRate);
        uint256 change = newRate > old ? newRate - old : old - newRate;
        if (change * 10_000 > old * MAX_RATE_CHANGE_BPS) revert RateJump(old, newRate);
        _state.rate = uint128(newRate);
        _state.updatedAt = uint64(block.timestamp);
        emit RateUpdated(old, newRate, msg.sender);
    }

    function setPrice(uint8 op, uint256 newPrice, bool freeEligible) external restricted {
        _setPrice(op, newPrice, freeEligible);
    }

    function setMarkup(uint256 newMarkupBps) external restricted {
        _requireInRange("markupBps", newMarkupBps, 0, MAX_MARKUP_BPS);
        emit ParameterChanged("markupBps", _state.markupBps, newMarkupBps, msg.sender);
        _state.markupBps = uint64(newMarkupBps);
    }

    function quote(uint8 op, uint256 gasCost, uint256 discountBps, bool canSubsidise)
        external
        view
        returns (uint256 fee, bool subsidised)
    {
        (uint256 price,) = priceOf(op);
        uint256 gasFee = 0;
        if (gasCost != 0) {
            State memory st = _state;
            if (block.timestamp > st.updatedAt + MAX_RATE_AGE) revert RateStale(st.updatedAt);
            gasFee = Math.mulDiv(gasCost, uint256(st.rate) * (10_000 + st.markupBps), 1e18 * 10_000, Math.Rounding.Ceil);
        }
        fee = Math.mulDiv(Math.max(price, gasFee), 10_000 - discountBps, 10_000, Math.Rounding.Ceil);
        if (fee < gasFee) {
            // The discount would make the tank pay. Allowed only while the sponsored budget lasts.
            if (canSubsidise) subsidised = true;
            else fee = gasFee;
        }
    }

    function rate() external view returns (uint256) {
        return _state.rate;
    }

    function rateUpdatedAt() external view returns (uint256) {
        return _state.updatedAt;
    }

    function markupBps() external view returns (uint256) {
        return _state.markupBps;
    }

    function priceOf(uint8 op) public view returns (uint256 price, bool freeEligible) {
        if (op >= PRICED_OP_COUNT) revert UnknownOp(op);
        Price memory p = _prices[op];
        return (p.amount, p.freeEligible);
    }

    function _setPrice(uint8 op, uint256 newPrice, bool freeEligible) private {
        (uint256 oldPrice, bool oldFree) = priceOf(op);
        _requireInRange("price", newPrice, 0, MAX_PRICE);
        _prices[op] = Price(uint128(newPrice), freeEligible);
        emit PriceSet(op, oldPrice, newPrice, oldFree, freeEligible, msg.sender);
    }
}
