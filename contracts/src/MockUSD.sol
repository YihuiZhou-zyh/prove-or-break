// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @title Test reserve token. Refuses to exist outside test chains.
/// @dev Only the deployer mints: a public faucet would let anyone pay real gas fees with worthless pbUSD.
contract MockUSD is ERC20 {
    address public immutable minter;

    error NotATestChain(uint256 chainId);
    error OnlyMinter(address caller);

    constructor() ERC20("Mock USD (testnet)", "mUSD") {
        if (block.chainid != 945 && block.chainid != 31337) revert NotATestChain(block.chainid);
        minter = msg.sender;
    }

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        if (msg.sender != minter) revert OnlyMinter(msg.sender);
        _mint(to, amount);
    }
}
