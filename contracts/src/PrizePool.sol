// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import {PausableModule, Module} from "./Module.sol";
import {IPrizePool} from "./interfaces/IPrizePool.sol";
import {IResultOracle} from "./interfaces/IResultOracle.sol";

/// @title Sponsor-funded prizes, claimed against the final Merkle root of a round
/// @notice No role can move prize money. Anyone may submit a claim, and it always pays the account in the leaf.
contract PrizePool is PausableModule, ReentrancyGuardTransient, IPrizePool {
    using SafeERC20 for IERC20;

    IERC20 public immutable pbUSD;
    IResultOracle public immutable resultOracle;

    mapping(uint256 round => uint256) public funded;
    mapping(uint256 round => uint256) public claimed;
    mapping(bytes32 leaf => bool) private _claimedLeaf;

    constructor(address manager, IERC20 pbUSD_, IResultOracle resultOracle_) Module(manager) {
        pbUSD = pbUSD_;
        resultOracle = resultOracle_;
    }

    function fund(uint256 round, uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        uint256 totalFunded = funded[round] + amount;
        funded[round] = totalFunded;
        emit PrizeFunded(round, msg.sender, amount, totalFunded);
        pbUSD.safeTransferFrom(msg.sender, address(this), amount);
    }

    function claim(uint256 round, address account, uint256 amount, bytes32[] calldata proof)
        external
        nonReentrant
        whenNotPaused
    {
        bytes32 leaf = leafOf(round, account, amount);
        if (_claimedLeaf[leaf]) revert AlreadyClaimed(round, account);
        (bytes32 root, uint256 total) = resultOracle.finalResult(round);
        if (!MerkleProof.verifyCalldata(proof, root, leaf)) revert InvalidProof();

        // Nobody is paid until everybody can be, so an underfunded round does not turn into a race.
        if (funded[round] < total) revert RoundUnderfunded(round, funded[round], total);
        uint256 remaining = total - claimed[round];
        if (amount > remaining) revert RoundTotalExceeded(round, remaining, amount);

        _claimedLeaf[leaf] = true;
        claimed[round] += amount;
        emit PrizeClaimed(round, account, amount, msg.sender);
        pbUSD.safeTransfer(account, amount);
    }

    function leafOf(uint256 round, address account, uint256 amount) public view returns (bytes32) {
        return keccak256(bytes.concat(keccak256(abi.encode(block.chainid, address(this), round, account, amount))));
    }

    function isClaimed(uint256 round, address account, uint256 amount) external view returns (bool) {
        return _claimedLeaf[leafOf(round, account, amount)];
    }
}
