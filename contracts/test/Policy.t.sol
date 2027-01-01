// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Base} from "./Base.t.sol";
import {Module} from "../src/Module.sol";
import {RollingLimit} from "../src/lib/RollingLimit.sol";
import {IAccountPolicy} from "../src/interfaces/IAccountPolicy.sol";
import {IIntentVerifier} from "../src/interfaces/IIntentVerifier.sol";
import {IGasTank} from "../src/interfaces/IGasTank.sol";
import {IPrizePool} from "../src/interfaces/IPrizePool.sol";
import {IPetGateway} from "../src/interfaces/IPetGateway.sol";
import "../src/interfaces/Intents.sol";

/// @notice Rule 19: the blacklist on every path, and what VIP can and cannot do.
contract PolicyTest is Base {
    function _blocked(address account) private pure returns (bytes memory) {
        return abi.encodeWithSelector(IAccountPolicy.AccountBlocked.selector, account);
    }

    // ---- blacklist ----

    function test_R19_blacklistBlocksActions() public {
        Action memory a = _action(alice, KIND_TRAIN);
        bytes memory sig = _sig(aliceKey, a);
        _blacklist(alice);
        vm.expectRevert(_blocked(alice));
        _relay(a, sig);
        vm.prank(alice);
        vm.expectRevert(_blocked(alice));
        s.gateway.executeAction(a, sig, noPermit);
    }

    function test_R19_blacklistBlocksMinting() public {
        s.reserveToken.mint(alice, 10e6);
        vm.prank(alice);
        s.reserveToken.approve(address(s.pool), 10e6);
        _blacklist(alice);
        vm.prank(alice);
        vm.expectRevert(_blocked(alice));
        s.pool.deposit(10e6, bob);
        vm.expectRevert(_blocked(alice));
        s.pool.deposit(10e6, alice);
    }

    function test_R19_blacklistBlocksRedeemingFromAndTo() public {
        _blacklist(alice);
        vm.prank(alice);
        vm.expectRevert(_blocked(alice));
        s.pool.redeem(10e6, alice, 0);
        vm.prank(bob);
        vm.expectRevert(_blocked(alice));
        s.pool.redeem(10e6, alice, 0);

        _approveGateway(bob);
        Redeem memory r = _redeemIntent(bob, alice, 10e6);
        bytes memory sig = _sig(bobKey, r);
        vm.prank(relayer);
        vm.expectRevert(_blocked(alice));
        s.gateway.executeRedeem(r, sig, noPermit);
    }

    function test_R19_blacklistBlocksTransfersInOutAndAsSpender() public {
        vm.prank(bob);
        s.pbUSD.approve(alice, 10e6);
        _approveGateway(alice);
        _blacklist(alice);

        vm.startPrank(alice);
        vm.expectRevert(_blocked(alice));
        s.pbUSD.transfer(bob, 1);
        vm.expectRevert(_blocked(alice));
        s.pbUSD.transferFrom(bob, stranger, 1);
        vm.stopPrank();
        vm.prank(bob);
        vm.expectRevert(_blocked(alice));
        s.pbUSD.transfer(alice, 1);

        Transfer memory t = _transferIntent(alice, bob, 1e6);
        bytes memory sig = _sig(aliceKey, t);
        vm.prank(relayer);
        vm.expectRevert(_blocked(alice));
        s.gateway.executeTransfer(t, sig, noPermit);
    }

    function test_R19_blacklistBlocksClaimsAndUnblockingRestoresThem() public {
        (bytes32[] memory proofAlice, bytes32[] memory proofBob) = _finalRound(1, 50e6, 60e6);
        _blacklist(alice);
        vm.expectRevert(_blocked(alice));
        s.prizePool.claim(1, alice, 50e6, proofAlice);

        // redirecting somebody else's prize to a blocked account fails too
        _approveGateway(bob);
        Claim memory c = _claimIntent(bob, alice, 1, 60e6);
        bytes memory sig = _sig(bobKey, c);
        vm.prank(relayer);
        vm.expectRevert(_blocked(alice));
        s.gateway.executeClaim(c, proofBob, sig, noPermit);

        vm.prank(compliance);
        s.policy.unblacklist(alice, "cleared");
        s.prizePool.claim(1, alice, 50e6, proofAlice);
        assertEq(s.pbUSD.balanceOf(alice), 1_050e6, "frozen, never taken");
    }

    function test_R19_blacklistBlocksGaslessDelegation() public {
        Delegate memory d = _delegateIntent(alice, sessionKey, 1, 1e6);
        bytes memory sig = _sig(aliceKey, d);
        _blacklist(alice);
        vm.prank(relayer);
        vm.expectRevert(_blocked(alice));
        s.gateway.executeDelegate(d, sig, noPermit);
    }

    /// @dev The dangerous case: redemption fees go to the treasury, so blocking it would brick every redemption.
    function test_R19_systemContractsAdminsAndZeroCannotBeBlacklisted() public {
        address[] memory system = _systemContracts(s);
        vm.startPrank(compliance);
        for (uint256 i = 0; i < system.length; ++i) {
            vm.expectRevert(abi.encodeWithSelector(IAccountPolicy.ProtectedAccount.selector, system[i]));
            s.policy.blacklist(system[i], "x");
        }
        vm.expectRevert(abi.encodeWithSelector(IAccountPolicy.ProtectedAccount.selector, admin));
        s.policy.blacklist(admin, "x");
        vm.expectRevert(abi.encodeWithSelector(IAccountPolicy.ProtectedAccount.selector, address(0)));
        s.policy.blacklist(address(0), "x");
        vm.expectRevert(IAccountPolicy.ReasonRequired.selector);
        s.policy.blacklist(alice, bytes32(0));
    }

    function test_R19_blacklistingOneUserNeverBlocksAnother() public {
        _blacklist(alice);
        vm.prank(bob);
        assertEq(s.pool.redeem(1_000e6, bob, 0), 997e6);
    }

    // ---- VIP privileges ----

    function test_vipGetsMoreFreeActionsADiscountAndNoRateLimit() public {
        _vip(alice, 2);
        (uint256 actions, uint256 free) = s.policy.remainingToday(alice);
        assertEq(actions, 1_000);
        assertEq(free, 25);
        for (uint256 i = 0; i < 2; ++i) {
            Action memory a = _action(alice, KIND_TRAIN); // no _tick() in between
            _relay(a, _sig(aliceKey, a));
        }
        _approveGateway(alice);
        vm.txGasPrice(1 gwei);
        _relayAction(alice, aliceKey, KIND_ENERGY_REFILL);
        assertEq(s.pbUSD.balanceOf(alice), 999.5e6, "50% discount");
    }

    function test_ordinaryUsersHaveADailyLimitAndAMinimumInterval() public {
        IAccountPolicy.Tier memory t = IAccountPolicy.Tier(2, 2, 0);
        _scheduled(pricing, address(s.policy), abi.encodeCall(s.policy.setTier, (0, t)));
        Action memory a = _action(alice, KIND_TRAIN);
        _relay(a, _sig(aliceKey, a));
        a = _action(alice, KIND_TRAIN);
        bytes memory sig = _sig(aliceKey, a);
        vm.expectRevert(abi.encodeWithSelector(IAccountPolicy.TooFrequent.selector, alice, block.timestamp + 1));
        _relay(a, sig);
        _tick();
        _relay(a, sig);
        _tick();
        a = _action(alice, KIND_TRAIN);
        sig = _sig(aliceKey, a);
        vm.expectRevert(abi.encodeWithSelector(IAccountPolicy.DailyActionLimit.selector, alice));
        _relay(a, sig);
    }

    function test_vipKeepsPlayingWhileOrdinaryActionsArePaused() public {
        vm.prank(guardian);
        s.policy.pause();
        _vip(alice, 1);
        _relayAction(alice, aliceKey, KIND_TRAIN);
        Action memory a = _action(bob, KIND_TRAIN);
        bytes memory sig = _sig(bobKey, a);
        vm.expectRevert(IAccountPolicy.OrdinaryActionsPaused.selector);
        _relay(a, sig);
    }

    function test_vipExpires() public {
        vm.prank(vipManager);
        s.policy.setVip(alice, 3, uint64(block.timestamp + 1 days));
        vm.warp(START + 1 days);
        assertEq(s.policy.tierOf(alice), 3);
        vm.warp(START + 1 days + 1);
        assertEq(s.policy.tierOf(alice), 0);
    }

    function test_vipAndTierInputsAreBounded() public {
        vm.startPrank(vipManager);
        vm.expectRevert(abi.encodeWithSelector(IAccountPolicy.BadTier.selector, 4));
        s.policy.setVip(alice, 4, type(uint64).max);
        vm.expectRevert(abi.encodeWithSelector(IAccountPolicy.BadExpiry.selector, uint64(START)));
        s.policy.setVip(alice, 1, uint64(START));
        vm.stopPrank();
        // ordinary users can never be given a discount
        bytes memory data = abi.encodeCall(s.policy.setTier, (0, IAccountPolicy.Tier(3, 200, 1)));
        vm.prank(pricing);
        s.manager.schedule(address(s.policy), data, 0);
        vm.warp(block.timestamp + cfg.minDelay);
        vm.prank(pricing);
        vm.expectRevert(abi.encodeWithSelector(Module.ParameterOutOfBounds.selector, bytes32("discountBps"), 1));
        _call(address(s.policy), data);
    }

    // ---- what VIP never bypasses ----

    function test_R19_vipDoesNotBypassBlacklist() public {
        _vip(alice, 3);
        _blacklist(alice);
        Action memory a = _action(alice, KIND_TRAIN);
        bytes memory sig = _sig(aliceKey, a);
        vm.expectRevert(_blocked(alice));
        _relay(a, sig);
    }

    function test_R19_vipDoesNotBypassSignatureOrNonce() public {
        _vip(alice, 3);
        _approveGateway(alice);
        Transfer memory t = _transferIntent(alice, bob, 1e6);
        bytes memory sig = _sig(bobKey, t);
        vm.startPrank(relayer);
        vm.expectRevert(abi.encodeWithSelector(IIntentVerifier.InvalidSigner.selector, alice, bob));
        s.gateway.executeTransfer(t, sig, noPermit);
        sig = _sig(aliceKey, t);
        s.gateway.executeTransfer(t, sig, noPermit);
        vm.expectRevert(abi.encodeWithSelector(IIntentVerifier.InvalidNonce.selector, alice, 1, 0));
        s.gateway.executeTransfer(t, sig, noPermit);
    }

    function test_R19_vipDoesNotBypassReserveOrMintLimit() public {
        _vip(alice, 3);
        uint256 left = s.pool.mintAvailable();
        s.reserveToken.mint(alice, left + 1);
        vm.startPrank(alice);
        s.reserveToken.approve(address(s.pool), NO_LIMIT);
        vm.expectRevert(abi.encodeWithSelector(RollingLimit.RollingLimitExceeded.selector, left, left + 1));
        s.pool.deposit(left + 1, alice);
        s.pool.deposit(left, alice);
        assertEq(s.pool.reserves(), s.pbUSD.totalSupply());
        assertEq(s.pool.redeem(100e6, alice, 0), 99.7e6, "the redemption fee applies too");
    }

    /// @dev A 100% discount is paid from the free budget. When that is used up, even a VIP pays for gas.
    function test_R19_vipDoesNotBypassTankBudgets() public {
        IGasTank.Limits memory l = s.tank.limits();
        l.dailyBudget = 0.04 ether;
        l.dailyFreeBudget = 0.02 ether;
        _scheduled(tankManager, address(s.tank), abi.encodeCall(s.tank.setLimits, (l)));
        _vip(alice, 3);
        uint256 start = address(s.tank).balance;
        uint256 done = 0;
        while (s.tank.canSubsidise()) {
            _relayAction(alice, aliceKey, KIND_ENERGY_REFILL); // free through the 100% discount
            ++done;
        }
        assertGt(done, 2);
        assertEq(s.pbUSD.balanceOf(alice), 1_000e6);
        assertLe(start - address(s.tank).balance, l.dailyFreeBudget);

        Action memory a = _paidAction(alice, KIND_TRAIN);
        bytes memory sig = _sig(aliceKey, a);
        vm.expectPartialRevert(IPetGateway.InsufficientAllowance.selector);
        _relay(a, sig);

        // paid from now on, until the total budget ends as well
        _approveGateway(alice);
        bool stopped = false;
        for (uint256 i = 0; i < 40 && !stopped; ++i) {
            a = _paidAction(alice, KIND_TRAIN);
            sig = _sig(aliceKey, a);
            vm.prank(relayer);
            (bool ok, bytes memory ret) =
                address(s.gateway).call(abi.encodeCall(s.gateway.executeAction, (a, sig, noPermit)));
            if (!ok) {
                assertEq(bytes4(ret), IGasTank.DailyBudgetExceeded.selector);
                stopped = true;
            }
        }
        assertTrue(stopped);
        assertLt(s.pbUSD.balanceOf(alice), 1_000e6);
        assertLe(start - address(s.tank).balance, l.dailyBudget);
    }

    function test_R19_vipDoesNotBypassPrizeChecks() public {
        (bytes32[] memory proof,) = _finalRound(1, 50e6, 60e6);
        _vip(alice, 3);
        vm.startPrank(alice);
        vm.expectRevert(IPrizePool.InvalidProof.selector);
        s.prizePool.claim(1, alice, 51e6, proof);
        s.prizePool.claim(1, alice, 50e6, proof);
        vm.expectRevert(abi.encodeWithSelector(IPrizePool.AlreadyClaimed.selector, 1, alice));
        s.prizePool.claim(1, alice, 50e6, proof);
    }

    function test_R19_vipDoesNotBypassAFullPause() public {
        _vip(alice, 3);
        vm.prank(guardian);
        s.gateway.pause();
        Action memory a = _action(alice, KIND_TRAIN);
        bytes memory sig = _sig(aliceKey, a);
        vm.expectRevert(bytes4(keccak256("EnforcedPause()")));
        _relay(a, sig);
    }
}
