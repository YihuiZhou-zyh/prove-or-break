// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IAccessManager} from "@openzeppelin/contracts/access/manager/IAccessManager.sol";
import {PausableModule, Module} from "./Module.sol";
import {Roles} from "./lib/Roles.sol";
import {IAccountPolicy} from "./interfaces/IAccountPolicy.sol";

/// @title Who may act, and with which allowances: blacklist, VIP tiers, per-user daily limits
/// @notice The blacklist always wins over VIP. It freezes; it cannot take anything away.
///         pause() here stops actions of ordinary users only; VIPs go on.
contract AccountPolicy is PausableModule, IAccountPolicy {
    uint8 public constant MAX_TIER = 3;
    uint256 public constant MAX_FREE_PER_DAY = 100;
    uint256 public constant MAX_ACTIONS_PER_DAY = 10_000;
    uint256 public constant MAX_MIN_INTERVAL = 1 hours;

    /// @dev Everything about one account in one storage slot.
    struct Account {
        bool blacklisted;
        bool isProtected;
        uint8 tier;
        uint64 vipExpiry;
        uint32 day; // the day the two counters belong to
        uint32 actions;
        uint32 free;
        uint48 lastAt;
    }

    uint32 private _minInterval = 1; // first, so that it shares a slot with the authority and the pause flag
    mapping(address account => Account) private _accounts;
    Tier[4] private _tiers; // tier 0 = everybody else

    constructor(address manager, Tier[4] memory tiers) Module(manager) {
        for (uint8 i = 0; i <= MAX_TIER; ++i) {
            _setTier(i, tiers[i]);
        }
    }

    // ---- blacklist (COMPLIANCE) ----

    function blacklist(address account, bytes32 reason) external restricted {
        if (reason == bytes32(0)) revert ReasonRequired();
        (bool isAdmin,) = IAccessManager(authority()).hasRole(Roles.ADMIN, account);
        if (account == address(0) || isAdmin || _accounts[account].isProtected) revert ProtectedAccount(account);
        _accounts[account].blacklisted = true;
        emit Blacklisted(account, reason, msg.sender);
    }

    function unblacklist(address account, bytes32 reason) external restricted {
        if (reason == bytes32(0)) revert ReasonRequired();
        _accounts[account].blacklisted = false;
        emit Unblacklisted(account, reason, msg.sender);
    }

    /// @dev Add-only, for system contracts: freezing the treasury, for example, would freeze every redemption.
    function protect(address[] calldata accounts) external restricted {
        for (uint256 i = 0; i < accounts.length; ++i) {
            _accounts[accounts[i]].isProtected = true;
            _accounts[accounts[i]].blacklisted = false;
            emit Protected(accounts[i], msg.sender);
        }
    }

    // ---- VIP ----

    function setVip(address account, uint8 tier, uint64 expiry) external restricted {
        if (tier > MAX_TIER) revert BadTier(tier);
        if (tier == 0 ? expiry != 0 : expiry <= block.timestamp) revert BadExpiry(expiry);
        Account storage a = _accounts[account];
        emit VipSet(account, a.tier, a.vipExpiry, tier, expiry, msg.sender);
        (a.tier, a.vipExpiry) = (tier, expiry);
    }

    function setTier(uint8 tier, Tier calldata config) external restricted {
        _setTier(tier, config);
    }

    function setMinInterval(uint256 newMinInterval) external restricted {
        _requireInRange("minInterval", newMinInterval, 0, MAX_MIN_INTERVAL);
        emit ParameterChanged("minInterval", _minInterval, newMinInterval, msg.sender);
        _minInterval = uint32(newMinInterval);
    }

    function _setTier(uint8 tier, Tier memory config) private {
        if (tier > MAX_TIER) revert BadTier(tier);
        _requireInRange("freePerDay", config.freePerDay, 0, MAX_FREE_PER_DAY);
        _requireInRange("actionsPerDay", config.actionsPerDay, 1, MAX_ACTIONS_PER_DAY);
        _requireInRange("discountBps", config.discountBps, 0, tier == 0 ? 0 : 10_000);
        emit TierSet(tier, _tiers[tier], config, msg.sender);
        _tiers[tier] = config;
    }

    // ---- metering (gateway) ----

    function consume(address user, bool wantFree) external restricted returns (bool free, uint256 discountBps) {
        Account memory u = _today(user);
        if (u.blacklisted) revert AccountBlocked(user);
        uint8 tier = _activeTier(u);
        Tier memory config = _tiers[tier];

        if (tier == 0) {
            if (paused()) revert OrdinaryActionsPaused();
            uint256 retryAt = uint256(u.lastAt) + _minInterval;
            if (block.timestamp < retryAt) revert TooFrequent(user, retryAt);
        }
        if (u.actions >= config.actionsPerDay) revert DailyActionLimit(user);

        free = wantFree && u.free < config.freePerDay;
        ++u.actions;
        if (free) ++u.free;
        u.lastAt = uint48(block.timestamp);
        _accounts[user] = u;
        return (free, config.discountBps);
    }

    // ---- views ----

    function requireAllowed(address a, address b) public view {
        if (_accounts[a].blacklisted) revert AccountBlocked(a);
        if (b != a && _accounts[b].blacklisted) revert AccountBlocked(b);
    }

    function isBlacklisted(address account) external view returns (bool) {
        return _accounts[account].blacklisted;
    }

    function isProtected(address account) external view returns (bool) {
        return _accounts[account].isProtected;
    }

    function vipOf(address account) external view returns (uint8 tier, uint64 expiry) {
        return (_accounts[account].tier, _accounts[account].vipExpiry);
    }

    /// @notice Seconds an ordinary user must wait between two actions.
    function minInterval() external view returns (uint256) {
        return _minInterval;
    }

    function tierOf(address account) external view returns (uint8) {
        return _activeTier(_accounts[account]);
    }

    function tierConfig(uint8 tier) external view returns (Tier memory) {
        return _tiers[tier];
    }

    function remainingToday(address user) external view returns (uint256 actionsLeft, uint256 freeLeft) {
        Account memory u = _today(user);
        Tier memory config = _tiers[_activeTier(u)];
        actionsLeft = u.actions >= config.actionsPerDay ? 0 : config.actionsPerDay - u.actions;
        freeLeft = u.free >= config.freePerDay ? 0 : config.freePerDay - u.free;
    }

    function _activeTier(Account memory a) private view returns (uint8) {
        return block.timestamp > a.vipExpiry ? 0 : a.tier;
    }

    /// @dev The account with its counters reset if they are from an earlier day.
    function _today(address user) private view returns (Account memory u) {
        u = _accounts[user];
        uint32 today = uint32(block.timestamp / 1 days);
        if (u.day != today) {
            (u.day, u.actions, u.free) = (today, 0, 0);
        }
    }
}
