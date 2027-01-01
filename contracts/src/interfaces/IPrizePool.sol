// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IPrizePool {
    event PrizeFunded(uint256 indexed round, address indexed sponsor, uint256 amount, uint256 totalFunded);
    event PrizeClaimed(uint256 indexed round, address indexed account, uint256 amount, address indexed submitter);

    error ZeroAmount();
    error AlreadyClaimed(uint256 round, address account);
    error InvalidProof();
    error RoundUnderfunded(uint256 round, uint256 funded, uint256 total);
    error RoundTotalExceeded(uint256 round, uint256 remaining, uint256 amount);

    /// @notice Add pbUSD from the caller to a round's prize.
    function fund(uint256 round, uint256 amount) external;
    /// @notice Anyone may submit; the prize always goes to `account`.
    function claim(uint256 round, address account, uint256 amount, bytes32[] calldata proof) external;

    function leafOf(uint256 round, address account, uint256 amount) external view returns (bytes32);
    function isClaimed(uint256 round, address account, uint256 amount) external view returns (bool);
    function funded(uint256 round) external view returns (uint256);
    function claimed(uint256 round) external view returns (uint256);
}
