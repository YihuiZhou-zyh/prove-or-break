// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Action, Transfer, Redeem, Claim, Delegate} from "./Intents.sol";

interface IIntentVerifier {
    event NonceUsed(address indexed user, uint256 nonce, bytes32 structHash);
    event NoncesCancelled(address indexed user, uint256 oldNonce, uint256 newNonce);

    error IntentExpired(uint256 deadline);
    error InvalidNonce(address user, uint256 expected, uint256 given);
    error InvalidSigner(address user, address recovered);
    error NonceJumpTooLarge(uint256 current, uint256 requested);

    /// @notice Verify and consume. `signer` may be a session key: the caller must check it when signer != user.
    function verifyAction(Action calldata a, bytes calldata sig) external returns (address signer);
    function verifyTransfer(Transfer calldata t, bytes calldata sig) external;
    function verifyRedeem(Redeem calldata r, bytes calldata sig) external;
    function verifyClaim(Claim calldata c, bytes calldata sig) external;
    function verifyDelegate(Delegate calldata d, bytes calldata sig) external;

    /// @notice Invalidate every nonce below `newNonce`.
    function cancelNonces(uint256 newNonce) external;
    /// @notice Same, signed by the user and submitted by anyone.
    function cancelNoncesBySig(address user, uint256 newNonce, uint256 deadline, bytes calldata sig) external;

    function nonces(address user) external view returns (uint256);
    function domainSeparator() external view returns (bytes32);
}
