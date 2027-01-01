// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {Module} from "./Module.sol";
import {IntentHash} from "./lib/IntentHash.sol";
import {IIntentVerifier} from "./interfaces/IIntentVerifier.sol";
import {Action, Transfer, Redeem, Claim, Delegate} from "./interfaces/Intents.sol";

/// @title Checks user signatures and consumes nonces: the single replay guard of the system
/// @dev Each function hashes the whole struct itself, so the caller cannot pair an old signature with a new nonce.
///      Signatures are plain ECDSA on purpose: no ERC-1271 means no call into user-controlled code.
contract IntentVerifier is Module, EIP712, IIntentVerifier {
    using IntentHash for *;

    uint256 public constant MAX_NONCE_JUMP = 1000;

    mapping(address user => uint256) public nonces;

    constructor(address manager) Module(manager) EIP712(IntentHash.NAME, IntentHash.VERSION) {}

    function verifyAction(Action calldata a, bytes calldata sig) external restricted returns (address signer) {
        return _consume(a.user, a.nonce, a.deadline, a.hash(), sig);
    }

    function verifyTransfer(Transfer calldata t, bytes calldata sig) external restricted {
        _requireUser(t.user, _consume(t.user, t.nonce, t.deadline, t.hash(), sig));
    }

    function verifyRedeem(Redeem calldata r, bytes calldata sig) external restricted {
        _requireUser(r.user, _consume(r.user, r.nonce, r.deadline, r.hash(), sig));
    }

    function verifyClaim(Claim calldata c, bytes calldata sig) external restricted {
        _requireUser(c.user, _consume(c.user, c.nonce, c.deadline, c.hash(), sig));
    }

    function verifyDelegate(Delegate calldata d, bytes calldata sig) external restricted {
        _requireUser(d.user, _consume(d.user, d.nonce, d.deadline, d.hash(), sig));
    }

    function cancelNonces(uint256 newNonce) external {
        _cancel(msg.sender, newNonce);
    }

    function cancelNoncesBySig(address user, uint256 newNonce, uint256 deadline, bytes calldata sig) external {
        if (block.timestamp > deadline) revert IntentExpired(deadline);
        bytes32 structHash = keccak256(abi.encode(IntentHash.CANCEL_TYPEHASH, user, newNonce, deadline));
        _requireUser(user, ECDSA.recoverCalldata(_hashTypedDataV4(structHash), sig));
        // Cannot be replayed: afterwards the current nonce is no longer below newNonce.
        _cancel(user, newNonce);
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    function _consume(address user, uint256 nonce, uint256 deadline, bytes32 structHash, bytes calldata sig)
        private
        returns (address signer)
    {
        if (block.timestamp > deadline) revert IntentExpired(deadline);
        uint256 expected = nonces[user];
        if (nonce != expected) revert InvalidNonce(user, expected, nonce);
        nonces[user] = expected + 1;
        // Reverts on a malformed, malleable or zero-address signature.
        signer = ECDSA.recoverCalldata(_hashTypedDataV4(structHash), sig);
        emit NonceUsed(user, nonce, structHash);
    }

    function _cancel(address user, uint256 newNonce) private {
        uint256 current = nonces[user];
        if (newNonce <= current) revert InvalidNonce(user, current, newNonce);
        // A bound, so nobody can lock their own account by jumping to the end.
        if (newNonce - current > MAX_NONCE_JUMP) revert NonceJumpTooLarge(current, newNonce);
        nonces[user] = newNonce;
        emit NoncesCancelled(user, current, newNonce);
    }

    function _requireUser(address user, address signer) private pure {
        if (signer != user) revert InvalidSigner(user, signer);
    }
}
