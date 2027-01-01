// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @notice Role ids used in PetAccessManager.
library Roles {
    uint64 internal constant ADMIN = 0; // AccessManager.ADMIN_ROLE
    uint64 internal constant GUARDIAN = 1;
    uint64 internal constant PRICING = 2;
    uint64 internal constant RATE = 3;
    uint64 internal constant TANK = 4;
    uint64 internal constant TREASURY = 5;
    uint64 internal constant LIMITS_RAISE = 6;
    uint64 internal constant LIMITS_LOWER = 7;
    uint64 internal constant COMPLIANCE = 8;
    uint64 internal constant VIP_MANAGER = 9;
    uint64 internal constant RESULT_ADMIN = 10;
    uint64 internal constant RESULT_VETO = 11;
    uint64 internal constant RELAYER = 12;
    /// @dev Held by the PetGateway contract only.
    uint64 internal constant GATEWAY = 13;

    /// @dev Roles whose members must always have an execution delay.
    function isDelayed(uint64 role) internal pure returns (bool) {
        return role == ADMIN || role == PRICING || role == TANK || role == TREASURY || role == LIMITS_RAISE
            || role == RESULT_ADMIN;
    }
}
