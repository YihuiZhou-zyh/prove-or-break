// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {Base} from "./Base.t.sol";
import {ReservePool} from "../src/ReservePool.sol";
import {PbUSD} from "../src/PbUSD.sol";
import {MockUSD} from "../src/MockUSD.sol";
import {Module} from "../src/Module.sol";
import {RollingLimit} from "../src/lib/RollingLimit.sol";
import {Reserved} from "../src/lib/Reserved.sol";
import {IReservePool} from "../src/interfaces/IReservePool.sol";
import {IPbUSD} from "../src/interfaces/IPbUSD.sol";
import {IPetGateway} from "../src/interfaces/IPetGateway.sol";
import "../src/interfaces/Intents.sol";
import "./mocks/BadTokens.sol";

/// @notice Rules 4 (reserve), 5 (rounding), 6 (reentrancy), 11 (redeem while paused), 13 (rolling limits).
contract ReserveTest is Base {
    function _poolWith(address token) private returns (ReservePool p) {
        p = new ReservePool(
            address(s.manager), IERC20(token), s.policy, address(s.treasury), cfg.mintLimit, cfg.redeemLimit
        );
        Token6(token).mint(address(this), 1_000e6);
        IERC20(token).approve(address(p), NO_LIMIT);
    }

    // ---- rule 4 ----

    function test_R04_depositMintsOneToOneAndRedeemChargesFee() public {
        assertEq(s.pbUSD.balanceOf(alice), 1_000e6);
        vm.prank(alice);
        uint256 paid = s.pool.redeem(100e6, alice, 99.7e6);
        assertEq(paid, 99.7e6);
        assertEq(s.reserveToken.balanceOf(alice), 99.7e6);
        assertEq(s.pbUSD.balanceOf(address(s.treasury)), 0.3e6);
        assertEq(s.pool.reserves(), s.pbUSD.totalSupply(), "the fee stays backed");
    }

    function test_R04_feeOnTransferTokenIsRejected() public {
        ReservePool p = _poolWith(address(new FeeOnTransferToken()));
        vm.expectRevert(abi.encodeWithSelector(IReservePool.UnsupportedReserveToken.selector, 100e6, 99e6));
        p.deposit(100e6, alice);
        assertEq(p.pbUSD().totalSupply(), 0);
    }

    function test_R04_tokenThatOverchargesThePoolCannotDrainIt() public {
        SenderPaysToken token = new SenderPaysToken();
        ReservePool p = _poolWith(address(token));
        p.deposit(500e6, address(this));
        token.turnOn();
        vm.expectRevert(abi.encodeWithSelector(IReservePool.UnsupportedReserveToken.selector, 99.7e6, 100.697e6));
        p.redeem(100e6, alice, 0);
    }

    function test_R04_noNewMintsWhileTheReserveIsShort() public {
        Token6 token = new Token6();
        ReservePool p = _poolWith(address(token));
        p.deposit(500e6, address(this));
        token.burnFrom(address(p), 1);
        vm.expectRevert(abi.encodeWithSelector(IReservePool.ReserveShortfall.selector, 600e6 - 1, 600e6));
        p.deposit(100e6, alice);
        p.redeem(100e6, alice, 0); // existing holders can still leave
    }

    function test_R04_onlyThePoolMintsAndBurns() public {
        vm.startPrank(admin);
        vm.expectRevert(abi.encodeWithSelector(IPbUSD.OnlyReservePool.selector, admin));
        s.pbUSD.mint(admin, 1);
        vm.expectRevert(abi.encodeWithSelector(IPbUSD.OnlyReservePool.selector, admin));
        s.pbUSD.burnWithFee(alice, 1, admin, 0);
    }

    function test_R04_badReserveTokensAreRefusedAtDeployment() public {
        address token18 = address(new Token18());
        vm.expectRevert(abi.encodeWithSelector(IReservePool.BadReserveDecimals.selector, 18));
        new ReservePool(address(s.manager), IERC20(token18), s.policy, address(s.treasury), 0, 20_000e6);
        address[3] memory precompiles = [address(0x6), address(0x800), address(0x805)];
        for (uint256 i = 0; i < 3; ++i) {
            vm.expectRevert(abi.encodeWithSelector(Reserved.ReservedAddress.selector, precompiles[i]));
            new ReservePool(address(s.manager), IERC20(precompiles[i]), s.policy, address(s.treasury), 0, 20_000e6);
        }
    }

    function test_precompilesAndZeroAreRefusedAsRecipients() public {
        address[4] memory bad = [address(0), address(0x6), address(0x800), address(0x805)];
        for (uint256 i = 0; i < 4; ++i) {
            vm.prank(alice);
            vm.expectRevert(abi.encodeWithSelector(Reserved.ReservedAddress.selector, bad[i]));
            s.pool.redeem(10e6, bad[i], 0);
            vm.expectRevert();
            s.pool.deposit(10e6, bad[i]);
            vm.prank(alice);
            vm.expectRevert();
            s.pbUSD.transfer(bad[i], 1);
        }
    }

    function test_mockUsdRefusesOtherChains() public {
        vm.chainId(1);
        vm.expectRevert(abi.encodeWithSelector(MockUSD.NotATestChain.selector, 1));
        new MockUSD();
        vm.chainId(964);
        vm.expectRevert(abi.encodeWithSelector(MockUSD.NotATestChain.selector, 964));
        new MockUSD();
    }

    // ---- rule 5 ----

    function test_R05_zeroAndDustRedeemsAreRejected() public {
        vm.startPrank(alice);
        vm.expectRevert(IReservePool.ZeroAmount.selector);
        s.pool.redeem(0, alice, 0);
        vm.expectRevert(abi.encodeWithSelector(IReservePool.RedeemTooSmall.selector, 1, 1));
        s.pool.redeem(1, alice, 0);
        assertEq(s.pool.redeem(2, alice, 0), 1);
    }

    function testFuzz_R05_redeemRoundsAgainstTheUser(uint256 amount, uint256 feeBps) public {
        amount = bound(amount, 2, 1_000e6);
        feeBps = bound(feeBps, 0, 100);
        _scheduled(pricing, address(s.pool), abi.encodeCall(s.pool.setRedeemFee, (feeBps)));
        uint256 before = s.pool.reserves();
        vm.prank(alice);
        uint256 paid = s.pool.redeem(amount, alice, 0);
        uint256 fee = amount - paid;
        assertGe(fee * 10_000, amount * feeBps, "fee rounded down");
        assertLt(fee * 10_000, amount * feeBps + 10_000, "fee more than one unit too high");
        assertEq(before - s.pool.reserves(), paid);
        assertGe(s.pool.reserves(), s.pbUSD.totalSupply());
    }

    function testFuzz_R05_manySmallRedeemsNeverBeatOneBig(uint256 parts) public {
        parts = bound(parts, 1, 50);
        uint256 each = 1_000;
        vm.startPrank(alice);
        uint256 sum = 0;
        for (uint256 i = 0; i < parts; ++i) {
            sum += s.pool.redeem(each, alice, 0);
        }
        assertLe(sum, each * parts - s.pool.redeemFee(each * parts));
    }

    function test_minOutProtectsAgainstAFeeChange() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(IReservePool.SlippageExceeded.selector, 99.7e6, 99.8e6));
        s.pool.redeem(100e6, alice, 99.8e6);
    }

    // ---- rule 6 ----

    function test_R06_reentrantReserveTokenCannotReenter() public {
        ReentrantToken token = new ReentrantToken();
        ReservePool p = _poolWith(address(token));
        p.deposit(500e6, address(this));
        token.mint(address(token), 1_000e6);

        token.arm(address(p), abi.encodeCall(p.redeem, (100e6, alice, 0)));
        p.redeem(100e6, alice, 0);
        assertTrue(token.called());
        assertFalse(token.succeeded());
        assertEq(bytes4(token.result()), ReentrancyGuardTransient.ReentrancyGuardReentrantCall.selector);

        token.arm(address(p), abi.encodeCall(p.deposit, (100e6, alice)));
        p.deposit(100e6, alice);
        assertTrue(token.called());
        assertFalse(token.succeeded());
        assertEq(bytes4(token.result()), ReentrancyGuardTransient.ReentrancyGuardReentrantCall.selector);
        assertGe(p.reserves(), p.pbUSD().totalSupply());
    }

    function test_R06_tokensDonatedDuringDepositAreNotMintedAgainst() public {
        ReentrantToken token = new ReentrantToken();
        ReservePool p = _poolWith(address(token));
        token.mint(address(token), 50e6);
        token.arm(address(token), abi.encodeCall(token.transfer, (address(p), 50e6)));
        vm.expectRevert(abi.encodeWithSelector(IReservePool.UnsupportedReserveToken.selector, 100e6, 150e6));
        p.deposit(100e6, alice);
    }

    // ---- rule 11 ----

    function test_R11_directRedeemWorksWhileEverythingIsPaused() public {
        vm.startPrank(guardian);
        s.pool.pause();
        s.gateway.pause();
        s.policy.pause();
        s.tank.pause();
        s.prizePool.pause();
        s.resultOracle.pause();
        vm.stopPrank();

        vm.expectRevert(Pausable.EnforcedPause.selector);
        s.pool.deposit(1e6, alice);
        vm.prank(alice);
        assertEq(s.pool.redeem(100e6, alice, 0), 99.7e6);

        // not even closing the pool in the access manager can stop it
        _scheduled(admin, address(s.manager), abi.encodeCall(s.manager.setTargetClosed, (address(s.pool), true)));
        vm.prank(alice);
        assertEq(s.pool.redeem(100e6, alice, 0), 99.7e6);
    }

    function test_R11_noRoleCanShrinkTheRedeemLimitToNothing() public {
        uint256 floor = s.pool.MIN_REDEEM_LIMIT();
        vm.startPrank(limitsLowerer);
        vm.expectRevert(abi.encodeWithSelector(Module.ParameterOutOfBounds.selector, bytes32("redeemLimit"), floor - 1));
        s.pool.lowerLimits(0, floor - 1);
        s.pool.lowerLimits(0, floor);
        vm.stopPrank();
        vm.prank(alice);
        s.pool.redeem(1_000e6, alice, 0);
    }

    // ---- rule 13 ----

    function test_R13_mintLimitHolds() public {
        uint256 left = s.pool.mintAvailable();
        vm.expectRevert(abi.encodeWithSelector(RollingLimit.RollingLimitExceeded.selector, left, left + 1));
        s.pool.deposit(left + 1, alice);
        s.pool.deposit(left, alice);
        assertEq(s.pool.mintAvailable(), 0);
        vm.warp(block.timestamp + 12 hours);
        assertApproxEqAbs(s.pool.mintAvailable(), cfg.mintLimit / 4, 1);
    }

    function test_R13_redeemLimitHolds() public {
        uint256 floor = s.pool.MIN_REDEEM_LIMIT();
        s.pool.deposit(50_000e6, alice);
        vm.prank(limitsLowerer);
        s.pool.lowerLimits(cfg.mintLimit, floor);
        vm.startPrank(alice);
        s.pool.redeem(floor / 2, alice, 0);
        vm.expectRevert(abi.encodeWithSelector(RollingLimit.RollingLimitExceeded.selector, 0, 2));
        s.pool.redeem(2, alice, 0);
    }

    /// @dev Greedy minting at random times never exceeds the limit inside any 24-hour window.
    function testFuzz_R13_neverMoreThanTheLimitInAny24Hours(uint256 seed) public {
        vm.prank(limitsLowerer);
        s.pool.lowerLimits(10_000e6, cfg.redeemLimit);
        uint256[30] memory at;
        uint256[30] memory amount;
        for (uint256 i = 0; i < 30; ++i) {
            seed = uint256(keccak256(abi.encode(seed)));
            vm.warp(vm.getBlockTimestamp() + seed % 5 hours);
            at[i] = vm.getBlockTimestamp();
            amount[i] = s.pool.mintAvailable();
            if (amount[i] != 0) s.pool.deposit(amount[i], bob);
            uint256 window = 0;
            for (uint256 j = 0; j <= i; ++j) {
                if (at[j] + 24 hours >= at[i]) window += amount[j];
            }
            assertLe(window, 10_000e6);
        }
    }

    function test_R13_loweringIsImmediateRaisingIsDelayed() public {
        vm.startPrank(limitsLowerer);
        vm.expectRevert(IReservePool.NotALowering.selector);
        s.pool.lowerLimits(cfg.mintLimit + 1, cfg.redeemLimit);
        s.pool.lowerLimits(1e6, cfg.redeemLimit);
        vm.stopPrank();

        bytes memory raise = abi.encodeCall(s.pool.raiseLimits, (2e6, cfg.redeemLimit));
        vm.prank(limitsRaiser);
        vm.expectPartialRevert(bytes4(keccak256("AccessManagerNotScheduled(bytes32)")));
        _call(address(s.pool), raise);
        _scheduled(limitsRaiser, address(s.pool), raise);
        assertEq(s.pool.mintLimit(), 2e6);

        uint256 max = s.pool.MAX_MINT_LIMIT();
        vm.prank(limitsRaiser);
        s.manager.schedule(address(s.pool), abi.encodeCall(s.pool.raiseLimits, (max + 1, cfg.redeemLimit)), 0);
        vm.warp(block.timestamp + cfg.minDelay);
        vm.prank(limitsRaiser);
        vm.expectPartialRevert(Module.ParameterOutOfBounds.selector);
        s.pool.raiseLimits(max + 1, cfg.redeemLimit);
    }

    // ---- relayed redeem ----

    function test_relayedRedeemChargesBothFeesWithinMaxFee() public {
        _approveGateway(alice);
        Redeem memory r = _redeemIntent(alice, bob, 100e6);
        bytes memory sig = _sig(aliceKey, r);
        vm.prank(relayer);
        s.gateway.executeRedeem(r, sig, noPermit);
        assertEq(s.reserveToken.balanceOf(bob), 99.7e6);
        uint256 serviceFee = 900e6 - s.pbUSD.balanceOf(alice);
        assertGt(serviceFee, 0);
        assertEq(s.pbUSD.balanceOf(address(s.treasury)), 0.3e6 + serviceFee);
        assertEq(s.pbUSD.balanceOf(address(s.gateway)), 0);
        assertEq(s.reserveToken.balanceOf(address(s.gateway)), 0);

        r = _redeemIntent(alice, bob, 100e6);
        r.maxFee = 0.3e6; // covers the redemption fee but not the service fee
        sig = _sig(aliceKey, r);
        vm.prank(relayer);
        vm.expectPartialRevert(IPetGateway.FeeAboveMax.selector);
        s.gateway.executeRedeem(r, sig, noPermit);
    }
}
