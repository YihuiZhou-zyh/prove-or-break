// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Permit.sol";

interface IPbUSD is IERC20, IERC20Permit {
    error OnlyReservePool(address caller);

    /// @notice Mint. Only the immutable ReservePool.
    function mint(address to, uint256 amount) external;

    /// @notice Burn `burnAmount` from `from` and move `fee` from `from` to `feeTo`. Only the ReservePool.
    function burnWithFee(address from, uint256 burnAmount, address feeTo, uint256 fee) external;
}
