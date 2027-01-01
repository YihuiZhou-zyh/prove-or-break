// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IActionLedger {
    /// @dev (user, nonce) is unique.
    event ActionRecorded(address indexed user, uint8 indexed kind, bytes32 indexed ref, address signer, uint256 nonce);

    error UnknownKind(uint8 kind);

    function record(address user, address signer, uint8 kind, bytes32 ref, uint256 nonce) external;
}
