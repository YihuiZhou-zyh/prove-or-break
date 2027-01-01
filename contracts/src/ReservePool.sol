// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {PausableModule, Module} from "./Module.sol";
import {PbUSD} from "./PbUSD.sol";
import {RollingLimit} from "./lib/RollingLimit.sol";
import {Reserved} from "./lib/Reserved.sol";
import {IReservePool} from "./interfaces/IReservePool.sol";
import {IAccountPolicy} from "./interfaces/IAccountPolicy.sol";

/// @title Reserve pool: the only place where pbUSD is created or destroyed
/// @notice Pausing stops deposits only. Redeeming can never be paused, and `redeemLimit` has a hard floor,
///         so no role can lock users in.
contract ReservePool is PausableModule, ReentrancyGuardTransient, IReservePool {
    using SafeERC20 for IERC20;
    using RollingLimit for RollingLimit.State;

    uint256 public constant MAX_REDEEM_FEE_BPS = 100; // 1%
    uint256 public constant MAX_MINT_LIMIT = 10_000_000e6;
    uint256 public constant MIN_REDEEM_LIMIT = 20_000e6;
    uint256 public constant MAX_REDEEM_LIMIT = 100_000_000e6;

    IERC20 public immutable reserveToken;
    PbUSD public immutable pbUSD;
    IAccountPolicy public immutable policy;
    address public immutable treasury;

    uint256 public redeemFeeBps = 30; // 0.3%
    /// @notice Most pbUSD that can be minted / redeemed in any 24 hours. At most half of it at once.
    uint256 public mintLimit;
    uint256 public redeemLimit;

    RollingLimit.State private _minted;
    RollingLimit.State private _redeemed;

    constructor(
        address manager,
        IERC20 reserveToken_,
        IAccountPolicy policy_,
        address treasury_,
        uint256 mintLimit_,
        uint256 redeemLimit_
    ) Module(manager) {
        if (treasury_ == address(0) || address(policy_) == address(0)) revert ZeroAddress();
        Reserved.check(address(reserveToken_));
        uint8 decimals = IERC20Metadata(address(reserveToken_)).decimals();
        if (decimals != 6) revert BadReserveDecimals(decimals);
        _requireInRange("mintLimit", mintLimit_, 0, MAX_MINT_LIMIT);
        _requireInRange("redeemLimit", redeemLimit_, MIN_REDEEM_LIMIT, MAX_REDEEM_LIMIT);

        reserveToken = reserveToken_;
        policy = policy_;
        treasury = treasury_;
        mintLimit = mintLimit_;
        redeemLimit = redeemLimit_;
        pbUSD = new PbUSD(policy_);
    }

    function deposit(uint256 amount, address to) external nonReentrant whenNotPaused returns (uint256 minted) {
        if (amount == 0) revert ZeroAmount();
        policy.requireAllowed(msg.sender, to);
        _minted.consume(mintLimit, amount);

        uint256 before = reserves();
        reserveToken.safeTransferFrom(msg.sender, address(this), amount);
        minted = reserves() - before;
        // Fee-on-transfer, rebasing or callback tricks: refuse instead of guessing.
        if (minted != amount) revert UnsupportedReserveToken(amount, minted);

        pbUSD.mint(to, minted);
        uint256 supply = pbUSD.totalSupply();
        if (reserves() < supply) revert ReserveShortfall(reserves(), supply);
        emit Deposited(msg.sender, to, minted);
    }

    function redeem(uint256 amount, address to, uint256 minOut) external nonReentrant returns (uint256 paid) {
        if (amount == 0) revert ZeroAmount();
        Reserved.check(to);
        // pbUSD itself rejects a blacklisted holder; the reserve token knows nothing about our blacklist.
        policy.requireAllowed(msg.sender, to);

        uint256 fee = redeemFee(amount);
        if (fee >= amount) revert RedeemTooSmall(amount, fee);
        paid = amount - fee;
        if (paid < minOut) revert SlippageExceeded(paid, minOut);

        _redeemed.consume(redeemLimit, amount);
        // The fee stays backed: it moves to the treasury as pbUSD instead of being minted there.
        pbUSD.burnWithFee(msg.sender, paid, treasury, fee);

        uint256 before = reserves();
        reserveToken.safeTransfer(to, paid);
        uint256 moved = before - reserves();
        if (moved != paid) revert UnsupportedReserveToken(paid, moved);
        emit Redeemed(msg.sender, to, amount, fee, paid);
    }

    // ---- settings ----

    function setRedeemFee(uint256 newFeeBps) external restricted {
        _requireInRange("redeemFeeBps", newFeeBps, 0, MAX_REDEEM_FEE_BPS);
        emit ParameterChanged("redeemFeeBps", redeemFeeBps, newFeeBps, msg.sender);
        redeemFeeBps = newFeeBps;
    }

    /// @notice Tighten both limits, effective at once.
    function lowerLimits(uint256 newMintLimit, uint256 newRedeemLimit) external restricted {
        if (newMintLimit > mintLimit || newRedeemLimit > redeemLimit) revert NotALowering();
        _setLimits(newMintLimit, newRedeemLimit);
    }

    /// @notice Loosen both limits; the role that may call this always has a delay.
    function raiseLimits(uint256 newMintLimit, uint256 newRedeemLimit) external restricted {
        if (newMintLimit < mintLimit || newRedeemLimit < redeemLimit) revert NotARaise();
        _setLimits(newMintLimit, newRedeemLimit);
    }

    function _setLimits(uint256 newMintLimit, uint256 newRedeemLimit) private {
        _requireInRange("mintLimit", newMintLimit, 0, MAX_MINT_LIMIT);
        _requireInRange("redeemLimit", newRedeemLimit, MIN_REDEEM_LIMIT, MAX_REDEEM_LIMIT);
        _minted.sync(mintLimit);
        _redeemed.sync(redeemLimit);
        emit ParameterChanged("mintLimit", mintLimit, newMintLimit, msg.sender);
        emit ParameterChanged("redeemLimit", redeemLimit, newRedeemLimit, msg.sender);
        mintLimit = newMintLimit;
        redeemLimit = newRedeemLimit;
    }

    // ---- views ----

    function redeemFee(uint256 amount) public view returns (uint256) {
        return Math.mulDiv(amount, redeemFeeBps, 10_000, Math.Rounding.Ceil);
    }

    function mintAvailable() external view returns (uint256) {
        return _minted.available(mintLimit);
    }

    function redeemAvailable() external view returns (uint256) {
        return _redeemed.available(redeemLimit);
    }

    function reserves() public view returns (uint256) {
        return reserveToken.balanceOf(address(this));
    }
}
