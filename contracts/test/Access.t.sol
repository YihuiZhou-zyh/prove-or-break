// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IAccessManager} from "@openzeppelin/contracts/access/manager/IAccessManager.sol";
import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {Base} from "./Base.t.sol";
import {Roles} from "../src/lib/Roles.sol";
import {Module} from "../src/Module.sol";
import {PetAccessManager} from "../src/PetAccessManager.sol";
import {PetGateway} from "../src/PetGateway.sol";
import {MockUSD} from "../src/MockUSD.sol";
import {IPbUSD} from "../src/interfaces/IPbUSD.sol";
import {IGasTank} from "../src/interfaces/IGasTank.sol";
import {IIntentVerifier} from "../src/interfaces/IIntentVerifier.sol";
import {IDelegationRegistry} from "../src/interfaces/IDelegationRegistry.sol";
import {IPetGateway} from "../src/interfaces/IPetGateway.sol";
import "../src/interfaces/Intents.sol";

/// @notice Rules 11 (permissions), 12 (no proxies), 18 (forbidden opcodes), 20 (role matrix).
contract AccessTest is Base {
    enum Kind {
        Unknown,
        Public, // open on purpose, protects itself
        Role, // restricted to one role
        PoolOnly, // PbUSD: only ReservePool, no role can get there
        MinterOnly, // MockUSD
        AuthorityOnly, // setAuthority: only PetAccessManager itself
        AdminOnly, // PetAccessManager's own settings
        Disabled,
        Submitter // gateway: relayer or the user named in the intent
    }

    struct Expect {
        Kind kind;
        uint64 role;
    }

    struct Fn {
        address target;
        bytes4 selector;
        string name;
    }

    /// @dev Written by hand and on purpose not derived from Deployer._rules().
    mapping(address target => mapping(bytes32 name => Expect)) private _expect;
    Fn[] private _fns;

    function setUp() public override {
        super.setUp();
        _writeExpectations();
        _enumerate("PetAccessManager", address(s.manager));
        _enumerate("MockUSD", address(s.reserveToken));
        _enumerate("PbUSD", address(s.pbUSD));
        _enumerate("ReservePool", address(s.pool));
        _enumerate("Treasury", address(s.treasury));
        _enumerate("IntentVerifier", address(s.verifier));
        _enumerate("DelegationRegistry", address(s.delegations));
        _enumerate("AccountPolicy", address(s.policy));
        _enumerate("FeeOracle", address(s.feeOracle));
        _enumerate("GasTank", address(s.tank));
        _enumerate("ActionLedger", address(s.ledger));
        _enumerate("ResultOracle", address(s.resultOracle));
        _enumerate("PrizePool", address(s.prizePool));
        _enumerate("PetGateway", address(s.gateway));
    }

    function _set(address target, string memory name, Kind kind) private {
        _expect[target][keccak256(bytes(name))] = Expect(kind, 0);
    }

    function _role(address target, string memory name, uint64 role) private {
        _expect[target][keccak256(bytes(name))] = Expect(Kind.Role, role);
    }

    function _writeExpectations() private {
        address t = address(s.manager);
        string[9] memory adminFns = [
            "labelRole",
            "grantRole",
            "revokeRole",
            "setRoleAdmin",
            "setGrantDelay",
            "setTargetFunctionRole",
            "setTargetAdminDelay",
            "setTargetClosed",
            "updateAuthority"
        ];
        for (uint256 i = 0; i < adminFns.length; ++i) {
            _set(t, adminFns[i], Kind.AdminOnly);
        }
        _set(t, "setRoleGuardian", Kind.Disabled);
        _set(t, "multicall", Kind.Disabled);
        _set(t, "schedule", Kind.Public);
        _set(t, "execute", Kind.Public);
        _set(t, "cancel", Kind.Public);
        _set(t, "consumeScheduledOp", Kind.Public);
        _set(t, "renounceRole", Kind.Public);

        address[2] memory tokens = [address(s.reserveToken), address(s.pbUSD)];
        for (uint256 i = 0; i < 2; ++i) {
            _set(tokens[i], "approve", Kind.Public);
            _set(tokens[i], "transfer", Kind.Public);
            _set(tokens[i], "transferFrom", Kind.Public);
        }
        _set(address(s.reserveToken), "mint", Kind.MinterOnly);
        _set(address(s.pbUSD), "permit", Kind.Public);
        _set(address(s.pbUSD), "mint", Kind.PoolOnly);
        _set(address(s.pbUSD), "burnWithFee", Kind.PoolOnly);

        t = address(s.pool);
        _set(t, "deposit", Kind.Public);
        _set(t, "redeem", Kind.Public);
        _role(t, "setRedeemFee", Roles.PRICING);
        _role(t, "lowerLimits", Roles.LIMITS_LOWER);
        _role(t, "raiseLimits", Roles.LIMITS_RAISE);

        _role(address(s.treasury), "withdraw", Roles.TREASURY);

        t = address(s.verifier);
        _set(t, "cancelNonces", Kind.Public);
        _set(t, "cancelNoncesBySig", Kind.Public);
        _role(t, "verifyAction", Roles.GATEWAY);
        _role(t, "verifyTransfer", Roles.GATEWAY);
        _role(t, "verifyRedeem", Roles.GATEWAY);
        _role(t, "verifyClaim", Roles.GATEWAY);
        _role(t, "verifyDelegate", Roles.GATEWAY);

        t = address(s.delegations);
        _set(t, "setSession", Kind.Public);
        _set(t, "revokeSession", Kind.Public);
        _role(t, "setSessionBySig", Roles.GATEWAY);
        _role(t, "spend", Roles.GATEWAY);

        t = address(s.policy);
        _role(t, "blacklist", Roles.COMPLIANCE);
        _role(t, "unblacklist", Roles.COMPLIANCE);
        _role(t, "protect", Roles.ADMIN);
        _role(t, "setVip", Roles.VIP_MANAGER);
        _role(t, "setTier", Roles.PRICING);
        _role(t, "setMinInterval", Roles.PRICING);
        _role(t, "consume", Roles.GATEWAY);

        t = address(s.feeOracle);
        _role(t, "setRate", Roles.RATE);
        _role(t, "setPrice", Roles.PRICING);
        _role(t, "setMarkup", Roles.PRICING);

        t = address(s.tank);
        _role(t, "reimburse", Roles.GATEWAY);
        _role(t, "setLimits", Roles.TANK);
        _role(t, "withdraw", Roles.TANK);

        _role(address(s.ledger), "record", Roles.GATEWAY);

        t = address(s.resultOracle);
        _set(t, "submitResult", Kind.Public);
        _role(t, "veto", Roles.RESULT_VETO);
        _role(t, "setValidators", Roles.RESULT_ADMIN);
        _role(t, "setChallengePeriod", Roles.RESULT_ADMIN);

        t = address(s.prizePool);
        _set(t, "fund", Kind.Public);
        _set(t, "claim", Kind.Public);

        t = address(s.gateway);
        _set(t, "executeAction", Kind.Submitter);
        _set(t, "executeTransfer", Kind.Submitter);
        _set(t, "executeRedeem", Kind.Submitter);
        _set(t, "executeClaim", Kind.Submitter);
        _set(t, "executeDelegate", Kind.Submitter);
        _role(t, "setGasOverheads", Roles.TANK);

        address[6] memory pausable = [
            address(s.pool),
            address(s.policy),
            address(s.tank),
            address(s.resultOracle),
            address(s.prizePool),
            address(s.gateway)
        ];
        for (uint256 i = 0; i < pausable.length; ++i) {
            _role(pausable[i], "pause", Roles.GUARDIAN);
            _role(pausable[i], "unpause", Roles.ADMIN);
        }

        address[11] memory managed = [
            address(s.pool),
            address(s.treasury),
            address(s.verifier),
            address(s.delegations),
            address(s.policy),
            address(s.feeOracle),
            address(s.tank),
            address(s.ledger),
            address(s.resultOracle),
            address(s.prizePool),
            address(s.gateway)
        ];
        for (uint256 i = 0; i < managed.length; ++i) {
            _set(managed[i], "setAuthority", Kind.AuthorityOnly);
        }
    }

    /// @dev Read every non-view function from the compiler output, so a new function cannot be forgotten.
    function _enumerate(string memory name, address target) private {
        string memory json = vm.readFile(string.concat("out/", name, ".sol/", name, ".json"));
        string[] memory signatures = vm.parseJsonKeys(json, ".methodIdentifiers");
        for (uint256 i = 0;; ++i) {
            string memory item = string.concat(".abi[", vm.toString(i), "]");
            if (!vm.keyExistsJson(json, item)) break;
            if (!_eq(vm.parseJsonString(json, string.concat(item, ".type")), "function")) continue;
            string memory mut = vm.parseJsonString(json, string.concat(item, ".stateMutability"));
            string memory fn = vm.parseJsonString(json, string.concat(item, ".name"));
            // setRoleGuardian and multicall are "pure" here because we made them revert; they count as disabled
            if ((_eq(mut, "view") || _eq(mut, "pure")) && _expect[target][keccak256(bytes(fn))].kind != Kind.Disabled) {
                continue;
            }
            uint256 matches = 0;
            for (uint256 j = 0; j < signatures.length; ++j) {
                if (vm.indexOf(signatures[j], string.concat(fn, "(")) == 0) {
                    _fns.push(Fn(target, bytes4(keccak256(bytes(signatures[j]))), fn));
                    ++matches;
                }
            }
            assertEq(matches, 1, string.concat("overloaded or missing: ", fn));
        }
    }

    function _eq(string memory a, string memory b) private pure returns (bool) {
        return keccak256(bytes(a)) == keccak256(bytes(b));
    }

    /// @dev Call with all-zero arguments; they decode for every function we have.
    function _try(address caller, Fn memory f) private returns (bool ok, bytes4 err, bytes memory ret) {
        uint256 snapshot = vm.snapshotState();
        vm.prank(caller);
        (ok, ret) = f.target.call(bytes.concat(f.selector, new bytes(32 * 16)));
        err = ret.length >= 4 ? bytes4(ret) : bytes4(0);
        vm.revertToState(snapshot);
    }

    function test_R20_everyStateChangingFunctionIsClassified() public view {
        assertEq(_fns.length, 92, "function count changed: review the table");
        for (uint256 i = 0; i < _fns.length; ++i) {
            Expect memory e = _expect[_fns[i].target][keccak256(bytes(_fns[i].name))];
            assertTrue(e.kind != Kind.Unknown, string.concat("unclassified: ", _fns[i].name));
        }
    }

    function test_R20_strangersAreRejectedEverywhere() public {
        for (uint256 i = 0; i < _fns.length; ++i) {
            Fn memory f = _fns[i];
            Kind kind = _expect[f.target][keccak256(bytes(f.name))].kind;
            if (kind == Kind.Public && f.target != address(s.manager)) continue;
            (bool ok, bytes4 err, bytes memory ret) = _try(stranger, f);
            assertFalse(ok, f.name);
            if (kind == Kind.Role || kind == Kind.AuthorityOnly) {
                assertEq(
                    ret, abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, stranger), f.name
                );
            } else if (kind == Kind.PoolOnly) {
                assertEq(err, IPbUSD.OnlyReservePool.selector, f.name);
            } else if (kind == Kind.MinterOnly) {
                assertEq(err, MockUSD.OnlyMinter.selector, f.name);
            } else if (kind == Kind.AdminOnly) {
                assertEq(err, IAccessManager.AccessManagerUnauthorizedAccount.selector, f.name);
            } else if (kind == Kind.Submitter) {
                assertEq(err, IPetGateway.NotAuthorisedSubmitter.selector, f.name);
            }
        }
    }

    /// @dev Every role holder x every function.
    function test_R20_roleFunctionMatrix() public {
        address[] memory holders = new address[](14);
        holders[0] = admin;
        holders[1] = guardian;
        holders[2] = pricing;
        holders[3] = rateSetter;
        holders[4] = tankManager;
        holders[5] = treasurer;
        holders[6] = limitsRaiser;
        holders[7] = limitsLowerer;
        holders[8] = compliance;
        holders[9] = vipManager;
        holders[10] = resultAdmin;
        holders[11] = resultVeto;
        holders[12] = relayer;
        holders[13] = address(s.gateway);

        uint256 allowed = 0;
        for (uint64 r = 0; r < 14; ++r) {
            for (uint256 i = 0; i < _fns.length; ++i) {
                Fn memory f = _fns[i];
                Expect memory e = _expect[f.target][keccak256(bytes(f.name))];
                string memory label = string.concat(vm.toString(r), " x ", f.name);
                (, bytes4 err,) = _try(holders[r], f);

                if (e.kind == Kind.Role) {
                    (bool immediate, uint32 delay) = s.manager.canCall(holders[r], f.target, f.selector);
                    bool mine = e.role == r;
                    bool delayed = Roles.isDelayed(r);
                    assertEq(immediate, mine && !delayed, label);
                    assertEq(delay, mine && delayed ? cfg.minDelay : 0, label);
                    if (!mine) assertEq(err, IAccessManaged.AccessManagedUnauthorized.selector, label);
                    else if (delayed) assertEq(err, IAccessManager.AccessManagerNotScheduled.selector, label);
                    else assertTrue(err != IAccessManaged.AccessManagedUnauthorized.selector, label);
                    if (mine) ++allowed;
                } else if (e.kind == Kind.AdminOnly) {
                    assertEq(
                        err,
                        r == Roles.ADMIN
                            ? IAccessManager.AccessManagerNotScheduled.selector
                            : IAccessManager.AccessManagerUnauthorizedAccount.selector,
                        label
                    );
                } else if (e.kind == Kind.PoolOnly) {
                    assertEq(err, IPbUSD.OnlyReservePool.selector, label);
                } else if (e.kind == Kind.AuthorityOnly) {
                    assertEq(err, IAccessManaged.AccessManagedUnauthorized.selector, label);
                }
            }
        }
        assertEq(allowed, 41, "each restricted function belongs to exactly one role");
    }

    // ---- PetAccessManager's own rules ----

    function _scheduleAs(address who, address target, bytes memory data) private {
        vm.prank(who);
        s.manager.schedule(target, data, 0);
    }

    function test_R11_sensitiveRolesCannotSkipTheDelay() public {
        bytes memory data = abi.encodeCall(s.manager.grantRole, (Roles.TANK, stranger, cfg.minDelay - 1));
        _scheduleAs(admin, address(s.manager), data);
        vm.warp(block.timestamp + cfg.minDelay);
        vm.prank(admin);
        vm.expectRevert(
            abi.encodeWithSelector(PetAccessManager.DelayTooShort.selector, Roles.TANK, cfg.minDelay - 1, cfg.minDelay)
        );
        s.manager.grantRole(Roles.TANK, stranger, cfg.minDelay - 1);
    }

    function test_R11_adminHandoverTakesTwoSteps() public {
        address next = makeAddr("nextAdmin");
        bytes memory revokeOld = abi.encodeCall(s.manager.revokeRole, (Roles.ADMIN, admin));
        _scheduled(admin, address(s.manager), abi.encodeCall(s.manager.grantRole, (Roles.ADMIN, next, cfg.minDelay)));
        assertEq(s.manager.adminCount(), 2);
        _scheduled(next, address(s.manager), revokeOld); // the new admin proves it has control
        (bool isAdmin,) = s.manager.hasRole(Roles.ADMIN, admin);
        assertFalse(isAdmin);
        assertEq(s.manager.adminCount(), 1);
    }

    function test_R11_lastAdminCannotDisappear() public {
        vm.prank(admin);
        vm.expectRevert(PetAccessManager.LastAdmin.selector);
        s.manager.renounceRole(Roles.ADMIN, admin);
    }

    function test_R11_guardianCancelsEvenAdminOperations() public {
        bytes memory data = abi.encodeCall(s.manager.grantRole, (Roles.GATEWAY, stranger, 0));
        _scheduleAs(admin, address(s.manager), data);
        vm.prank(guardian);
        s.manager.cancel(admin, address(s.manager), data);
        vm.warp(block.timestamp + cfg.minDelay);
        vm.prank(admin);
        vm.expectPartialRevert(IAccessManager.AccessManagerNotScheduled.selector);
        s.manager.grantRole(Roles.GATEWAY, stranger, 0);

        data = abi.encodeCall(s.treasury.withdraw, (stranger, 1));
        _scheduleAs(treasurer, address(s.treasury), data);
        vm.prank(stranger);
        vm.expectPartialRevert(IAccessManager.AccessManagerUnauthorizedCancel.selector);
        s.manager.cancel(treasurer, address(s.treasury), data);
        vm.prank(guardian);
        s.manager.cancel(treasurer, address(s.treasury), data);
    }

    function test_R11_guardianCannotBlockItsOwnRemovalOrMoveAnything() public {
        bytes memory data = abi.encodeCall(s.manager.revokeRole, (Roles.GUARDIAN, guardian));
        _scheduleAs(admin, address(s.manager), data);
        vm.prank(guardian);
        vm.expectRevert(PetAccessManager.GuardianCannotBlockOwnRemoval.selector);
        s.manager.cancel(admin, address(s.manager), data);
        vm.warp(block.timestamp + cfg.minDelay);
        vm.prank(admin);
        s.manager.revokeRole(Roles.GUARDIAN, guardian);
        (bool isGuardian,) = s.manager.hasRole(Roles.GUARDIAN, guardian);
        assertFalse(isGuardian);
    }

    function test_R11_guardianPausesButCannotUnpause() public {
        vm.startPrank(guardian);
        s.gateway.pause();
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, guardian));
        s.gateway.unpause();
        vm.stopPrank();
        _scheduled(admin, address(s.gateway), abi.encodeCall(s.gateway.unpause, ()));
        assertFalse(s.gateway.paused());
    }

    function test_treasuryWithdrawalIsDelayed() public {
        vm.prank(alice);
        s.pool.redeem(100e6, alice, 0); // 0.3 pbUSD fee
        bytes memory data = abi.encodeCall(s.treasury.withdraw, (bob, 0.3e6));
        vm.prank(treasurer);
        vm.expectPartialRevert(IAccessManager.AccessManagerNotScheduled.selector);
        _call(address(s.treasury), data);
        _scheduled(treasurer, address(s.treasury), data);
        assertEq(s.pbUSD.balanceOf(bob), 1_000.3e6);
    }

    function test_settingsLogOldAndNewValueAndActor() public {
        bytes memory data = abi.encodeCall(s.pool.setRedeemFee, (50));
        _scheduleAs(pricing, address(s.pool), data);
        vm.warp(block.timestamp + cfg.minDelay);
        vm.expectEmit(address(s.pool));
        emit Module.ParameterChanged("redeemFeeBps", 30, 50, pricing);
        vm.prank(pricing);
        s.pool.setRedeemFee(50);
    }

    // ---- a gateway gone bad ----

    /// @dev This contract gets the GATEWAY role and a colluding relayer, while users have unlimited approvals to the
    ///      real gateway. The damage must stay within the modules' own caps.
    function test_maliciousGatewayIsContainedByTheModules() public {
        _approveGateway(alice);
        _approveGateway(bob);
        (bytes32[] memory proof,) = _finalRound(1, 50e6, 60e6);
        _scheduled(admin, address(s.manager), abi.encodeCall(s.manager.grantRole, (Roles.GATEWAY, address(this), 0)));
        uint256 supply = s.pbUSD.totalSupply();
        uint256 reserves = s.pool.reserves();

        // 1. no forged intents, for money or for session keys
        Transfer memory t = _transferIntent(alice, address(this), 1_000e6);
        bytes memory forged = _sig(bobKey, t);
        vm.expectPartialRevert(IIntentVerifier.InvalidSigner.selector);
        s.verifier.verifyTransfer(t, forged);
        Delegate memory d = _delegateIntent(alice, address(this), 15, 1_000e6);
        forged = _sig(bobKey, d);
        vm.expectPartialRevert(IDelegationRegistry.InvalidGrantSignature.selector);
        s.delegations.setSessionBySig(d, forged);
        // 2. a real, signed intent can be consumed once, but gives no access to the money
        bytes memory genuine = _sig(aliceKey, t);
        s.verifier.verifyTransfer(t, genuine);
        vm.expectPartialRevert(IIntentVerifier.InvalidNonce.selector);
        s.verifier.verifyTransfer(t, genuine);
        vm.expectRevert();
        s.pbUSD.transferFrom(alice, address(this), 1);
        // 3. no minting, no burning, no prize redirection
        vm.expectRevert(abi.encodeWithSelector(IPbUSD.OnlyReservePool.selector, address(this)));
        s.pbUSD.mint(address(this), 1);
        s.prizePool.claim(1, alice, 50e6, proof);
        assertEq(s.pbUSD.balanceOf(alice), 1_050e6);
        // 4. the tank pays registered relayers only, at most one daily budget per day
        vm.expectRevert(abi.encodeWithSelector(IGasTank.NotRelayer.selector, address(this)));
        s.tank.reimburse(payable(address(this)), 1e6, false);
        uint256 budget = s.tank.limits().dailyBudget;
        vm.warp((block.timestamp / 1 days + 1) * 1 days);
        for (uint256 day = 1; day <= 3; ++day) {
            uint256 tankBefore = address(s.tank).balance;
            for (uint256 i = 0; i < 100; ++i) {
                try s.tank.reimburse(payable(relayer), type(uint256).max, i % 2 == 0) {} catch {}
            }
            assertLe(tankBefore - address(s.tank).balance, budget);
            vm.warp(block.timestamp + 1 days);
        }

        assertEq(s.pbUSD.totalSupply(), supply);
        assertEq(s.pool.reserves(), reserves);
        assertEq(s.pbUSD.balanceOf(address(this)), 0);
    }

    /// @dev Replacing the gateway: nonces live in IntentVerifier, so used intents stay used.
    function test_replacedGatewayKeepsReplayProtection() public {
        Action memory a = _action(alice, KIND_TRAIN);
        a.deadline = type(uint256).max;
        bytes memory sig = _sig(aliceKey, a);
        _relay(a, sig);

        PetGateway next = new PetGateway(
            address(s.manager),
            PetGateway.Modules(
                s.gateway.pbUSD(),
                s.pool,
                address(s.treasury),
                s.verifier,
                s.delegations,
                s.policy,
                s.feeOracle,
                s.tank,
                s.ledger,
                s.prizePool
            ),
            1,
            1,
            1
        );
        address m = address(s.manager);
        _scheduled(admin, m, abi.encodeCall(s.manager.grantRole, (Roles.GATEWAY, address(next), 0)));
        _scheduled(admin, m, abi.encodeCall(s.manager.revokeRole, (Roles.GATEWAY, address(s.gateway))));

        vm.startPrank(relayer);
        vm.expectRevert(abi.encodeWithSelector(IIntentVerifier.InvalidNonce.selector, alice, 1, 0));
        next.executeAction(a, sig, noPermit);
        a = _action(alice, KIND_TRAIN);
        sig = _sig(aliceKey, a);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, address(s.gateway)));
        s.gateway.executeAction(a, sig, noPermit);
        next.executeAction(a, sig, noPermit);
    }

    // ---- rules 12 and 18 ----

    /// @dev Walk the deployed bytecode. No DELEGATECALL also means: no proxy, nothing upgradable.
    function test_R12_R18_noForbiddenOpcodesAndUnder24KB() public view {
        address[] memory all = _systemContracts(s);
        for (uint256 c = 0; c < all.length; ++c) {
            bytes memory code = all[c].code;
            assertLe(code.length, 24_576);
            // the last two bytes give the length of the metadata, which is data and not code
            uint256 end = code.length - 2 - (uint256(uint8(code[code.length - 2])) << 8 | uint8(code[code.length - 1]));
            for (uint256 i = 0; i < end; ++i) {
                uint8 op = uint8(code[i]);
                assertTrue(op != 0xf4, "DELEGATECALL");
                assertTrue(op != 0xf2, "CALLCODE");
                assertTrue(op != 0xff, "SELFDESTRUCT");
                assertTrue(op != 0x32, "ORIGIN");
                assertTrue(op != 0x44, "PREVRANDAO");
                assertTrue(op != 0x40, "BLOCKHASH");
                assertTrue(op != 0x4a, "BLOBBASEFEE"); // not supported by chain 945
                if (op >= 0x60 && op <= 0x7f) i += op - 0x5f;
            }
        }
    }
}
