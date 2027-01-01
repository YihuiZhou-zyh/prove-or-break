// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {Roles} from "./lib/Roles.sol";
import {Reserved} from "./lib/Reserved.sol";

/// @title The only permission table of the system
/// @notice OpenZeppelin AccessManager plus five hard rules:
///         1. sensitive roles can never be granted without an execution delay of at least `minDelay`;
///         2. GUARDIAN can cancel any scheduled operation, including ADMIN's, except its own removal;
///         3. the last admin cannot disappear;
///         4. multicall is off, so no reachable code path uses delegatecall;
///         5. precompile addresses can never hold a role.
/// @dev Two-step admin handover: ADMIN schedules and executes grantRole(ADMIN, next), then `next` revokes the old one.
contract PetAccessManager is AccessManager {
    uint32 public immutable minDelay;
    uint256 public adminCount;

    error DelayTooShort(uint64 roleId, uint32 delay, uint32 minimum);
    error GuardianIsFixed();
    error GuardianCannotBlockOwnRemoval();
    error LastAdmin();
    error MulticallDisabled();

    /// @dev `bootstrapAdmin` starts without a delay so that it can wire the system. Deploy.s.sol then sets the
    ///      delay and checks it; from then on it can never go below `minDelay`.
    constructor(address bootstrapAdmin, uint32 minDelay_) AccessManager(bootstrapAdmin) {
        if (minDelay_ < 1 minutes) revert DelayTooShort(ADMIN_ROLE, minDelay_, 1 minutes);
        minDelay = minDelay_;
    }

    function getRoleGuardian(uint64) public pure override returns (uint64) {
        return Roles.GUARDIAN;
    }

    function setRoleGuardian(uint64, uint64) public pure override {
        revert GuardianIsFixed();
    }

    function multicall(bytes[] calldata) public pure override returns (bytes[] memory) {
        revert MulticallDisabled();
    }

    function cancel(address caller, address target, bytes calldata data) public override returns (uint32) {
        if (
            msg.sender != caller && target == address(this) && data.length >= 36
                && bytes4(data[:4]) == this.revokeRole.selector
                && uint256(bytes32(data[4:36])) == uint256(Roles.GUARDIAN)
        ) {
            (bool isAdmin,) = hasRole(ADMIN_ROLE, msg.sender);
            if (!isAdmin) revert GuardianCannotBlockOwnRemoval();
        }
        return super.cancel(caller, target, data);
    }

    function _grantRole(uint64 roleId, address account, uint32 grantDelay, uint32 executionDelay)
        internal
        override
        returns (bool newMember)
    {
        Reserved.check(account);
        bool constructing = address(this).code.length == 0;
        if (!constructing && Roles.isDelayed(roleId) && executionDelay < minDelay) {
            revert DelayTooShort(roleId, executionDelay, minDelay);
        }
        newMember = super._grantRole(roleId, account, grantDelay, executionDelay);
        if (newMember && roleId == ADMIN_ROLE) ++adminCount;
    }

    function _revokeRole(uint64 roleId, address account) internal override returns (bool revoked) {
        revoked = super._revokeRole(roleId, account);
        if (revoked && roleId == ADMIN_ROLE && --adminCount == 0) revert LastAdmin();
    }
}
