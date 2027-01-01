// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @notice Addresses below 0x10000 are zero, EVM precompiles or Subtensor precompiles (0x6, 0x800-0x813).
///         The latter can move TAO or dispatch runtime calls, so they may never be a token, payee or role holder.
library Reserved {
    error ReservedAddress(address account);

    function check(address account) internal pure {
        if (uint160(account) <= type(uint16).max) revert ReservedAddress(account);
    }
}
