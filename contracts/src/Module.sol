// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

/// @notice Base of every managed module: permissions come from PetAccessManager, tunables are bounded and logged.
abstract contract Module is AccessManaged {
    event ParameterChanged(bytes32 indexed name, uint256 oldValue, uint256 newValue, address indexed by);

    error ParameterOutOfBounds(bytes32 name, uint256 value);

    constructor(address manager) AccessManaged(manager) {}

    function _requireInRange(bytes32 name, uint256 value, uint256 min, uint256 max) internal pure {
        if (value < min || value > max) revert ParameterOutOfBounds(name, value);
    }
}

/// @notice A module GUARDIAN can pause at once and only ADMIN can unpause, after the admin delay.
abstract contract PausableModule is Module, Pausable {
    function pause() external restricted {
        _pause();
    }

    function unpause() external restricted {
        _unpause();
    }
}
