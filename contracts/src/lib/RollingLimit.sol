// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @notice Limits a flow to at most `limit` in ANY 24-hour window.
/// @dev Leaky bucket with capacity limit/2 that refills limit/2 per day, so a window can never see more than
///      capacity + one day of refill = limit. The price of the strict bound: at most limit/2 at once.
library RollingLimit {
    struct State {
        uint192 used;
        uint64 updatedAt;
    }

    error RollingLimitExceeded(uint256 available, uint256 needed);

    function available(State storage s, uint256 limit) internal view returns (uint256) {
        uint256 capacity = limit / 2;
        uint256 used = _usedNow(s, capacity);
        return used >= capacity ? 0 : capacity - used;
    }

    function consume(State storage s, uint256 limit, uint256 amount) internal {
        uint256 left = available(s, limit);
        if (amount > left) revert RollingLimitExceeded(left, amount);
        // Fits: used + amount <= limit / 2, and limits are bounded far below 2^192.
        s.used = uint192(_usedNow(s, limit / 2) + amount);
        s.updatedAt = uint64(block.timestamp);
    }

    /// @dev Call before changing the limit, so the past decays at the old speed.
    function sync(State storage s, uint256 oldLimit) internal {
        s.used = uint192(_usedNow(s, oldLimit / 2));
        s.updatedAt = uint64(block.timestamp);
    }

    function _usedNow(State storage s, uint256 refillPerDay) private view returns (uint256) {
        uint256 decay = (refillPerDay * (block.timestamp - s.updatedAt)) / 1 days;
        return decay >= s.used ? 0 : s.used - decay;
    }
}
