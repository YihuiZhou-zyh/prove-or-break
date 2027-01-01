// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Permit.sol";
import {IERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Permit.sol";
import {Nonces} from "@openzeppelin/contracts/utils/Nonces.sol";
import {IPbUSD} from "./interfaces/IPbUSD.sol";
import {Reserved} from "./lib/Reserved.sol";
import {IAccountPolicy} from "./interfaces/IAccountPolicy.sol";

/// @title pbUSD
/// @notice 1:1 reserve-backed token, 6 decimals. Has no admin: ReservePool creates it and is its only minter forever.
///         Blacklisted accounts cannot send, receive or spend allowances. Nobody can seize or burn their balance.
contract PbUSD is ERC20Permit, IPbUSD {
    address public immutable reservePool;
    IAccountPolicy public immutable policy;

    modifier onlyReservePool() {
        if (msg.sender != reservePool) revert OnlyReservePool(msg.sender);
        _;
    }

    constructor(IAccountPolicy policy_) ERC20("Prove or Break USD", "pbUSD") ERC20Permit("Prove or Break USD") {
        reservePool = msg.sender;
        policy = policy_;
    }

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external onlyReservePool {
        _mint(to, amount);
    }

    function burnWithFee(address from, uint256 burnAmount, address feeTo, uint256 fee) external onlyReservePool {
        _burn(from, burnAmount);
        _transfer(from, feeTo, fee);
    }

    function nonces(address owner) public view override(ERC20Permit, IERC20Permit) returns (uint256) {
        return super.nonces(owner);
    }

    /// @dev Covers transfer, transferFrom, mint and burn. address(0) can never be blacklisted.
    function _update(address from, address to, uint256 value) internal override {
        if (to != address(0)) Reserved.check(to); // tokens sent to a precompile would be lost
        policy.requireAllowed(from, to);
        super._update(from, to, value);
    }

    /// @dev A blacklisted account must not move other people's tokens through an old approval either.
    function _spendAllowance(address owner, address spender, uint256 value) internal override {
        policy.requireAllowed(spender, spender);
        super._spendAllowance(owner, spender, value);
    }
}
