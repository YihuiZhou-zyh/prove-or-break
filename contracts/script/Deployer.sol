// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Vm} from "forge-std/Vm.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {Roles} from "../src/lib/Roles.sol";
import {PetAccessManager} from "../src/PetAccessManager.sol";
import {MockUSD} from "../src/MockUSD.sol";
import {PbUSD} from "../src/PbUSD.sol";
import {ReservePool} from "../src/ReservePool.sol";
import {Treasury} from "../src/Treasury.sol";
import {IntentVerifier} from "../src/IntentVerifier.sol";
import {DelegationRegistry} from "../src/DelegationRegistry.sol";
import {AccountPolicy} from "../src/AccountPolicy.sol";
import {FeeOracle} from "../src/FeeOracle.sol";
import {GasTank} from "../src/GasTank.sol";
import {ActionLedger} from "../src/ActionLedger.sol";
import {ResultOracle} from "../src/ResultOracle.sol";
import {PrizePool} from "../src/PrizePool.sol";
import {PetGateway} from "../src/PetGateway.sol";
import {PausableModule} from "../src/Module.sol";
import {PRICED_OP_COUNT} from "../src/interfaces/Intents.sol";
import {IPbUSD} from "../src/interfaces/IPbUSD.sol";
import {IAccountPolicy} from "../src/interfaces/IAccountPolicy.sol";
import {IGasTank} from "../src/interfaces/IGasTank.sol";
import {IPrizePool} from "../src/interfaces/IPrizePool.sol";

