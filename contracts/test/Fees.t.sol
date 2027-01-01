// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Base} from "./Base.t.sol";
import {Module} from "../src/Module.sol";
import {IFeeOracle} from "../src/interfaces/IFeeOracle.sol";
import {IGasTank} from "../src/interfaces/IGasTank.sol";
import {IPetGateway} from "../src/interfaces/IPetGateway.sol";
import "../src/interfaces/Intents.sol";

/// @notice Fees: max(base price, gas cost), maxFee, and the limits on the TAO rate.
contract FeesTest is Base {
    function _setRate(uint256 r) private {
        vm.prank(rateSetter);
        s.feeOracle.setRate(r);
    }

    // ---- maxFee = 0: free or not at all ----

    function test_freeIntentIsNeverCharged() public {
        _approveGateway(alice); // an unlimited approval changes nothing
        _useFreeActions(alice, aliceKey);
        assertEq(s.pbUSD.balanceOf(alice), 1_000e6);
        assertEq(s.pbUSD.balanceOf(address(s.treasury)), 0);

        Action memory a = _action(alice, KIND_TRAIN);
        bytes memory sig = _sig(aliceKey, a);
        vm.expectRevert(abi.encodeWithSelector(IPetGateway.FreeActionUnavailable.selector, alice));
        _relay(a, sig);
        assertEq(s.pbUSD.balanceOf(alice), 1_000e6);
        assertEq(_nonce(alice), 3);

        // the same intent works after the quota resets
        vm.warp((block.timestamp / 1 days + 1) * 1 days);
        a.deadline = block.timestamp;
        _relay(a, _sig(aliceKey, a));
        assertEq(s.pbUSD.balanceOf(alice), 1_000e6);
    }

    function test_freeIntentNeedsTheFreeBudget() public {
        _approveGateway(alice);
        IGasTank.Limits memory l = s.tank.limits();
        l.dailyFreeBudget = 0;
        _scheduled(tankManager, address(s.tank), abi.encodeCall(s.tank.setLimits, (l)));
        Action memory a = _action(alice, KIND_TRAIN);
        bytes memory sig = _sig(aliceKey, a);
        vm.expectRevert(abi.encodeWithSelector(IPetGateway.FreeActionUnavailable.selector, alice));
        _relay(a, sig);
        _relayPaidAction(alice, aliceKey, KIND_TRAIN);
    }

    function test_purchasesCannotBeFree() public {
        Action memory a = _action(alice, KIND_ENERGY_REFILL);
        a.maxFee = 0;
        bytes memory sig = _sig(aliceKey, a);
        vm.expectRevert(abi.encodeWithSelector(IPetGateway.FreeActionUnavailable.selector, alice));
        _relay(a, sig);
        vm.prank(alice); // nor when alice pays the gas herself
        vm.expectRevert(abi.encodeWithSelector(IPetGateway.FreeActionUnavailable.selector, alice));
        s.gateway.executeAction(a, sig, noPermit);
    }

    // ---- maxFee > 0: paid ----

    function test_paidIntentLeavesFreeQuotaAndFreeBudgetAlone() public {
        _approveGateway(alice);
        (, uint256 budgetBefore) = s.tank.budgetLeft();
        _relayPaidAction(alice, aliceKey, KIND_TRAIN);
        Delegate memory d = _delegateIntent(alice, sessionKey, 1 << KIND_TRAIN, 10e6);
        d.maxFee = 5e6;
        bytes memory sig = _sig(aliceKey, d);
        vm.prank(relayer);
        s.gateway.executeDelegate(d, sig, noPermit);
        _tick();
        Action memory a = _paidAction(alice, KIND_TRAIN);
        _relay(a, _sig(sessionPk, a)); // by session key

        (, uint256 free) = s.policy.remainingToday(alice);
        assertEq(free, 3, "free quota");
        (, uint256 budgetAfter) = s.tank.budgetLeft();
        assertEq(budgetAfter, budgetBefore, "free budget");
        assertLt(s.pbUSD.balanceOf(alice), 1_000e6 - 0.15e6);
    }

    /// @dev Whoever pays the gas pays no gas component, even when the rate is stale.
    function test_selfSubmittedPaidIntentCostsTheBasePriceOnly() public {
        _approveGateway(alice);
        vm.warp(block.timestamp + 2 days);
        Action memory a = _paidAction(alice, KIND_TRAIN);
        bytes memory sig = _sig(aliceKey, a);
        vm.prank(alice);
        s.gateway.executeAction(a, sig, noPermit);
        assertEq(s.pbUSD.balanceOf(alice), 1_000e6 - 0.05e6);
    }

    function test_freeDelegateFollowsTheSameRule() public {
        _approveGateway(alice);
        _useFreeActions(alice, aliceKey);
        Delegate memory d = _delegateIntent(alice, sessionKey, 1, 10e6);
        bytes memory sig = _sig(aliceKey, d);
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(IPetGateway.FreeActionUnavailable.selector, alice));
        s.gateway.executeDelegate(d, sig, noPermit);
    }

    function test_feeCoversTheReimbursementPlusMarkup() public {
        _approveGateway(alice);
        s.pool.deposit(1, address(s.treasury)); // the very first credit to the treasury costs 17k gas more
        uint256 tankBefore = address(s.tank).balance;
        _relayPaidAction(alice, aliceKey, KIND_TRAIN);
        uint256 fee = 1_000e6 - s.pbUSD.balanceOf(alice);
        uint256 cost = tankBefore - address(s.tank).balance;
        assertEq(s.pbUSD.balanceOf(address(s.treasury)), fee + 1);
        // rate 300 pbUSD per TAO, markup 10%
        assertGe(fee * 1e18, cost * 330e6);
    }

    /// @dev 100% discount and maxFee > 0: charged nothing, the gas counts against the tank's free budget, and the
    ///      free quota stays as it is.
    function test_fullyDiscountedVipUsesTheFreeBudgetNotTheQuota() public {
        _vip(alice, 3);
        (, uint256 budgetBefore) = s.tank.budgetLeft();
        uint256 tankBefore = address(s.tank).balance;
        _relayAction(alice, aliceKey, KIND_ENERGY_REFILL);
        (, uint256 budgetAfter) = s.tank.budgetLeft();
        assertEq(budgetBefore - budgetAfter, tankBefore - address(s.tank).balance);
        (, uint256 free) = s.policy.remainingToday(alice);
        assertEq(free, 100);
        assertEq(s.pbUSD.balanceOf(alice), 1_000e6);
    }

    function test_basePriceIsTheFloor() public {
        vm.txGasPrice(1 gwei);
        _approveGateway(alice);
        _relayAction(alice, aliceKey, KIND_ENERGY_REFILL); // never free
        assertEq(s.pbUSD.balanceOf(alice), 999e6);
    }

    function test_feeAboveMaxFeeRevertsEverything() public {
        _approveGateway(alice);
        Action memory a = _action(alice, KIND_ENERGY_REFILL);
        a.maxFee = 0.99e6;
        bytes memory sig = _sig(aliceKey, a);
        vm.expectRevert(abi.encodeWithSelector(IPetGateway.FeeAboveMax.selector, 1e6, 0.99e6));
        _relay(a, sig);
        assertEq(_nonce(alice), 0);
        assertEq(s.pbUSD.balanceOf(alice), 1_000e6);
    }

    function test_staleRateBlocksPaidButNotFreeActions() public {
        _approveGateway(alice);
        vm.warp(block.timestamp + 24 hours + 1);
        _relayAction(alice, aliceKey, KIND_TRAIN);
        Action memory a = _action(alice, KIND_ENERGY_REFILL);
        bytes memory sig = _sig(aliceKey, a);
        vm.expectRevert(abi.encodeWithSelector(IFeeOracle.RateStale.selector, START));
        _relay(a, sig);
        _setRate(300e6);
        _relay(a, sig);
    }

    function test_rateIsStillFreshAtExactly24Hours() public {
        vm.warp(START + 24 hours);
        s.feeOracle.quote(0, 1, 0, false);
        vm.warp(START + 24 hours + 1);
        vm.expectRevert(abi.encodeWithSelector(IFeeOracle.RateStale.selector, START));
        s.feeOracle.quote(0, 1, 0, false);
    }

    function test_rateJumpIntervalAndBounds() public {
        vm.startPrank(rateSetter);
        vm.expectRevert(abi.encodeWithSelector(IFeeOracle.RateTooSoon.selector, START + 1 hours));
        s.feeOracle.setRate(300e6);
        vm.warp(START + 1 hours);
        vm.expectRevert(abi.encodeWithSelector(IFeeOracle.RateJump.selector, 300e6, 330e6 + 1));
        s.feeOracle.setRate(330e6 + 1);
        vm.expectRevert(abi.encodeWithSelector(IFeeOracle.RateJump.selector, 300e6, 270e6 - 1));
        s.feeOracle.setRate(270e6 - 1);
        vm.expectRevert(abi.encodeWithSelector(IFeeOracle.RateOutOfBounds.selector, 0));
        s.feeOracle.setRate(0);
        s.feeOracle.setRate(330e6);
        assertEq(s.feeOracle.rate(), 330e6);
        vm.expectRevert(abi.encodeWithSelector(IFeeOracle.RateTooSoon.selector, START + 2 hours));
        s.feeOracle.setRate(330e6);
    }

    function test_pricesAndMarkupAreBounded() public {
        bytes memory data = abi.encodeCall(s.feeOracle.setMarkup, (10_001));
        vm.prank(pricing);
        s.manager.schedule(address(s.feeOracle), data, 0);
        bytes memory data2 = abi.encodeCall(s.feeOracle.setPrice, (0, 100e6 + 1, true));
        vm.prank(pricing);
        s.manager.schedule(address(s.feeOracle), data2, 0);
        vm.warp(block.timestamp + cfg.minDelay);
        vm.startPrank(pricing);
        vm.expectRevert(abi.encodeWithSelector(Module.ParameterOutOfBounds.selector, bytes32("markupBps"), 10_001));
        s.feeOracle.setMarkup(10_001);
        vm.expectRevert(abi.encodeWithSelector(Module.ParameterOutOfBounds.selector, bytes32("price"), 100e6 + 1));
        s.feeOracle.setPrice(0, 100e6 + 1, true);
    }

    function testFuzz_R05_feeIsRoundedUpAndNeverBelowGas(uint256 gasCost, uint256 markup) public {
        gasCost = bound(gasCost, 1, 0.1 ether);
        markup = bound(markup, 0, 10_000);
        _scheduled(pricing, address(s.feeOracle), abi.encodeCall(s.feeOracle.setMarkup, (markup)));
        (uint256 fee, bool subsidised) = s.feeOracle.quote(1, gasCost, 0, false);
        assertFalse(subsidised);
        assertGe(fee, 0.05e6);
        assertGe(fee * 1e18 * 10_000, gasCost * 300e6 * (10_000 + markup));
        if (fee > 0.05e6) assertLt((fee - 1) * 1e18 * 10_000, gasCost * 300e6 * (10_000 + markup));
    }

    function test_unknownKindsAreRejected() public {
        for (uint8 k = KIND_COUNT; k < 9; ++k) {
            Action memory a = _action(alice, k);
            bytes memory sig = _sig(aliceKey, a);
            vm.expectRevert(abi.encodeWithSelector(IPetGateway.UnknownKind.selector, k));
            _relay(a, sig);
        }
    }
}
