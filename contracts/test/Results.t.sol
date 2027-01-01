// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Base} from "./Base.t.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ResultOracle} from "../src/ResultOracle.sol";
import {IResultOracle} from "../src/interfaces/IResultOracle.sol";
import {IPrizePool} from "../src/interfaces/IPrizePool.sol";
import "../src/interfaces/Intents.sol";

/// @notice Rules 3 (double claims) and 14 (forged results).
contract ResultsTest is Base {
    bytes32 constant ROOT = keccak256("root");

    // ---- rule 14 ----

    function test_R14_needsThresholdSignatures() public {
        bytes[] memory sigs = _validatorSigs(1, 1, ROOT, 10);
        vm.expectRevert(abi.encodeWithSelector(IResultOracle.NotEnoughSignatures.selector, 1, 2));
        s.resultOracle.submitResult(1, ROOT, 10, sigs);
    }

    function test_R14_duplicateAndUnsortedSignersAreRejected() public {
        bytes[] memory sigs = _validatorSigs(2, 1, ROOT, 10);
        bytes memory first = sigs[0];
        sigs[0] = sigs[1];
        vm.expectRevert(IResultOracle.SignersNotAscending.selector); // the same signer twice
        s.resultOracle.submitResult(1, ROOT, 10, sigs);
        sigs[1] = first;
        vm.expectRevert(IResultOracle.SignersNotAscending.selector); // descending
        s.resultOracle.submitResult(1, ROOT, 10, sigs);
    }

    function test_R14_strangersSignatureIsRejected() public {
        bytes[] memory sigs = new bytes[](2);
        bytes32 h = _resultHash(1, ROOT, 10);
        bool aliceFirst = alice < bob;
        sigs[0] = _sign(aliceFirst ? aliceKey : bobKey, s.resultOracle.domainSeparator(), h);
        sigs[1] = _sign(aliceFirst ? bobKey : aliceKey, s.resultOracle.domainSeparator(), h);
        vm.expectRevert(abi.encodeWithSelector(IResultOracle.NotAValidator.selector, aliceFirst ? alice : bob));
        s.resultOracle.submitResult(1, ROOT, 10, sigs);
    }

    function test_R14_signaturesAreBoundToRoundRootTotalChainAndContract() public {
        bytes[] memory sigs = _validatorSigs(2, 1, ROOT, 10);
        vm.expectRevert();
        s.resultOracle.submitResult(2, ROOT, 10, sigs);
        vm.expectRevert();
        s.resultOracle.submitResult(1, keccak256("other"), 10, sigs);
        vm.expectRevert();
        s.resultOracle.submitResult(1, ROOT, 11, sigs);

        address[] memory validators = new address[](3);
        for (uint256 i = 0; i < 3; ++i) {
            validators[i] = vm.addr(validatorPks[i]);
        }
        ResultOracle other = new ResultOracle(address(s.manager), validators, 2, 1 hours);
        vm.expectRevert();
        other.submitResult(1, ROOT, 10, sigs);

        vm.chainId(945);
        vm.expectRevert();
        s.resultOracle.submitResult(1, ROOT, 10, sigs);
        vm.chainId(31337);
        s.resultOracle.submitResult(1, ROOT, 10, sigs);
    }

    function test_R14_notFinalBeforeTheChallengePeriodEnds() public {
        s.resultOracle.submitResult(1, ROOT, 10, _validatorSigs(3, 1, ROOT, 10));
        vm.warp(START + cfg.challengePeriod - 1);
        vm.expectRevert(abi.encodeWithSelector(IResultOracle.ResultNotFinal.selector, 1));
        s.resultOracle.finalResult(1);
        vm.warp(START + cfg.challengePeriod);
        (bytes32 root, uint256 total) = s.resultOracle.finalResult(1);
        assertEq(root, ROOT);
        assertEq(total, 10);
    }

    function test_R14_onlyOneResultPerRound() public {
        s.resultOracle.submitResult(1, ROOT, 10, _validatorSigs(2, 1, ROOT, 10));
        bytes32 other = keccak256("other");
        bytes[] memory sigs = _validatorSigs(3, 1, other, 10);
        vm.expectRevert(abi.encodeWithSelector(IResultOracle.ResultExists.selector, 1));
        s.resultOracle.submitResult(1, other, 10, sigs);
        vm.warp(START + cfg.challengePeriod);
        vm.expectRevert(abi.encodeWithSelector(IResultOracle.ResultExists.selector, 1));
        s.resultOracle.submitResult(1, other, 10, sigs);
    }

    function test_R14_vetoKillsAResultAndItsSignatures() public {
        bytes[] memory sigs = _validatorSigs(2, 1, ROOT, 10);
        s.resultOracle.submitResult(1, ROOT, 10, sigs);
        vm.prank(resultVeto);
        s.resultOracle.veto(1, "wrong scores");
        vm.expectRevert(abi.encodeWithSelector(IResultOracle.ResultWasVetoed.selector, 1, ROOT));
        s.resultOracle.submitResult(1, ROOT, 10, sigs);

        // a corrected root can follow
        bytes32 fixedRoot = keccak256("fixed");
        s.resultOracle.submitResult(1, fixedRoot, 10, _validatorSigs(2, 1, fixedRoot, 10));
        vm.warp(START + cfg.challengePeriod);
        vm.prank(resultVeto);
        vm.expectRevert(abi.encodeWithSelector(IResultOracle.NothingToVeto.selector, 1));
        s.resultOracle.veto(1, "too late");
    }

    function test_R14_removedValidatorsSignatureNoLongerCounts() public {
        address[] memory v = new address[](2);
        (v[0], v[1]) = alice < bob ? (alice, bob) : (bob, alice);
        _scheduled(resultAdmin, address(s.resultOracle), abi.encodeCall(s.resultOracle.setValidators, (v, 2)));
        assertFalse(s.resultOracle.isValidator(vm.addr(validatorPks[0])));
        bytes[] memory sigs = _validatorSigs(2, 1, ROOT, 10);
        vm.expectPartialRevert(IResultOracle.NotAValidator.selector);
        s.resultOracle.submitResult(1, ROOT, 10, sigs);
    }

    function test_R14_validatorSetRules() public {
        address m = address(s.manager);
        address[] memory v = new address[](4);
        (v[0], v[1], v[2], v[3]) = (address(1), address(2), address(3), address(4));
        vm.expectRevert(IResultOracle.BadValidatorSet.selector); // 2 of 4 is no majority
        new ResultOracle(m, v, 2, 1 hours);
        vm.expectRevert(IResultOracle.BadValidatorSet.selector);
        new ResultOracle(m, v, 5, 1 hours);
        v[3] = address(3);
        vm.expectRevert(IResultOracle.BadValidatorSet.selector); // duplicate
        new ResultOracle(m, v, 3, 1 hours);
        address[] memory one = new address[](1);
        one[0] = address(1);
        vm.expectRevert(IResultOracle.BadValidatorSet.selector); // a single signer is never enough
        new ResultOracle(m, one, 1, 1 hours);
    }

    // ---- rule 3 ----

    function test_R03_doubleClaimIsRejected() public {
        (bytes32[] memory proof,) = _finalRound(1, 50e6, 60e6);
        s.prizePool.claim(1, alice, 50e6, proof);
        assertEq(s.pbUSD.balanceOf(alice), 1_050e6);
        vm.expectRevert(abi.encodeWithSelector(IPrizePool.AlreadyClaimed.selector, 1, alice));
        s.prizePool.claim(1, alice, 50e6, proof);

        // nor through the gateway
        Claim memory c = _claimIntent(alice, alice, 1, 50e6);
        bytes memory sig = _sig(aliceKey, c);
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(IPrizePool.AlreadyClaimed.selector, 1, alice));
        s.gateway.executeClaim(c, proof, sig, noPermit);
    }

    function test_R03_claimAlwaysPaysTheWinnerWhoeverSubmits() public {
        (bytes32[] memory proof,) = _finalRound(1, 50e6, 60e6);
        vm.prank(stranger);
        s.prizePool.claim(1, alice, 50e6, proof);
        assertEq(s.pbUSD.balanceOf(alice), 1_050e6);
        assertEq(s.pbUSD.balanceOf(stranger), 0);
    }

    function test_R03_leafIsBoundToRoundAccountAmountContractAndChain() public {
        (bytes32[] memory proof,) = _finalRound(1, 50e6, 60e6);
        _finalRound(2, 50e6, 60e6);
        vm.expectRevert(IPrizePool.InvalidProof.selector);
        s.prizePool.claim(2, alice, 50e6, proof);
        vm.expectRevert(IPrizePool.InvalidProof.selector);
        s.prizePool.claim(1, bob, 50e6, proof);
        vm.expectRevert(IPrizePool.InvalidProof.selector);
        s.prizePool.claim(1, alice, 50e6 + 1, proof);
        vm.expectRevert(IPrizePool.InvalidProof.selector);
        s.prizePool.claim(1, alice, 50e6, new bytes32[](0));
        vm.chainId(945);
        vm.expectRevert(IPrizePool.InvalidProof.selector);
        s.prizePool.claim(1, alice, 50e6, proof);
        vm.chainId(31337);

        assertEq(
            s.prizePool.leafOf(1, alice, 50e6),
            keccak256(bytes.concat(keccak256(abi.encode(block.chainid, address(s.prizePool), uint256(1), alice, 50e6))))
        );
    }

    function test_R03_claimNeedsAFinalResult() public {
        (bytes32 root, bytes32[] memory proof,) = _tree(1, 50e6, 60e6);
        _fund(1, 110e6);
        vm.expectRevert(abi.encodeWithSelector(IResultOracle.ResultNotFinal.selector, 1));
        s.prizePool.claim(1, alice, 50e6, proof);
        s.resultOracle.submitResult(1, root, 110e6, _validatorSigs(2, 1, root, 110e6));
        vm.expectRevert(abi.encodeWithSelector(IResultOracle.ResultNotFinal.selector, 1));
        s.prizePool.claim(1, alice, 50e6, proof);
    }

    function test_R14_claimsNeedFullFundingAndStopAtTheTotal() public {
        // validators signed a total that is too small for the tree
        (bytes32 root, bytes32[] memory pa, bytes32[] memory pb) = _tree(1, 50e6, 60e6);
        s.resultOracle.submitResult(1, root, 80e6, _validatorSigs(2, 1, root, 80e6));
        vm.warp(START + cfg.challengePeriod);
        _fund(1, 79e6);
        vm.expectRevert(abi.encodeWithSelector(IPrizePool.RoundUnderfunded.selector, 1, 79e6, 80e6));
        s.prizePool.claim(1, alice, 50e6, pa);
        _fund(1, 100e6); // more than the total: still capped by it
        s.prizePool.claim(1, alice, 50e6, pa);
        vm.expectRevert(abi.encodeWithSelector(IPrizePool.RoundTotalExceeded.selector, 1, 30e6, 60e6));
        s.prizePool.claim(1, bob, 60e6, pb);
    }

    function test_R14_oneRoundCannotSpendAnothersMoney() public {
        _fund(2, 500e6);
        (bytes32 root, bytes32[] memory pa,) = _tree(1, 50e6, 60e6);
        s.resultOracle.submitResult(1, root, 110e6, _validatorSigs(2, 1, root, 110e6));
        vm.warp(START + cfg.challengePeriod);
        vm.expectRevert(abi.encodeWithSelector(IPrizePool.RoundUnderfunded.selector, 1, 0, 110e6));
        s.prizePool.claim(1, alice, 50e6, pa);
    }

    function test_gaslessClaimToAnotherAddress() public {
        (bytes32[] memory proof,) = _finalRound(1, 50e6, 60e6);
        Claim memory c = _claimIntent(alice, stranger, 1, 50e6);
        bytes memory sig = _sig(aliceKey, c);
        Permit memory p = _permit(alice, aliceKey, 50e6);
        vm.prank(relayer);
        s.gateway.executeClaim(c, proof, sig, p);
        assertEq(s.pbUSD.balanceOf(stranger), 50e6);
        assertEq(s.pbUSD.balanceOf(alice), 1_000e6);
    }

    function test_guardianCanStopClaims() public {
        (bytes32[] memory proof,) = _finalRound(1, 50e6, 60e6);
        vm.prank(guardian);
        s.prizePool.pause();
        vm.expectRevert(Pausable.EnforcedPause.selector);
        s.prizePool.claim(1, alice, 50e6, proof);
        _scheduled(admin, address(s.prizePool), abi.encodeCall(s.prizePool.unpause, ()));
        s.prizePool.claim(1, alice, 50e6, proof);
    }
}
