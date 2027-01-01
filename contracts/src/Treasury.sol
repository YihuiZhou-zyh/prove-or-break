// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Module} from "./Module.sol";
import {ITreasury} from "./interfaces/ITreasury.sol";

/// @title Treasury: collects pbUSD fees and can hold nothing else of use. The TREASURY role withdraws, always after a delay.
contract Treasury is Module, ITreasury {
    using SafeERC20 for IERC20;

    IERC20 public immutable pbUSD;

    constructor(address manager, IERC20 pbUSD_) Module(manager) {
        pbUSD = pbUSD_;
    }

    function withdraw(address to, uint256 amount) external restricted {
        emit Withdrawn(to, amount, msg.sender);
        pbUSD.safeTransfer(to, amount);
    }
}
