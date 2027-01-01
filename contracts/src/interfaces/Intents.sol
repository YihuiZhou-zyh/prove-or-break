// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @dev Action kinds. They double as the first operation ids used for pricing.
uint8 constant KIND_HATCH = 0;
uint8 constant KIND_TRAIN = 1;
uint8 constant KIND_ENTER = 2;
uint8 constant KIND_ENERGY_REFILL = 3;
uint8 constant KIND_COUNT = 4;

/// @dev Operation ids for the other paid or sponsored intents. Never valid as an Action kind.
uint8 constant OP_TRANSFER = 4;
uint8 constant OP_REDEEM = 5;
uint8 constant OP_DELEGATE = 6;
uint8 constant OP_CLAIM = 7;

/// @dev Ops that have a price in FeeOracle (everything except OP_CLAIM, which is always sponsored).
uint8 constant PRICED_OP_COUNT = 7;

/// @notice A game action, signed by `user` or by one of the user's session keys.
struct Action {
    address user;
    uint8 kind;
    bytes32 ref;
    uint256 maxFee;
    uint256 nonce;
    uint256 deadline;
}

/// @notice Move pbUSD. Only the user's own key may sign.
struct Transfer {
    address user;
    address to;
    uint256 amount;
    uint256 maxFee;
    uint256 nonce;
    uint256 deadline;
}

/// @notice Redeem pbUSD for the reserve token. `maxFee` caps redemption fee + service fee together.
struct Redeem {
    address user;
    address to;
    uint256 amount;
    uint256 maxFee;
    uint256 nonce;
    uint256 deadline;
}

/// @notice Claim a prize and, when `to` differs from `user`, forward it. Always free for the user.
struct Claim {
    address user;
    address to;
    uint256 round;
    uint256 amount;
    uint256 nonce;
    uint256 deadline;
}

/// @notice Grant, replace or (kinds = 0) revoke a session key.
/// @dev `kinds` is a bitmask: bit i allows Action kind i.
struct Delegate {
    address user;
    address key;
    uint256 kinds;
    uint256 spendLimit;
    uint256 expiry;
    uint256 maxFee;
    uint256 nonce;
    uint256 deadline;
}

/// @notice Optional ERC-2612 permit that approves the gateway. Skipped when `deadline` is 0.
struct Permit {
    uint256 value;
    uint256 deadline;
    uint8 v;
    bytes32 r;
    bytes32 s;
}
