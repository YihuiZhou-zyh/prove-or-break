// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

contract Token6 is ERC20 {
    constructor() ERC20("T", "T") {}

    function decimals() public pure virtual override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    /// @dev Simulates a negative rebase or a loss in the reserve.
    function burnFrom(address from, uint256 amount) external {
        _burn(from, amount);
    }
}

contract Token18 is Token6 {
    function decimals() public pure override returns (uint8) {
        return 18;
    }
}

/// @dev The recipient gets 1% less than the amount.
contract FeeOnTransferToken is Token6 {
    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && to != address(0)) {
            super._update(from, address(0), value / 100);
            value -= value / 100;
        }
        super._update(from, to, value);
    }
}

/// @dev The sender pays 1% on top of the amount.
contract SenderPaysToken is Token6 {
    bool public on;

    function turnOn() external {
        on = true;
    }

    function _update(address from, address to, uint256 value) internal override {
        if (on && from != address(0) && to != address(0)) super._update(from, address(0), value / 100);
        super._update(from, to, value);
    }
}

/// @dev Runs one callback in the middle of the next transfer, like an ERC-777 hook.
contract ReentrantToken is Token6 {
    address public target;
    bytes public data;
    bytes public result;
    bool public succeeded;
    bool public called;

    function arm(address target_, bytes calldata data_) external {
        (target, data, called) = (target_, data_, false);
    }

    function _update(address from, address to, uint256 value) internal override {
        super._update(from, to, value);
        if (target != address(0) && from != address(0) && to != address(0)) {
            address t = target;
            target = address(0);
            called = true;
            (succeeded, result) = t.call(data);
        }
    }
}
