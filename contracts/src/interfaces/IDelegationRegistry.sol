// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Delegate} from "./Intents.sol";

interface IDelegationRegistry {
    struct Session {
        uint128 remaining;
        uint64 expiry;
        uint8 kinds;
    }

    event SessionSet(address indexed user, address indexed key, uint256 kinds, uint256 spendLimit, uint256 expiry);
    event SessionRevoked(address indexed user, address indexed key);
    event SessionSpent(address indexed user, address indexed key, uint8 kind, uint256 amount, uint256 remaining);

    error BadSession();
    error StaleGrant(address user, uint256 nonce);
    error InvalidGrantSignature(address user, address recovered);
    error SessionNotActive(address user, address key);
    error SessionKindNotAllowed(address user, address key, uint8 kind);
    error SessionLimitExceeded(address user, address key, uint256 remaining, uint256 amount);

    /// @notice Grant or replace a session key for the caller.
    function setSession(address key, uint256 kinds, uint256 spendLimit, uint256 expiry) external;
    /// @notice Revoke one of the caller's session keys, effective immediately.
    function revokeSession(address key) external;
    /// @notice Apply a signed grant. The registry checks the user's signature itself.
    function setSessionBySig(Delegate calldata d, bytes calldata sig) external;
    /// @notice Check a session key and deduct `amount` from its allowance.
    function spend(address user, address key, uint8 kind, uint256 amount) external;

    function session(address user, address key) external view returns (Session memory);
}
