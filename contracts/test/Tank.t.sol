// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {Base} from "./Base.t.sol";
import {Roles} from "../src/lib/Roles.sol";
import {Reserved} from "../src/lib/Reserved.sol";
import {Module} from "../src/Module.sol";
import {IGasTank} from "../src/interfaces/IGasTank.sol";
import {IPetGateway} from "../src/interfaces/IPetGateway.sol";
import "../src/interfaces/Intents.sol";

/// @dev A relayer contract that tries to run the same or another intent while it is being paid.
contract ReentrantRelayer {
    address public gateway;
    bytes public second;
    bool public reentered;
    bool public succeeded;

    function run(address gateway_, bytes calldata first, bytes calldata second_) external {
        (gateway, second) = (gateway_, second_);
        (bool ok, bytes memory ret) = gateway_.call(first);
        require(ok, string(ret));
    }

    receive() external payable {
        if (!reentered) {
            reentered = true;
            (succeeded,) = gateway.call(second);
        }
    }
}

/// @notice Rule 9: the gas tank cannot be drained.
contract TankTest is Base {
    function _grantGateway(address who) private {
        _scheduled(admin, address(s.manager), abi.encodeCall(s.manager.grantRole, (Roles.GATEWAY, who, 0)));
    }

    function _limits() private view returns (IGasTank.Limits memory) {
        return s.tank.limits();
    }

    /// @dev Use this test contract as the gateway to hit the tank directly.
    function _asGateway() private {
        _grantGateway(address(this));
    }

    function test_R09_strangersRelayersAndAdminsCannotReimburse() public {
        address[4] memory callers = [stranger, relayer, admin, tankManager];
        for (uint256 i = 0; i < 4; ++i) {
            vm.prank(callers[i]);
            vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, callers[i]));
            s.tank.reimburse(payable(callers[i]), 1e6, false);
        }
    }

    function test_R09_onlyRegisteredRelayersArePaid() public {
        _asGateway();
        vm.expectRevert(abi.encodeWithSelector(IGasTank.NotRelayer.selector, stranger));
        s.tank.reimburse(payable(stranger), 1e6, false);
    }

    function test_R09_precompilesCanNeverBeRelayers() public {
        address[3] memory bad = [address(0x6), address(0x800), address(0x805)];
        for (uint256 i = 0; i < 3; ++i) {
            bytes memory data = abi.encodeCall(s.manager.grantRole, (Roles.RELAYER, bad[i], 0));
            vm.prank(admin);
            s.manager.schedule(address(s.manager), data, 0);
            vm.warp(vm.getBlockTimestamp() + cfg.minDelay);
            vm.prank(admin);
            vm.expectRevert(abi.encodeWithSelector(Reserved.ReservedAddress.selector, bad[i]));
            s.manager.grantRole(Roles.RELAYER, bad[i], 0);
        }
    }

    function test_R09_perTxAndGasPriceCaps() public {
        _asGateway();
        IGasTank.Limits memory l = _limits();
        vm.txGasPrice(10_000 gwei);
        assertEq(s.tank.costOf(1), l.maxGasPrice);
        assertEq(s.tank.reimburse(payable(relayer), type(uint256).max, false), l.maxPerTx);
    }

    function test_R09_dailyBudgetStopsAColludingGatewayAndRelayer() public {
        _asGateway();
        IGasTank.Limits memory l = _limits();
        uint256 start = relayer.balance;
        uint256 n = l.dailyBudget / l.maxPerTx;
        for (uint256 i = 0; i < n; ++i) {
            s.tank.reimburse(payable(relayer), type(uint128).max, false);
        }
        assertEq(relayer.balance - start, l.dailyBudget);
        vm.expectRevert(abi.encodeWithSelector(IGasTank.DailyBudgetExceeded.selector, 0, GAS_PRICE));
        s.tank.reimburse(payable(relayer), 1, false);
    }

    function test_R09_budgetResetsExactlyAtDayRollover() public {
        _asGateway();
        IGasTank.Limits memory l = _limits();
        uint256 midnight = (block.timestamp / 1 days + 1) * 1 days;
        vm.warp(midnight - 1);
        for (uint256 i = 0; i < l.dailyBudget / l.maxPerTx; ++i) {
            s.tank.reimburse(payable(relayer), type(uint128).max, false);
        }
        vm.expectRevert(abi.encodeWithSelector(IGasTank.DailyBudgetExceeded.selector, 0, GAS_PRICE));
        s.tank.reimburse(payable(relayer), 1, false);
        vm.warp(midnight);
        s.tank.reimburse(payable(relayer), 1, false);
        (uint256 total,) = s.tank.budgetLeft();
        assertEq(total, l.dailyBudget - GAS_PRICE);
    }

    function test_R09_freeBudgetIsASeparateSmallerCap() public {
        _asGateway();
        IGasTank.Limits memory l = _limits();
        for (uint256 i = 0; i < l.dailyFreeBudget / l.maxPerTx; ++i) {
            assertTrue(s.tank.canSubsidise());
            s.tank.reimburse(payable(relayer), type(uint128).max, true);
        }
        assertFalse(s.tank.canSubsidise());
        vm.expectRevert(abi.encodeWithSelector(IGasTank.FreeBudgetExceeded.selector, 0, GAS_PRICE));
        s.tank.reimburse(payable(relayer), 1, true);
        s.tank.reimburse(payable(relayer), 1, false); // paid calls still work
    }

    /// @dev Many fresh accounts, each with free actions: all together they stop at the global free budget.
    function test_R09_sybilFreeActionsAreCappedGlobally() public {
        IGasTank.Limits memory l = _limits();
        l.dailyBudget = 0.05 ether;
        l.dailyFreeBudget = 0.03 ether;
        _scheduled(tankManager, address(s.tank), abi.encodeCall(s.tank.setLimits, (l)));
        uint256 start = address(s.tank).balance;
        uint256 free = 0;
        bool stopped = false;
        for (uint256 i = 1; i <= 40; ++i) {
            uint256 pk = uint256(keccak256(abi.encode("sybil", i)));
            Action memory a = _action(vm.addr(pk), KIND_HATCH);
            bytes memory sig = _sig(pk, a);
            vm.prank(relayer);
            (bool ok, bytes memory ret) =
                address(s.gateway).call(abi.encodeCall(s.gateway.executeAction, (a, sig, noPermit)));
            if (ok) {
                assertFalse(stopped, "free again after the budget ran out");
                ++free;
            } else {
                stopped = true;
                assertEq(bytes4(ret), IPetGateway.FreeActionUnavailable.selector);
            }
        }
        assertTrue(stopped);
        assertGt(free, 3);
        assertLe(start - address(s.tank).balance, l.dailyFreeBudget);
    }

    function test_R09_relayerCannotProfitFromItsOwnGasPrice() public {
        vm.txGasPrice(5_000 gwei);
        uint256 start = relayer.balance;
        _relayAction(alice, aliceKey, KIND_TRAIN);
        assertLe(relayer.balance - start, _limits().maxPerTx);
    }

    function test_R06_relayerContractCannotReenterWhileBeingPaid() public {
        ReentrantRelayer evil = new ReentrantRelayer();
        _scheduled(admin, address(s.manager), abi.encodeCall(s.manager.grantRole, (Roles.RELAYER, address(evil), 0)));
        Action memory a = _action(alice, KIND_TRAIN);
        Action memory b = _action(bob, KIND_TRAIN);
        evil.run(
            address(s.gateway),
            abi.encodeCall(s.gateway.executeAction, (a, _sig(aliceKey, a), noPermit)),
            abi.encodeCall(s.gateway.executeAction, (b, _sig(bobKey, b), noPermit))
        );
        assertTrue(evil.reentered());
        assertFalse(evil.succeeded());
        assertEq(_nonce(alice), 1);
        assertEq(_nonce(bob), 0);
    }

    function test_guardianCanStopReimbursements() public {
        vm.prank(guardian);
        s.tank.pause();
        Action memory a = _action(alice, KIND_TRAIN);
        bytes memory sig = _sig(aliceKey, a);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        _relay(a, sig);
    }

    function test_withdrawGoesToTheRoleHolderAfterTheDelay() public {
        _scheduled(tankManager, address(s.tank), abi.encodeCall(s.tank.withdraw, (1 ether + 1)));
        assertEq(tankManager.balance, 1 ether, "rounded down to whole rao");
    }

    function test_limitsAreBounded() public {
        uint256 maxDaily = s.tank.MAX_DAILY_BUDGET();
        IGasTank.Limits memory l = _limits();
        l.dailyBudget = uint96(maxDaily + 1);
        bytes memory data = abi.encodeCall(s.tank.setLimits, (l));
        vm.prank(tankManager);
        s.manager.schedule(address(s.tank), data, 0);
        vm.warp(vm.getBlockTimestamp() + cfg.minDelay);
        vm.prank(tankManager);
        vm.expectRevert(
            abi.encodeWithSelector(Module.ParameterOutOfBounds.selector, bytes32("dailyBudget"), maxDaily + 1)
        );
        s.tank.setLimits(l);
    }

    /// @dev Subtensor drops anything below 1e9 wei when TAO moves, so the tank must never try to send such dust.
    function testFuzz_reimbursementsAreWholeRaoAndAccountingDoesNotDrift(uint256 seed) public {
        _asGateway();
        IGasTank.Limits memory l = _limits();
        uint256 start = address(s.tank).balance;
        uint256 paid = 0;
        for (uint256 i = 0; i < 20; ++i) {
            seed = uint256(keccak256(abi.encode(seed)));
            vm.txGasPrice(1 + seed % 20 gwei);
            uint256 amount = s.tank.reimburse(payable(relayer), (seed >> 128) % 500_000, i % 2 == 0);
            assertEq(amount % 1e9, 0);
            paid += amount;
        }
        assertEq(start - address(s.tank).balance, paid);
        (uint256 total,) = s.tank.budgetLeft();
        assertEq(l.dailyBudget - total, paid);
    }

    /// @dev On this chain anyone can credit a balance without running receive().
    function test_forcedBalanceChangesNothing() public {
        (uint256 totalBefore,) = s.tank.budgetLeft();
        vm.deal(address(s.tank), 5_000 ether);
        vm.deal(address(s.gateway), 5 ether);
        (uint256 total,) = s.tank.budgetLeft();
        assertEq(total, totalBefore);
        _relayAction(alice, aliceKey, KIND_TRAIN);
    }
}
