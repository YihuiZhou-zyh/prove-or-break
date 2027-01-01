// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {console} from "forge-std/console.sol";
import {Vm} from "forge-std/Vm.sol";
import {Base} from "./Base.t.sol";
import "../src/interfaces/Intents.sol";

/// @notice How close the reimbursement comes to what the relayer really pays, and why it cannot be farmed.
/// @dev `isolate` runs every call as its own transaction. script/e2e-anvil.sh repeats the comparison with receipts.
contract GasAccuracyTest is Base {
    /// @dev Free calls: never overpaid, so a relayer that signs for its own accounts gains nothing. The shortfall is
    ///      at most 400 gas. Paid calls: covered to within 50 gas, and the payer's fee is worth more than the whole refund.
    function _run(string memory name, bytes memory data, bool sponsored) private {
        uint256 tankBefore = address(s.tank).balance;
        uint256 treasuryBefore = s.pbUSD.balanceOf(address(s.treasury));
        vm.prank(relayer);
        (bool ok,) = address(s.gateway).call(data);
        Vm.Gas memory g = vm.lastFrameGas();
        uint256 real = g.gasTotalUsed - uint256(int256(g.gasRefunded)); // refunds never reach the 1/5 cap here
        assertTrue(ok, name);

        uint256 reimbursed = (tankBefore - address(s.tank).balance) / GAS_PRICE;
        int256 diff = int256(reimbursed) - int256(real);
        console.log("%s: real %s, reimbursed %s", name, real, reimbursed);
        console.logInt(diff);
        if (sponsored) {
            assertLe(diff, 0, name);
            assertGe(diff, -400, name);
        } else {
            assertGe(diff, -50, name);
            assertLe(diff, 1_000, name);
            uint256 fee = s.pbUSD.balanceOf(address(s.treasury)) - treasuryBefore;
            console.log("  fee covers gas", fee * 1e18 / 330e6 / GAS_PRICE);
            assertGt(fee * 1e18 / 300e6, reimbursed * GAS_PRICE, "self-dealing would pay off");
        }
        _tick();
    }

    function _actionData(Action memory a, uint256 pk, Permit memory p) private view returns (bytes memory) {
        return abi.encodeCall(s.gateway.executeAction, (a, _sig(pk, a), p));
    }

    /// forge-config: default.isolate = true
    function test_reimbursementMatchesRealGasAndCannotBeFarmed() public {
        (bytes32[] memory proof,) = _finalRound(1, 50e6, 60e6);
        _finalRound(2, 50e6, 60e6);
        _relayAction(bob, bobKey, KIND_TRAIN); // the first reimbursement ever writes a fresh slot; see the e2e script

        _run("free action, new user", _actionData(_action(alice, KIND_HATCH), aliceKey, noPermit), true);
        _run("free action", _actionData(_action(alice, KIND_TRAIN), aliceKey, noPermit), true);
        // calldata padding is paid at cost, so it earns nothing
        _run(
            "free action, 3 kB of padding",
            bytes.concat(_actionData(_action(alice, KIND_TRAIN), aliceKey, noPermit), new bytes(3_000)),
            true
        );
        _run(
            "first paid action with permit",
            _actionData(_action(alice, KIND_ENERGY_REFILL), aliceKey, _permit(alice, aliceKey, 500e6)),
            false
        );
        _run("paid action", _actionData(_paidAction(alice, KIND_TRAIN), aliceKey, noPermit), false);
        vm.prank(alice);
        s.delegations.setSession(sessionKey, 15, 100e6, block.timestamp + 1 days);
        _run("paid action by session key", _actionData(_paidAction(alice, KIND_TRAIN), sessionPk, noPermit), false);
        Transfer memory t = _transferIntent(alice, bob, 1e6);
        _run("transfer", abi.encodeCall(s.gateway.executeTransfer, (t, _sig(aliceKey, t), noPermit)), false);
        Redeem memory r = _redeemIntent(alice, alice, 10e6);
        _run("redeem", abi.encodeCall(s.gateway.executeRedeem, (r, _sig(aliceKey, r), noPermit)), false);
        // somebody leaves dust in the gateway, which changes the storage refund
        vm.prank(bob);
        s.pbUSD.transfer(address(s.gateway), 1);
        r = _redeemIntent(alice, alice, 10e6);
        _run("redeem, dust", abi.encodeCall(s.gateway.executeRedeem, (r, _sig(aliceKey, r), noPermit)), false);
        Claim memory c = _claimIntent(alice, alice, 1, 50e6);
        _run("claim", abi.encodeCall(s.gateway.executeClaim, (c, proof, _sig(aliceKey, c), noPermit)), true);

        Delegate memory d = _delegateIntent(alice, bob, 1, 1e6);
        d.maxFee = 5e6;
        _run("paid delegate", abi.encodeCall(s.gateway.executeDelegate, (d, _sig(aliceKey, d), noPermit)), false);

        _vip(alice, 1); // a new quota
        d = _delegateIntent(alice, bob, 1, 1e6);
        _run("free delegate", abi.encodeCall(s.gateway.executeDelegate, (d, _sig(aliceKey, d), noPermit)), true);
        d = _delegateIntent(alice, bob, 0, 0);
        _run("free revoke", abi.encodeCall(s.gateway.executeDelegate, (d, _sig(aliceKey, d), noPermit)), true);
        _run("free action of a VIP", _actionData(_action(alice, KIND_TRAIN), sessionPk, noPermit), true);
    }
}
