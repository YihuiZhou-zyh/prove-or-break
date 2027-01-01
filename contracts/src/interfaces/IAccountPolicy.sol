// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IAccountPolicy {
    struct Tier {
        uint32 freePerDay;
        uint32 actionsPerDay;
        uint16 discountBps;
    }

    event Blacklisted(address indexed account, bytes32 indexed reason, address indexed by);
    event Unblacklisted(address indexed account, bytes32 indexed reason, address indexed by);
    event Protected(address indexed account, address indexed by);
    event VipSet(
        address indexed account, uint8 oldTier, uint64 oldExpiry, uint8 newTier, uint64 newExpiry, address indexed by
    );
    event TierSet(uint8 indexed tier, Tier oldTier, Tier newTier, address indexed by);

    error AccountBlocked(address account);
    error ReasonRequired();
    error ProtectedAccount(address account);
    error BadTier(uint8 tier);
    error BadExpiry(uint64 expiry);
    error OrdinaryActionsPaused();
    error DailyActionLimit(address user);
    error TooFrequent(address user, uint256 retryAt);

    function blacklist(address account, bytes32 reason) external;
    function unblacklist(address account, bytes32 reason) external;
    /// @notice Permanently exempt a system contract from blacklisting.
    function protect(address[] calldata accounts) external;
    /// @notice Set a VIP tier (0 removes). `expiry` = type(uint64).max means no expiry.
    function setVip(address account, uint8 tier, uint64 expiry) external;
    function setTier(uint8 tier, Tier calldata config) external;
    function setMinInterval(uint256 newMinInterval) external;
    /// @notice Count one action of `user` and say whether it is free and what discount applies.
    function consume(address user, bool wantFree) external returns (bool free, uint256 discountBps);

    function isBlacklisted(address account) external view returns (bool);
    /// @notice Revert if either account is blacklisted.
    function requireAllowed(address a, address b) external view;
    function tierOf(address account) external view returns (uint8);
    function tierConfig(uint8 tier) external view returns (Tier memory);
    /// @notice Actions and free actions `user` has left today.
    function remainingToday(address user) external view returns (uint256 actionsLeft, uint256 freeLeft);
}
