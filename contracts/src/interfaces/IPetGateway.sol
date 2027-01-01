// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Action, Transfer, Redeem, Claim, Delegate, Permit} from "./Intents.sol";

interface IPetGateway {
    /// @notice One per successful intent. `gasCost` is the wei reimbursed (0 for self-submitted intents).
    event Settled(
        address indexed user,
        address indexed submitter,
        uint8 indexed op,
        uint256 nonce,
        uint256 fee,
        uint256 gasCost,
        bool subsidised
    );

    error NotAuthorisedSubmitter(address caller);
    error UnknownKind(uint8 kind);
    /// @dev The intent was signed with maxFee = 0 (free only), but no free action is available right now.
    error FreeActionUnavailable(address user);
    error FeeAboveMax(uint256 fee, uint256 maxFee);
    error InsufficientAllowance(uint256 allowance, uint256 needed);
    error GasOverheadOutOfBounds();

    function executeAction(Action calldata a, bytes calldata sig, Permit calldata permit) external;
    function executeTransfer(Transfer calldata t, bytes calldata sig, Permit calldata permit) external;
    function executeRedeem(Redeem calldata r, bytes calldata sig, Permit calldata permit) external;
    function executeClaim(Claim calldata c, bytes32[] calldata proof, bytes calldata sig, Permit calldata permit)
        external;
    function executeDelegate(Delegate calldata d, bytes calldata sig, Permit calldata permit) external;

    /// @notice Gas not visible to gasleft(): intrinsic gas, calldata and the steps after the measurement.
    function setGasOverheads(uint32 newBase, uint32 newPaid, uint32 newSession) external;

    function gasOverheads() external view returns (uint32 base, uint32 paid, uint32 session);
}
