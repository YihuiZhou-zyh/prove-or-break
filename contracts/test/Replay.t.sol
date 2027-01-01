// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {Base} from "./Base.t.sol";
import {IntentHash} from "../src/lib/IntentHash.sol";
import {IIntentVerifier} from "../src/interfaces/IIntentVerifier.sol";
import {IDelegationRegistry} from "../src/interfaces/IDelegationRegistry.sol";
import {IPetGateway} from "../src/interfaces/IPetGateway.sol";
import "../src/interfaces/Intents.sol";

/// @notice Rules 1 (double spending, replay), 7 (signatures), 8 (identity), 10 (permit front-running), 15 (encoding).
contract ReplayTest is Base {
    // ---- rule 1 ----

    function test_R01_sameSignatureTwiceIsRejected() public {
        _approveGateway(alice);
        Transfer memory t = _transferIntent(alice, bob, 10e6);
        bytes memory sig = _sig(aliceKey, t);
        vm.startPrank(relayer);
        s.gateway.executeTransfer(t, sig, noPermit);
        uint256 bobAfter = s.pbUSD.balanceOf(bob);
        vm.expectRevert(abi.encodeWithSelector(IIntentVerifier.InvalidNonce.selector, alice, 1, 0));
        s.gateway.executeTransfer(t, sig, noPermit);
        vm.stopPrank();
        assertEq(bobAfter, 1_010e6);
        assertEq(s.pbUSD.balanceOf(bob), bobAfter);
    }

    function test_R01_replayIsRejectedForEveryIntentType() public {
        _approveGateway(alice);
        (bytes32[] memory proof,) = _finalRound(1, 50e6, 60e6);
        vm.startPrank(relayer);

        Action memory a = _action(alice, KIND_HATCH);
        bytes memory sig = _sig(aliceKey, a);
        s.gateway.executeAction(a, sig, noPermit);
        vm.expectRevert(abi.encodeWithSelector(IIntentVerifier.InvalidNonce.selector, alice, 1, 0));
        s.gateway.executeAction(a, sig, noPermit);

        Redeem memory r = _redeemIntent(alice, alice, 10e6);
        sig = _sig(aliceKey, r);
        s.gateway.executeRedeem(r, sig, noPermit);
        vm.expectRevert(abi.encodeWithSelector(IIntentVerifier.InvalidNonce.selector, alice, 2, 1));
        s.gateway.executeRedeem(r, sig, noPermit);

        Claim memory c = _claimIntent(alice, alice, 1, 50e6);
        sig = _sig(aliceKey, c);
        s.gateway.executeClaim(c, proof, sig, noPermit);
        vm.expectRevert(abi.encodeWithSelector(IIntentVerifier.InvalidNonce.selector, alice, 3, 2));
        s.gateway.executeClaim(c, proof, sig, noPermit);

        _tick();
        Delegate memory d = _delegateIntent(alice, sessionKey, 1, 1e6);
        sig = _sig(aliceKey, d);
        s.gateway.executeDelegate(d, sig, noPermit);
        _tick();
        vm.expectRevert(abi.encodeWithSelector(IIntentVerifier.InvalidNonce.selector, alice, 4, 3));
        s.gateway.executeDelegate(d, sig, noPermit);
    }

    function test_R01_skippingAheadIsRejected() public {
        Action memory a = _action(alice, KIND_TRAIN);
        a.nonce = 1;
        bytes memory sig = _sig(aliceKey, a);
        vm.expectRevert(abi.encodeWithSelector(IIntentVerifier.InvalidNonce.selector, alice, 0, 1));
        _relay(a, sig);
    }

    function test_R01_replayOnAnotherChainIdIsRejected() public {
        _approveGateway(alice);
        Transfer memory t = _transferIntent(alice, bob, 10e6);
        bytes memory sig = _sig(aliceKey, t); // signed for 31337
        vm.chainId(945);
        vm.prank(relayer);
        vm.expectPartialRevert(IIntentVerifier.InvalidSigner.selector);
        s.gateway.executeTransfer(t, sig, noPermit);
        vm.chainId(31337);
        vm.prank(relayer);
        s.gateway.executeTransfer(t, sig, noPermit);
        assertEq(s.pbUSD.balanceOf(bob), 1_010e6);
    }

    /// @dev For an Action the wrongly recovered address counts as an unknown session key.
    function test_R01_actionReplayOnAnotherChainIdIsRejected() public {
        Action memory a = _action(alice, KIND_TRAIN);
        bytes memory sig = _sig(aliceKey, a);
        vm.chainId(945);
        vm.expectPartialRevert(IDelegationRegistry.SessionNotActive.selector);
        _relay(a, sig);
    }

    function test_R01_replayOnAnotherDeploymentIsRejected() public {
        _approveGateway(alice);
        Transfer memory t = _transferIntent(alice, bob, 10e6);
        bytes memory sig = _sig(aliceKey, t);

        System memory other = _deploy(_testConfig());
        vm.prank(relayer);
        vm.expectPartialRevert(IIntentVerifier.InvalidSigner.selector);
        other.gateway.executeTransfer(t, sig, noPermit);
    }

    function test_R01_replayAfterCancelIsRejected() public {
        Action memory a = _action(alice, KIND_TRAIN);
        bytes memory sig = _sig(aliceKey, a);
        vm.prank(alice);
        s.verifier.cancelNonces(5);
        vm.expectRevert(abi.encodeWithSelector(IIntentVerifier.InvalidNonce.selector, alice, 5, 0));
        _relay(a, sig);
    }

    function test_R01_cancelBySignatureWorksOnceAndOnlyForwards() public {
        uint256 deadline = block.timestamp + 1 minutes;
        bytes memory sig = _signIntent(aliceKey, keccak256(abi.encode(IntentHash.CANCEL_TYPEHASH, alice, 7, deadline)));
        s.verifier.cancelNoncesBySig(alice, 7, deadline, sig);
        assertEq(_nonce(alice), 7);
        vm.expectRevert(abi.encodeWithSelector(IIntentVerifier.InvalidNonce.selector, alice, 7, 7));
        s.verifier.cancelNoncesBySig(alice, 7, deadline, sig);

        vm.expectPartialRevert(IIntentVerifier.InvalidSigner.selector);
        s.verifier.cancelNoncesBySig(bob, 7, deadline, sig);
        vm.warp(deadline + 1);
        vm.expectRevert(abi.encodeWithSelector(IIntentVerifier.IntentExpired.selector, deadline));
        s.verifier.cancelNoncesBySig(alice, 7, deadline, sig);
    }

    function test_R01_cancelCannotGoBackOrLockTheAccount() public {
        vm.startPrank(alice);
        s.verifier.cancelNonces(3);
        vm.expectRevert(abi.encodeWithSelector(IIntentVerifier.InvalidNonce.selector, alice, 3, 3));
        s.verifier.cancelNonces(3);
        vm.expectRevert(abi.encodeWithSelector(IIntentVerifier.NonceJumpTooLarge.selector, 3, type(uint256).max));
        s.verifier.cancelNonces(type(uint256).max);
    }

    function test_R01_expiredIntentIsRejected() public {
        Action memory a = _action(alice, KIND_TRAIN);
        bytes memory sig = _sig(aliceKey, a);
        vm.warp(a.deadline);
        uint256 snapshot = vm.snapshotState();
        _relay(a, sig); // the deadline second itself is still valid
        vm.revertToState(snapshot);
        vm.warp(a.deadline + 1);
        vm.expectRevert(abi.encodeWithSelector(IIntentVerifier.IntentExpired.selector, a.deadline));
        _relay(a, sig);
    }

    function test_R01_failedIntentDoesNotBurnTheNonce() public {
        Transfer memory t = _transferIntent(alice, bob, 10e6); // no allowance
        bytes memory sig = _sig(aliceKey, t);
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(IPetGateway.InsufficientAllowance.selector, 0, 10e6));
        s.gateway.executeTransfer(t, sig, noPermit);
        assertEq(_nonce(alice), 0);
    }

    // ---- rule 7 ----

    function test_R07_malleableSignatureIsRejected() public {
        Action memory a = _action(alice, KIND_TRAIN);
        bytes memory sig = _sig(aliceKey, a);
        (bytes32 r, bytes32 ss, uint8 v) = _split(sig);
        bytes32 flipped = bytes32(0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141 - uint256(ss));
        bytes memory bad = abi.encodePacked(r, flipped, v == 27 ? uint8(28) : uint8(27));
        vm.expectRevert(abi.encodeWithSelector(ECDSA.ECDSAInvalidSignatureS.selector, flipped));
        _relay(a, bad);
    }

    function test_R07_badLengthAndZeroSignerAreRejected() public {
        Action memory a = _action(alice, KIND_TRAIN);
        vm.expectRevert(abi.encodeWithSelector(ECDSA.ECDSAInvalidSignatureLength.selector, 64));
        _relay(a, new bytes(64));
        vm.expectRevert(ECDSA.ECDSAInvalidSignature.selector);
        _relay(a, new bytes(65));
        // ecrecover's zero address must not pass as "user = address(0)"
        a.user = address(0);
        vm.expectRevert(ECDSA.ECDSAInvalidSignature.selector);
        _relay(a, new bytes(65));
    }

    function _split(bytes memory sig) private pure returns (bytes32 r, bytes32 ss, uint8 v) {
        assembly {
            r := mload(add(sig, 32))
            ss := mload(add(sig, 64))
            v := byte(0, mload(add(sig, 96)))
        }
    }

    // ---- rule 8 ----

    function test_R08_appendedCalldataCannotImpersonate() public {
        _approveGateway(alice);
        // bob signs a transfer "from alice" and an ERC-2771 style suffix claims alice is the sender
        Transfer memory t = _transferIntent(alice, bob, 10e6);
        bytes memory data = abi.encodeCall(s.gateway.executeTransfer, (t, _sig(bobKey, t), noPermit));
        vm.prank(relayer);
        (bool ok, bytes memory ret) = address(s.gateway).call(bytes.concat(data, bytes20(alice)));
        assertFalse(ok);
        assertEq(bytes4(ret), IIntentVerifier.InvalidSigner.selector);

        // ...and a stranger with alice's address appended is still a stranger
        vm.prank(stranger);
        (ok, ret) = address(s.gateway).call(bytes.concat(data, bytes20(alice)));
        assertFalse(ok);
        assertEq(bytes4(ret), IPetGateway.NotAuthorisedSubmitter.selector);
    }

    function test_R08_onlyRelayerOrUserMaySubmit() public {
        Action memory a = _action(alice, KIND_TRAIN);
        bytes memory sig = _sig(aliceKey, a);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(IPetGateway.NotAuthorisedSubmitter.selector, stranger));
        s.gateway.executeAction(a, sig, noPermit);

        uint256 tankBefore = address(s.tank).balance;
        vm.prank(alice);
        s.gateway.executeAction(a, sig, noPermit);
        assertEq(address(s.tank).balance, tankBefore, "self-submitted intents are not reimbursed");
    }

    // ---- rule 10 ----

    function test_R10_permitFrontRunDoesNotBlockTheUser() public {
        Transfer memory t = _transferIntent(alice, bob, 10e6);
        bytes memory sig = _sig(aliceKey, t);
        Permit memory p = _permit(alice, aliceKey, 100e6);
        vm.prank(stranger);
        s.pbUSD.permit(alice, address(s.gateway), p.value, p.deadline, p.v, p.r, p.s);
        vm.prank(relayer);
        s.gateway.executeTransfer(t, sig, p);
        assertEq(s.pbUSD.balanceOf(bob), 1_010e6);
    }

    function test_R10_permitMakesTheFirstTransferGasless() public {
        assertEq(alice.balance, 0);
        Transfer memory t = _transferIntent(alice, bob, 10e6);
        bytes memory sig = _sig(aliceKey, t);
        Permit memory p = _permit(alice, aliceKey, 100e6);
        vm.prank(relayer);
        s.gateway.executeTransfer(t, sig, p);
        assertEq(s.pbUSD.balanceOf(bob), 1_010e6);
        assertGt(s.pbUSD.balanceOf(address(s.treasury)), 0);
    }

    function test_R10_brokenPermitWithoutAllowanceFails() public {
        Transfer memory t = _transferIntent(alice, bob, 10e6);
        bytes memory sig = _sig(aliceKey, t);
        Permit memory p = _permit(bob, bobKey, 100e6); // bob's permit, alice's intent
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(IPetGateway.InsufficientAllowance.selector, 0, 10e6));
        s.gateway.executeTransfer(t, sig, p);
    }

    // ---- rule 15 ----

    /// @dev The strings in ABI.md are what wallets sign. A silent change would break every client.
    function test_R15_typeStringsAndDomainMatchAbiDoc() public view {
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("ProveOrBreak"),
                keccak256("1"),
                block.chainid,
                address(s.verifier)
            )
        );
        assertEq(s.verifier.domainSeparator(), domain);
        domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("ProveOrBreakResults"),
                keccak256("1"),
                block.chainid,
                address(s.resultOracle)
            )
        );
        assertEq(s.resultOracle.domainSeparator(), domain);
        domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Prove or Break USD"),
                keccak256("1"),
                block.chainid,
                address(s.pbUSD)
            )
        );
        assertEq(s.pbUSD.DOMAIN_SEPARATOR(), domain);
    }

    function testFuzz_R15_anyChangedFieldBreaksTheSignature(uint256 which, uint256 delta) public {
        _approveGateway(alice);
        delta = bound(delta, 1, 1e6);
        Transfer memory t = _transferIntent(alice, bob, 10e6);
        bytes memory sig = _sig(aliceKey, t);
        which %= 4;
        if (which == 0) t.to = address(uint160(t.to) + uint160(delta));
        if (which == 1) t.amount += delta;
        if (which == 2) t.maxFee += delta;
        if (which == 3) t.deadline += delta;
        vm.prank(relayer);
        vm.expectPartialRevert(IIntentVerifier.InvalidSigner.selector);
        s.gateway.executeTransfer(t, sig, noPermit);
    }

    function test_R15_oneIntentTypeCannotBeUsedAsAnother() public {
        _approveGateway(alice);
        Transfer memory t = _transferIntent(alice, bob, 10e6);
        bytes memory sig = _sig(aliceKey, t);
        Redeem memory r = Redeem(t.user, t.to, t.amount, t.maxFee, t.nonce, t.deadline); // same field layout
        vm.prank(relayer);
        vm.expectPartialRevert(IIntentVerifier.InvalidSigner.selector);
        s.gateway.executeRedeem(r, sig, noPermit);
    }
}
