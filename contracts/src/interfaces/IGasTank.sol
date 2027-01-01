// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IGasTank {
    struct Limits {
        uint64 maxGasPrice; // wei
        uint64 maxPerTx; // wei
        uint96 dailyBudget; // wei, hard cap on all reimbursements per UTC day
        uint96 dailyFreeBudget; // wei, part of dailyBudget that may go to sponsored calls
    }

    event Funded(address indexed from, uint256 amount);
    event Reimbursed(address indexed relayer, uint256 gasUsed, uint256 amount, bool subsidised);
    event LimitsSet(Limits oldLimits, Limits newLimits, address indexed by);
    event Withdrawn(address indexed to, uint256 amount, address indexed by);

    error NotRelayer(address account);
    error DailyBudgetExceeded(uint256 left, uint256 needed);
    error FreeBudgetExceeded(uint256 left, uint256 needed);

    /// @notice Pay a registered relayer. Only the gateway.
    function reimburse(address payable relayer, uint256 gasUsed, bool subsidised) external returns (uint256 paid);
    function setLimits(Limits calldata newLimits) external;
    /// @notice Withdraw to the calling TANK role holder; there is no free choice of recipient.
    function withdraw(uint256 amount) external;

    /// @notice Wei that `gasUsed` is worth in this transaction, after the gas-price and per-tx caps.
    function costOf(uint256 gasUsed) external view returns (uint256);
    /// @notice True while the free budget can absorb one more worst-case transaction today.
    function canSubsidise() external view returns (bool);
    function budgetLeft() external view returns (uint256 total, uint256 free);
    function limits() external view returns (Limits memory);
}
