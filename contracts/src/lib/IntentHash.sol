// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Action, Transfer, Redeem, Claim, Delegate} from "../interfaces/Intents.sol";

/// @notice EIP-712 struct hashes. Every field is fixed-size and encoded with abi.encode.
library IntentHash {
    string internal constant NAME = "ProveOrBreak";
    string internal constant VERSION = "1";

    bytes32 internal constant ACTION_TYPEHASH =
        keccak256("Action(address user,uint8 kind,bytes32 ref,uint256 maxFee,uint256 nonce,uint256 deadline)");
    bytes32 internal constant TRANSFER_TYPEHASH =
        keccak256("Transfer(address user,address to,uint256 amount,uint256 maxFee,uint256 nonce,uint256 deadline)");
    bytes32 internal constant REDEEM_TYPEHASH =
        keccak256("Redeem(address user,address to,uint256 amount,uint256 maxFee,uint256 nonce,uint256 deadline)");
    bytes32 internal constant CLAIM_TYPEHASH =
        keccak256("Claim(address user,address to,uint256 round,uint256 amount,uint256 nonce,uint256 deadline)");
    bytes32 internal constant DELEGATE_TYPEHASH = keccak256(
        "Delegate(address user,address key,uint256 kinds,uint256 spendLimit,uint256 expiry,uint256 maxFee,uint256 nonce,uint256 deadline)"
    );
    bytes32 internal constant CANCEL_TYPEHASH =
        keccak256("CancelNonces(address user,uint256 newNonce,uint256 deadline)");

    function hash(Action calldata a) internal pure returns (bytes32) {
        return keccak256(abi.encode(ACTION_TYPEHASH, a.user, a.kind, a.ref, a.maxFee, a.nonce, a.deadline));
    }

    function hash(Transfer calldata t) internal pure returns (bytes32) {
        return keccak256(abi.encode(TRANSFER_TYPEHASH, t.user, t.to, t.amount, t.maxFee, t.nonce, t.deadline));
    }

    function hash(Redeem calldata r) internal pure returns (bytes32) {
        return keccak256(abi.encode(REDEEM_TYPEHASH, r.user, r.to, r.amount, r.maxFee, r.nonce, r.deadline));
    }

    function hash(Claim calldata c) internal pure returns (bytes32) {
        return keccak256(abi.encode(CLAIM_TYPEHASH, c.user, c.to, c.round, c.amount, c.nonce, c.deadline));
    }

    function hash(Delegate calldata d) internal pure returns (bytes32) {
        return keccak256(
            abi.encode(DELEGATE_TYPEHASH, d.user, d.key, d.kinds, d.spendLimit, d.expiry, d.maxFee, d.nonce, d.deadline)
        );
    }
}