/// @notice Deploys and wires the whole system, then checks the permission table. Shared by Deploy.s.sol and the tests.
abstract contract Deployer {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    struct Config {
        /// @dev Must be the account that sends the deployment calls.
        address bootstrapAdmin;
        /// @dev Final holder per role id. Index 13 (GATEWAY) is ignored: the gateway contract gets it.
        address[14] holders;
        uint32 minDelay;
        uint256 mintLimit;
        uint256 redeemLimit;
        IAccountPolicy.Tier[4] tiers;
        uint256 rate;
        uint256 markupBps;
        FeeOracle.Price[PRICED_OP_COUNT] prices;
        IGasTank.Limits tankLimits;
        address[] validators;
        uint256 threshold;
        uint256 challengePeriod;
        uint32 baseGas;
        uint32 paidGas;
        uint32 sessionGas;
    }

    struct System {
        PetAccessManager manager;
        MockUSD reserveToken;
        PbUSD pbUSD;
        ReservePool pool;
        Treasury treasury;
        IntentVerifier verifier;
        DelegationRegistry delegations;
        AccountPolicy policy;
        FeeOracle feeOracle;
        GasTank tank;
        ActionLedger ledger;
        ResultOracle resultOracle;
        PrizePool prizePool;
        PetGateway gateway;
    }

    /// @dev Functions of one target that belong to one role.
    struct Rule {
        address target;
        uint64 role;
        bytes4[] selectors;
    }

    error NotATestChain(uint256 chainId);
    error PermissionMismatch(string what, address target, bytes4 selector, uint64 role, address account);

    function _deploy(Config memory c) internal returns (System memory s) {
        if (block.chainid != 945 && block.chainid != 31337) revert NotATestChain(block.chainid);

        s.manager = new PetAccessManager(c.bootstrapAdmin, c.minDelay);
        address m = address(s.manager);
        s.reserveToken = new MockUSD();
        s.policy = new AccountPolicy(m, c.tiers);
        // Treasury and PbUSD refer to each other, and both references are immutable. The pool is the next contract
        // after the treasury and PbUSD is the first contract the pool creates; _assertPermissions checks the result.
        address nextPool = VM.computeCreateAddress(c.bootstrapAdmin, VM.getNonce(c.bootstrapAdmin) + 1);
        s.treasury = new Treasury(m, IERC20(VM.computeCreateAddress(nextPool, 1)));
        s.pool = new ReservePool(
            m, IERC20(address(s.reserveToken)), s.policy, address(s.treasury), c.mintLimit, c.redeemLimit
        );
        s.pbUSD = s.pool.pbUSD();
        s.verifier = new IntentVerifier(m);
        s.delegations = new DelegationRegistry(m, address(s.verifier));
        s.feeOracle = new FeeOracle(m, c.rate, c.markupBps, c.prices);
        s.tank = new GasTank(m, c.tankLimits);
        s.ledger = new ActionLedger(m);
        s.resultOracle = new ResultOracle(m, c.validators, c.threshold, c.challengePeriod);
        s.prizePool = new PrizePool(m, IERC20(address(s.pbUSD)), s.resultOracle);
        s.gateway = new PetGateway(
            m,
            PetGateway.Modules({
                pbUSD: IPbUSD(address(s.pbUSD)),
                pool: s.pool,
                treasury: address(s.treasury),
                verifier: s.verifier,
                delegations: s.delegations,
                policy: s.policy,
                feeOracle: s.feeOracle,
                tank: s.tank,
                ledger: s.ledger,
                prizePool: IPrizePool(address(s.prizePool))
            }),
            c.baseGas,
            c.paidGas,
            c.sessionGas
        );

        Rule[] memory rules = _rules(s);
        for (uint256 i = 0; i < rules.length; ++i) {
            // Unassigned functions already belong to ADMIN.
            if (rules[i].role != Roles.ADMIN) {
                s.manager.setTargetFunctionRole(rules[i].target, rules[i].selectors, rules[i].role);
            }
        }
        s.policy.protect(_systemContracts(s));

        for (uint64 role = Roles.GUARDIAN; role <= Roles.GATEWAY; ++role) {
            s.manager.grantRole(role, _holder(c, s, role), _delayOf(c, role));
        }
        // Last step: give the real admin its delay, then drop the bootstrap admin if it is somebody else.
        s.manager.grantRole(Roles.ADMIN, c.holders[Roles.ADMIN], c.minDelay);
        if (c.holders[Roles.ADMIN] != c.bootstrapAdmin) s.manager.revokeRole(Roles.ADMIN, c.bootstrapAdmin);

        _assertPermissions(c, s);
    }

    /// @notice The permission table. Every `restricted` function of every module appears exactly once.
    function _rules(System memory s) internal pure returns (Rule[] memory r) {
        r = new Rule[](31);
        uint256 i = 0;
        address[6] memory pausables = [
            address(s.pool),
            address(s.policy),
            address(s.tank),
            address(s.resultOracle),
            address(s.prizePool),
            address(s.gateway)
        ];
        for (uint256 p = 0; p < pausables.length; ++p) {
            r[i++] = _rule(pausables[p], Roles.GUARDIAN, PausableModule.pause.selector);
            r[i++] = _rule(pausables[p], Roles.ADMIN, PausableModule.unpause.selector);
        }
        r[i++] = _rule(address(s.gateway), Roles.TANK, PetGateway.setGasOverheads.selector);

        r[i++] = _rule(address(s.pool), Roles.PRICING, ReservePool.setRedeemFee.selector);
        r[i++] = _rule(address(s.pool), Roles.LIMITS_LOWER, ReservePool.lowerLimits.selector);
        r[i++] = _rule(address(s.pool), Roles.LIMITS_RAISE, ReservePool.raiseLimits.selector);

        r[i++] = _rule(address(s.treasury), Roles.TREASURY, Treasury.withdraw.selector);

        bytes4[] memory f = new bytes4[](5);
        f[0] = IntentVerifier.verifyAction.selector;
        f[1] = IntentVerifier.verifyTransfer.selector;
        f[2] = IntentVerifier.verifyRedeem.selector;
        f[3] = IntentVerifier.verifyClaim.selector;
        f[4] = IntentVerifier.verifyDelegate.selector;
        r[i++] = Rule(address(s.verifier), Roles.GATEWAY, f);

        r[i++] = _rule(
            address(s.delegations),
            Roles.GATEWAY,
            DelegationRegistry.setSessionBySig.selector,
            DelegationRegistry.spend.selector
        );

        r[i++] = _rule(
            address(s.policy), Roles.COMPLIANCE, AccountPolicy.blacklist.selector, AccountPolicy.unblacklist.selector
        );
        r[i++] = _rule(address(s.policy), Roles.ADMIN, AccountPolicy.protect.selector);
        r[i++] = _rule(address(s.policy), Roles.VIP_MANAGER, AccountPolicy.setVip.selector);
        r[i++] = _rule(
            address(s.policy), Roles.PRICING, AccountPolicy.setTier.selector, AccountPolicy.setMinInterval.selector
        );
        r[i++] = _rule(address(s.policy), Roles.GATEWAY, AccountPolicy.consume.selector);

        r[i++] = _rule(address(s.feeOracle), Roles.RATE, FeeOracle.setRate.selector);
        r[i++] = _rule(address(s.feeOracle), Roles.PRICING, FeeOracle.setPrice.selector, FeeOracle.setMarkup.selector);

        r[i++] = _rule(address(s.tank), Roles.TANK, GasTank.setLimits.selector, GasTank.withdraw.selector);
        r[i++] = _rule(address(s.tank), Roles.GATEWAY, GasTank.reimburse.selector);

        r[i++] = _rule(address(s.ledger), Roles.GATEWAY, ActionLedger.record.selector);

        r[i++] = _rule(address(s.resultOracle), Roles.RESULT_VETO, ResultOracle.veto.selector);
        r[i++] = _rule(
            address(s.resultOracle),
            Roles.RESULT_ADMIN,
            ResultOracle.setValidators.selector,
            ResultOracle.setChallengePeriod.selector
        );
        require(i == r.length, "rule count");
    }

    /// @notice Compare the live permissions with the table; revert on the first difference.
    function _assertPermissions(Config memory c, System memory s) internal view {
        PetAccessManager m = s.manager;
        address[] memory contracts_ = _systemContracts(s);

        Rule[] memory rules = _rules(s);
        for (uint256 i = 0; i < rules.length; ++i) {
            Rule memory r = rules[i];
            for (uint256 j = 0; j < r.selectors.length; ++j) {
                if (m.getTargetFunctionRole(r.target, r.selectors[j]) != r.role) {
                    revert PermissionMismatch("function role", r.target, r.selectors[j], r.role, address(0));
                }
            }
            if (m.isTargetClosed(r.target)) revert PermissionMismatch("closed", r.target, 0, 0, address(0));
            if (IAccessManaged(r.target).authority() != address(m)) {
                revert PermissionMismatch("authority", r.target, 0, 0, address(0));
            }
        }

        // Every known account holds exactly the roles it should, with exactly the delay it should.
        for (uint64 role = Roles.ADMIN; role <= Roles.GATEWAY; ++role) {
            if (m.getRoleAdmin(role) != Roles.ADMIN) {
                revert PermissionMismatch("role admin", address(0), 0, role, address(0));
            }
            if (m.getRoleGuardian(role) != Roles.GUARDIAN) {
                revert PermissionMismatch("role guardian", address(0), 0, role, address(0));
            }
            address holder = _holder(c, s, role);
            _assertMember(m, role, c.bootstrapAdmin, holder, c);
            for (uint64 i = 0; i < c.holders.length; ++i) {
                _assertMember(m, role, _holder(c, s, i), holder, c);
            }
            for (uint256 i = 0; i < contracts_.length; ++i) {
                _assertMember(m, role, contracts_[i], holder, c);
            }
        }
        if (m.adminCount() != 1) revert PermissionMismatch("admin count", address(0), 0, 0, address(0));

        for (uint256 i = 0; i < contracts_.length; ++i) {
            if (!s.policy.isProtected(contracts_[i])) {
                revert PermissionMismatch("not protected", contracts_[i], 0, 0, address(0));
            }
        }
        if (
            s.pbUSD.reservePool() != address(s.pool) || address(s.treasury.pbUSD()) != address(s.pbUSD)
                || s.pool.treasury() != address(s.treasury)
        ) revert PermissionMismatch("pool, treasury, pbUSD links", address(s.pool), 0, 0, address(0));
    }

    function _assertMember(PetAccessManager m, uint64 role, address account, address holder, Config memory c)
        private
        view
    {
        (bool isMember, uint32 delay) = m.hasRole(role, account);
        bool expected = account == holder;
        if (isMember != expected || (expected && delay != _delayOf(c, role))) {
            revert PermissionMismatch("member", address(0), 0, role, account);
        }
    }

    function _holder(Config memory c, System memory s, uint64 role) internal pure returns (address) {
        return role == Roles.GATEWAY ? address(s.gateway) : c.holders[role];
    }

    function _delayOf(Config memory c, uint64 role) internal pure returns (uint32) {
        return Roles.isDelayed(role) ? c.minDelay : 0;
    }

    function _systemContracts(System memory s) internal pure returns (address[] memory a) {
        a = new address[](14);
        a[0] = address(s.manager);
        a[1] = address(s.reserveToken);
        a[2] = address(s.pbUSD);
        a[3] = address(s.pool);
        a[4] = address(s.treasury);
        a[5] = address(s.verifier);
        a[6] = address(s.delegations);
        a[7] = address(s.policy);
        a[8] = address(s.feeOracle);
        a[9] = address(s.tank);
        a[10] = address(s.ledger);
        a[11] = address(s.resultOracle);
        a[12] = address(s.prizePool);
        a[13] = address(s.gateway);
    }

    function _defaultConfig(address deployer, address[] memory validators) internal pure returns (Config memory c) {
        c.bootstrapAdmin = deployer;
        for (uint256 i = 0; i < c.holders.length; ++i) {
            c.holders[i] = deployer;
        }
        c.minDelay = 1 hours;
        c.mintLimit = 1_000_000e6;
        c.redeemLimit = 1_000_000e6;
        // free actions per day, actions per day, discount
        c.tiers[0] = IAccountPolicy.Tier(3, 200, 0);
        c.tiers[1] = IAccountPolicy.Tier(10, 500, 2_000);
        c.tiers[2] = IAccountPolicy.Tier(25, 1_000, 5_000);
        c.tiers[3] = IAccountPolicy.Tier(100, 5_000, 10_000);
        c.rate = 300e6;
        c.markupBps = 1_000;
        c.prices[0] = FeeOracle.Price(0.1e6, true); // Hatch
        c.prices[1] = FeeOracle.Price(0.05e6, true); // Train
        c.prices[2] = FeeOracle.Price(0.1e6, true); // Enter
        c.prices[3] = FeeOracle.Price(1e6, false); // EnergyRefill: a purchase, never free
        c.prices[4] = FeeOracle.Price(0.05e6, false); // Transfer
        c.prices[5] = FeeOracle.Price(0.05e6, false); // Redeem
        c.prices[6] = FeeOracle.Price(0.05e6, true); // Delegate
        c.tankLimits = IGasTank.Limits({
            maxGasPrice: 30 gwei, maxPerTx: 0.01 ether, dailyBudget: 0.5 ether, dailyFreeBudget: 0.2 ether
        });
        c.validators = validators;
        c.threshold = validators.length / 2 + 1;
        c.challengePeriod = 1 hours;
        // Calibrated in test/GasAccuracy.t.sol and with real receipts in script/e2e-anvil.sh
        c.baseGas = 55_600;
        c.paidGas = 43_000;
        c.sessionGas = 21_000;
    }

    function _rule(address target, uint64 role, bytes4 a) private pure returns (Rule memory r) {
        r = Rule(target, role, new bytes4[](1));
        r.selectors[0] = a;
    }

    function _rule(address target, uint64 role, bytes4 a, bytes4 b) private pure returns (Rule memory r) {
        r = Rule(target, role, new bytes4[](2));
        (r.selectors[0], r.selectors[1]) = (a, b);
    }
}
