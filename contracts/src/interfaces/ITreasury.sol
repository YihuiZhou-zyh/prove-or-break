// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface ITreasury {
    event Withdrawn(address indexed to, uint256 amount, address indexed by);

    function withdraw(address to, uint256 amount) external;
}
