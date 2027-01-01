// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Module} from "./Module.sol";
import {IActionLedger} from "./interfaces/IActionLedger.sol";
import {KIND_COUNT} from "./interfaces/Intents.sol";

/// @title Append-only record of game actions: events only, because nothing on chain reads them back
contract ActionLedger is Module, IActionLedger {
    constructor(address manager) Module(manager) {}

    function record(address user, address signer, uint8 kind, bytes32 ref, uint256 nonce) external restricted {
        if (kind >= KIND_COUNT) revert UnknownKind(kind);
        emit ActionRecorded(user, kind, ref, signer, nonce);
    }
}
