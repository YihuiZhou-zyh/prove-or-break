// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IReservePool {
    event Deposited(address indexed from, address indexed to, uint256 amount);
    event Redeemed(address indexed from, address indexed to, uint256 amount, uint256 fee, uint256 paid);

    error ZeroAmount();
    error ZeroAddress();
    error BadReserveDecimals(uint8 decimals);
    error UnsupportedReserveToken(uint256 expected, uint256 moved);
    error ReserveShortfall(uint256 reserve, uint256 supply);
    error RedeemTooSmall(uint256 amount, uint256 fee);
    error SlippageExceeded(uint256 paid, uint256 minOut);
    error NotALowering();
    error NotARaise();

    /// @notice Deposit reserve tokens from the caller, mint the same amount of pbUSD to `to`.
    function deposit(uint256 amount, address to) external returns (uint256 minted);
    /// @notice Burn the caller's pbUSD, pay reserve tokens to `to`. Never pausable.
    function redeem(uint256 amount, address to, uint256 minOut) external returns (uint256 paid);

    function setRedeemFee(uint256 newFeeBps) external;
    function lowerLimits(uint256 newMintLimit, uint256 newRedeemLimit) external;
    function raiseLimits(uint256 newMintLimit, uint256 newRedeemLimit) external;

    function redeemFee(uint256 amount) external view returns (uint256 fee);
    function redeemFeeBps() external view returns (uint256);
    function mintLimit() external view returns (uint256);
    function redeemLimit() external view returns (uint256);
    function mintAvailable() external view returns (uint256);
    function redeemAvailable() external view returns (uint256);
    function reserves() external view returns (uint256);
}
