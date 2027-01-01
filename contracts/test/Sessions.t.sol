// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Base} from "./Base.t.sol";
import {Roles} from "../src/lib/Roles.sol";
import {IDelegationRegistry} from "../src/interfaces/IDelegationRegistry.sol";
import {IIntentVerifier} from "../src/interfaces/IIntentVerifier.sol";
import {IPetGateway} from "../src/interfaces/IPetGateway.sol";
import {IAccountPolicy} from "../src/interfaces/IAccountPolicy.sol";
import "../src/interfaces/Intents.sol";

/// @notice Rules 16 (session keys) and 17 (leftover approvals).
contract SessionsTest is Base {
    uint256 constant TRAIN_AND_REFILL = (1 << KIND_TRAIN) | (1 << KIND_ENERGY_REFILL);

    function setUp() public override {
        super.setUp();
        _approveGateway(alice);
    }

    function _grant(uint256 kinds, uint256 limit) private {
        vm.prank(alice);
        s.delegations.setSession(sessionKey, kinds, limit, block.timestamp + 1 days);
    }

    function _sessionAction(uint8 kind) private view returns (Action memory a, bytes memory sig) {
        a = _action(alice, kind);
        sig = _sig(sessionPk, a);
    }

    function test_R16_sessionKeyActsForTheUserWithinItsLimit() public {
        _grant(TRAIN_AND_REFILL, 2e6);
        (Action memory a, bytes memory sig) = _sessionAction(KIND_ENERGY_REFILL);
        _relay(a, sig);
        IDelegationRegistry.Session memory left = s.delegations.session(alice, sessionKey);
        assertEq(s.pbUSD.balanceOf(alice), 1_000e6 - (2e6 - left.remaining));
        assertEq(_nonce(alice), 1, "the nonce belongs to the user");
        assertEq(_nonce(sessionKey), 0);
    }

    function test_R16_overLimitIsRejected() public {
        _grant(TRAIN_AND_REFILL, 1e6 - 1);
        (Action memory a, bytes memory sig) = _sessionAction(KIND_ENERGY_REFILL);
        vm.expectPartialRevert(IDelegationRegistry.SessionLimitExceeded.selector);
        _relay(a, sig);
    }

    function test_R16_limitIsATotalNotPerAction() public {
        _grant(TRAIN_AND_REFILL, 2.5e6);
        vm.txGasPrice(1 gwei); // fee = base price = 1 pbUSD
        for (uint256 i = 0; i < 2; ++i) {
            (Action memory a, bytes memory sig) = _sessionAction(KIND_ENERGY_REFILL);
            _relay(a, sig);
            _tick();
        }
        (Action memory b, bytes memory sig2) = _sessionAction(KIND_ENERGY_REFILL);
        vm.expectRevert(
            abi.encodeWithSelector(IDelegationRegistry.SessionLimitExceeded.selector, alice, sessionKey, 0.5e6, 1e6)
        );
        _relay(b, sig2);
    }

    function test_R16_wrongKindIsRejectedEvenWhenFree() public {
        _grant(1 << KIND_TRAIN, 10e6);
        (Action memory a, bytes memory sig) = _sessionAction(KIND_HATCH);
        vm.expectRevert(
            abi.encodeWithSelector(IDelegationRegistry.SessionKindNotAllowed.selector, alice, sessionKey, KIND_HATCH)
        );
        _relay(a, sig);
    }

    /// @dev The mode is part of what was signed. Changing maxFee changes the recovered signer.
    function test_R16_freeIntentCannotBeTurnedIntoAPaidOne() public {
        _grant(TRAIN_AND_REFILL, 10e6);
        (Action memory a, bytes memory sig) = _sessionAction(KIND_TRAIN);
        assertEq(a.maxFee, 0);
        a.maxFee = 5e6;
        vm.expectPartialRevert(IDelegationRegistry.SessionNotActive.selector);
        _relay(a, sig);
        // a session key's own free intent is free for its allowance too, and is refused once the quota is gone
        for (uint256 i = 0; i < 3; ++i) {
            (a, sig) = _sessionAction(KIND_TRAIN);
            _relay(a, sig);
            _tick();
        }
        assertEq(s.delegations.session(alice, sessionKey).remaining, 10e6);
        (a, sig) = _sessionAction(KIND_TRAIN);
        vm.expectRevert(abi.encodeWithSelector(IPetGateway.FreeActionUnavailable.selector, alice));
        _relay(a, sig);
        assertEq(s.pbUSD.balanceOf(alice), 1_000e6);
    }

    function test_R16_expiredKeyIsRejected() public {
        _grant(TRAIN_AND_REFILL, 10e6);
        vm.warp(block.timestamp + 1 days + 1);
        (Action memory a, bytes memory sig) = _sessionAction(KIND_TRAIN);
        vm.expectRevert(abi.encodeWithSelector(IDelegationRegistry.SessionNotActive.selector, alice, sessionKey));
        _relay(a, sig);
    }

    function test_R16_revocationIsImmediate() public {
        _grant(TRAIN_AND_REFILL, 10e6);
        (Action memory a, bytes memory sig) = _sessionAction(KIND_TRAIN); // signed before the revocation
        vm.prank(alice);
        s.delegations.revokeSession(sessionKey);
        vm.expectRevert(abi.encodeWithSelector(IDelegationRegistry.SessionNotActive.selector, alice, sessionKey));
        _relay(a, sig);
    }

    function test_R16_unknownKeyIsRejected() public {
        Action memory a = _action(alice, KIND_TRAIN);
        bytes memory sig = _sig(bobKey, a);
        vm.expectRevert(abi.encodeWithSelector(IDelegationRegistry.SessionNotActive.selector, alice, bob));
        _relay(a, sig);
    }

    function test_R16_sessionKeyCannotTransferRedeemClaimOrDelegate() public {
        (bytes32[] memory proof,) = _finalRound(1, 50e6, 60e6);
        _grant(15, 1_000e6);
        bytes memory wrongSigner = abi.encodeWithSelector(IIntentVerifier.InvalidSigner.selector, alice, sessionKey);

        Transfer memory t = _transferIntent(alice, sessionKey, 1e6);
        bytes memory sig = _sig(sessionPk, t);
        vm.startPrank(relayer);
        vm.expectRevert(wrongSigner);
        s.gateway.executeTransfer(t, sig, noPermit);

        Redeem memory r = _redeemIntent(alice, sessionKey, 1e6);
        sig = _sig(sessionPk, r);
        vm.expectRevert(wrongSigner);
        s.gateway.executeRedeem(r, sig, noPermit);

        Claim memory c = _claimIntent(alice, sessionKey, 1, 50e6);
        sig = _sig(sessionPk, c);
        vm.expectRevert(wrongSigner);
        s.gateway.executeClaim(c, proof, sig, noPermit);

        Delegate memory d = _delegateIntent(alice, bob, 15, 1_000e6);
        sig = _sig(sessionPk, d);
        vm.expectRevert(wrongSigner);
        s.gateway.executeDelegate(d, sig, noPermit);
    }

    function test_R16_gaslessGrantAndRevoke() public {
        Delegate memory d = _delegateIntent(alice, sessionKey, TRAIN_AND_REFILL, 5e6);
        bytes memory sig = _sig(aliceKey, d);
        vm.prank(relayer);
        s.gateway.executeDelegate(d, sig, noPermit);
        _tick();
        assertEq(s.delegations.session(alice, sessionKey).remaining, 5e6);

        d = _delegateIntent(alice, sessionKey, 0, 0);
        sig = _sig(aliceKey, d);
        vm.prank(relayer);
        s.gateway.executeDelegate(d, sig, noPermit);
        assertEq(s.delegations.session(alice, sessionKey).kinds, 0);
    }

    /// @dev Even a gateway gone bad cannot plant keys or bring back a revoked grant.
    function test_R16_registryChecksGrantsItself() public {
        Delegate memory d = _delegateIntent(alice, sessionKey, TRAIN_AND_REFILL, 5e6);
        bytes memory sig = _sig(aliceKey, d);
        vm.prank(relayer);
        s.gateway.executeDelegate(d, sig, noPermit);
        vm.prank(alice);
        s.delegations.revokeSession(sessionKey);

        _scheduled(admin, address(s.manager), abi.encodeCall(s.manager.grantRole, (Roles.GATEWAY, address(this), 0)));
        d.deadline = type(uint256).max;
        sig = _sig(aliceKey, d);
        vm.expectRevert(abi.encodeWithSelector(IDelegationRegistry.StaleGrant.selector, alice, 0));
        s.delegations.setSessionBySig(d, sig);

        d.nonce = 1;
        sig = _sig(bobKey, d);
        vm.expectRevert(abi.encodeWithSelector(IDelegationRegistry.InvalidGrantSignature.selector, alice, bob));
        s.delegations.setSessionBySig(d, sig);
    }

    function test_R16_badSessionsAreRefused() public {
        vm.startPrank(alice);
        uint256 t = block.timestamp;
        vm.expectRevert(IDelegationRegistry.BadSession.selector);
        s.delegations.setSession(address(0), 1, 1, t + 1);
        vm.expectRevert(IDelegationRegistry.BadSession.selector);
        s.delegations.setSession(alice, 1, 1, t + 1);
        vm.expectRevert(IDelegationRegistry.BadSession.selector);
        s.delegations.setSession(bob, 16, 1, t + 1);
        vm.expectRevert(IDelegationRegistry.BadSession.selector);
        s.delegations.setSession(bob, 1, uint256(type(uint128).max) + 1, t + 1);
        vm.expectRevert(IDelegationRegistry.BadSession.selector);
        s.delegations.setSession(bob, 1, 1, t);
        vm.expectRevert(IDelegationRegistry.BadSession.selector);
        s.delegations.setSession(bob, 1, 1, t + 91 days);
    }

    function test_R16_R19_blacklistedSessionKeyIsRejected() public {
        _grant(TRAIN_AND_REFILL, 10e6);
        _blacklist(sessionKey);
        (Action memory a, bytes memory sig) = _sessionAction(KIND_TRAIN);
        vm.expectRevert(abi.encodeWithSelector(IAccountPolicy.AccountBlocked.selector, sessionKey));
        _relay(a, sig);

        Delegate memory d = _delegateIntent(alice, sessionKey, 1, 1e6);
        sig = _sig(aliceKey, d);
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(IAccountPolicy.AccountBlocked.selector, sessionKey));
        s.gateway.executeDelegate(d, sig, noPermit);
    }

    // ---- rule 17 ----

    /// @dev Alice left an unlimited approval. Nothing but her own signature can use it.
    function test_R17_unlimitedApprovalIsUselessWithoutTheOwnersSignature() public {
        address[4] memory attackers = [relayer, admin, tankManager, bob];
        Transfer memory t = _transferIntent(alice, bob, 1_000e6);
        bytes memory sig = _sig(bobKey, t);
        for (uint256 i = 0; i < 4; ++i) {
            vm.prank(attackers[i]);
            vm.expectRevert();
            s.gateway.executeTransfer(t, sig, noPermit);
        }
        assertEq(s.pbUSD.balanceOf(alice), 1_000e6);
    }

    function test_R17_poolOnlyPullsFromTheCaller() public {
        s.reserveToken.mint(alice, 100e6);
        vm.prank(alice);
        s.reserveToken.approve(address(s.pool), NO_LIMIT);
        vm.prank(bob);
        vm.expectRevert(); // bob has no reserve tokens; alice's approval is not touched
        s.pool.deposit(100e6, bob);
        assertEq(s.reserveToken.balanceOf(alice), 100e6);
    }
}
