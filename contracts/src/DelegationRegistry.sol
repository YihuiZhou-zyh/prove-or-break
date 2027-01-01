// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import {Module} from "./Module.sol";
import {IntentHash} from "./lib/IntentHash.sol";
import {IDelegationRegistry} from "./interfaces/IDelegationRegistry.sol";
import {Delegate, KIND_COUNT} from "./interfaces/Intents.sol";

/// @title Session keys: limited by action kind, total pbUSD and time, revocable at once
/// @dev Signed grants are checked here again, against the IntentVerifier's EIP-712 domain. Without that, a malicious
///      gateway could plant session keys for every user.
contract DelegationRegistry is Module, IDelegationRegistry {
    using IntentHash for Delegate;

    uint256 public constant MAX_SESSION_LENGTH = 90 days;

    address public immutable intentVerifier;

    mapping(address user => mapping(address key => Session)) private _sessions;
    /// @dev Signed grants must arrive in nonce order, so an old one cannot bring back a revoked key.
    mapping(address user => uint256) public minGrantNonce;

    constructor(address manager, address intentVerifier_) Module(manager) {
        intentVerifier = intentVerifier_;
    }

    function setSession(address key, uint256 kinds, uint256 spendLimit, uint256 expiry) external {
        _set(msg.sender, key, kinds, spendLimit, expiry);
    }

    function revokeSession(address key) external {
        _revoke(msg.sender, key);
    }

    function setSessionBySig(Delegate calldata d, bytes calldata sig) external restricted {
        if (d.nonce < minGrantNonce[d.user] || block.timestamp > d.deadline) revert StaleGrant(d.user, d.nonce);
        minGrantNonce[d.user] = d.nonce + 1;
        address signer = ECDSA.recoverCalldata(MessageHashUtils.toTypedDataHash(_domainSeparator(), d.hash()), sig);
        if (signer != d.user) revert InvalidGrantSignature(d.user, signer);

        if (d.kinds == 0) _revoke(d.user, d.key);
        else _set(d.user, d.key, d.kinds, d.spendLimit, d.expiry);
    }

    function spend(address user, address key, uint8 kind, uint256 amount) external restricted {
        Session storage s = _sessions[user][key];
        if (s.kinds == 0 || block.timestamp > s.expiry) revert SessionNotActive(user, key);
        if (kind >= KIND_COUNT || s.kinds & (1 << kind) == 0) revert SessionKindNotAllowed(user, key, kind);
        uint256 remaining = s.remaining;
        if (amount > remaining) revert SessionLimitExceeded(user, key, remaining, amount);
        remaining -= amount;
        s.remaining = uint128(remaining);
        emit SessionSpent(user, key, kind, amount, remaining);
    }

    function session(address user, address key) external view returns (Session memory) {
        return _sessions[user][key];
    }

    function _set(address user, address key, uint256 kinds, uint256 spendLimit, uint256 expiry) private {
        if (
            key == address(0) || key == user || kinds == 0 || kinds >= 1 << KIND_COUNT || spendLimit > type(uint128).max
                || expiry <= block.timestamp || expiry > block.timestamp + MAX_SESSION_LENGTH
        ) revert BadSession();
        _sessions[user][key] = Session({remaining: uint128(spendLimit), expiry: uint64(expiry), kinds: uint8(kinds)});
        emit SessionSet(user, key, kinds, spendLimit, expiry);
    }

    function _revoke(address user, address key) private {
        // Not `delete`: clearing the slot would give the relayer a gas refund that GasTank cannot see.
        if (_sessions[user][key].kinds != 0) _sessions[user][key] = Session({remaining: 0, expiry: 1, kinds: 0});
        emit SessionRevoked(user, key);
    }

    function _domainSeparator() private view returns (bytes32) {
        return MessageHashUtils.toDomainSeparator(
            bytes1(0x0f), IntentHash.NAME, IntentHash.VERSION, block.chainid, intentVerifier, bytes32(0)
        );
    }
}
