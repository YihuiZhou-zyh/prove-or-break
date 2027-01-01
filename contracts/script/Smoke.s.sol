// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script} from "forge-std/Script.sol";
import {IntentHash} from "../src/lib/IntentHash.sol";
import {PetGateway} from "../src/PetGateway.sol";
import {PbUSD} from "../src/PbUSD.sol";
import {MockUSD} from "../src/MockUSD.sol";
import {ReservePool} from "../src/ReservePool.sol";
import {PrizePool} from "../src/PrizePool.sol";
import {ResultOracle} from "../src/ResultOracle.sol";
import {AccountPolicy} from "../src/AccountPolicy.sol";
import {IntentVerifier} from "../src/IntentVerifier.sol";
import "../src/interfaces/Intents.sol";

/// @notice One real transaction per step against a local anvil, driven by e2e-anvil.sh. Test keys only.
contract Smoke is Script {
    uint256 private constant USER_PK = uint256(keccak256("smoke user"));
    uint256 private constant SESSION_PK = uint256(keccak256("smoke session"));
    uint256 private constant PRIZE = 50e6;

    PetGateway private gw;
    IntentVerifier private verifier;
    PbUSD private pbUSD;
    address private user = vm.addr(USER_PK);

    function setUp() public {
        require(block.chainid == 31337, "anvil only");
        gw = PetGateway(vm.envAddress("PET_GATEWAY"));
        verifier = IntentVerifier(address(gw.verifier()));
        pbUSD = PbUSD(address(gw.pbUSD()));
    }

    /// @dev Deployer and validators: money for the user and a round with one prize.
    function prepare(uint256 round) external {
        PrizePool prize = PrizePool(address(gw.prizePool()));
        ResultOracle oracle = ResultOracle(address(prize.resultOracle()));
        ReservePool pool = ReservePool(address(gw.pool()));
        bytes32 root = prize.leafOf(round, user, PRIZE);

        uint256[] memory pks = vm.envUint("VALIDATOR_KEYS", ",");
        if (vm.addr(pks[0]) > vm.addr(pks[1])) (pks[0], pks[1]) = (pks[1], pks[0]);
        bytes[] memory sigs = new bytes[](2);
        for (uint256 i = 0; i < 2; ++i) {
            bytes32 h = keccak256(
                abi.encode(keccak256("Result(uint256 round,bytes32 root,uint256 total)"), round, root, PRIZE)
            );
            sigs[i] = _sign(pks[i], oracle.domainSeparator(), h);
        }

        vm.startBroadcast(vm.envUint("DEPLOYER_PRIVATE_KEY"));
        MockUSD(address(pool.reserveToken())).approve(address(pool), type(uint256).max);
        pool.deposit(500e6, user);
        pool.deposit(PRIZE, vm.addr(vm.envUint("DEPLOYER_PRIVATE_KEY")));
        pbUSD.approve(address(prize), PRIZE);
        prize.fund(round, PRIZE);
        oracle.submitResult(round, root, PRIZE, sigs);
        vm.stopBroadcast();
    }

    function vip(uint8 tier) external {
        AccountPolicy policy = AccountPolicy(address(gw.policy()));
        vm.broadcast(vm.envUint("DEPLOYER_PRIVATE_KEY"));
        policy.setVip(user, tier, type(uint64).max);
    }

    function action(uint8 kind, bool bySession, uint256 permitValue, uint256 maxFee) external {
        Action memory a =
            Action(user, kind, keccak256(abi.encode(block.timestamp)), maxFee, verifier.nonces(user), _deadline());
        bytes32 h =
            keccak256(abi.encode(IntentHash.ACTION_TYPEHASH, a.user, a.kind, a.ref, a.maxFee, a.nonce, a.deadline));
        bytes memory sig = _intentSig(bySession ? SESSION_PK : USER_PK, h);
        Permit memory p = _permit(permitValue);
        vm.broadcast(vm.envUint("RELAYER_KEY"));
        gw.executeAction(a, sig, p);
    }

    function delegate(uint256 kinds, uint256 maxFee) external {
        Delegate memory d = Delegate(
            user, vm.addr(SESSION_PK), kinds, 20e6, block.timestamp + 7 days, maxFee, verifier.nonces(user), _deadline()
        );
        bytes32 h = keccak256(
            abi.encode(
                IntentHash.DELEGATE_TYPEHASH,
                d.user,
                d.key,
                d.kinds,
                d.spendLimit,
                d.expiry,
                d.maxFee,
                d.nonce,
                d.deadline
            )
        );
        bytes memory sig = _intentSig(USER_PK, h);
        Permit memory none;
        vm.broadcast(vm.envUint("RELAYER_KEY"));
        gw.executeDelegate(d, sig, none);
    }

    function send(uint256 amount) external {
        Transfer memory t = Transfer(user, address(0xB0B0000), amount, 5e6, verifier.nonces(user), _deadline());
        bytes memory sig = _intentSig(
            USER_PK,
            keccak256(abi.encode(IntentHash.TRANSFER_TYPEHASH, t.user, t.to, t.amount, t.maxFee, t.nonce, t.deadline))
        );
        Permit memory none;
        vm.broadcast(vm.envUint("RELAYER_KEY"));
        gw.executeTransfer(t, sig, none);
    }

    function redeem(uint256 amount) external {
        Redeem memory r = Redeem(user, user, amount, 5e6, verifier.nonces(user), _deadline());
        bytes memory sig = _intentSig(
            USER_PK,
            keccak256(abi.encode(IntentHash.REDEEM_TYPEHASH, r.user, r.to, r.amount, r.maxFee, r.nonce, r.deadline))
        );
        Permit memory none;
        vm.broadcast(vm.envUint("RELAYER_KEY"));
        gw.executeRedeem(r, sig, none);
    }

    function claim(uint256 round, address to) external {
        if (to == address(0)) to = user;
        Claim memory c = Claim(user, to, round, PRIZE, verifier.nonces(user), _deadline());
        bytes memory sig = _intentSig(
            USER_PK,
            keccak256(abi.encode(IntentHash.CLAIM_TYPEHASH, c.user, c.to, c.round, c.amount, c.nonce, c.deadline))
        );
        Permit memory none;
        vm.broadcast(vm.envUint("RELAYER_KEY"));
        gw.executeClaim(c, new bytes32[](0), sig, none);
    }

    function _deadline() private view returns (uint256) {
        return block.timestamp + 1 hours;
    }

    function _intentSig(uint256 pk, bytes32 h) private view returns (bytes memory) {
        return _sign(pk, verifier.domainSeparator(), h);
    }

    function _sign(uint256 pk, bytes32 domain, bytes32 h) private pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, keccak256(abi.encodePacked(hex"1901", domain, h)));
        return abi.encodePacked(r, s, v);
    }

    function _permit(uint256 value) private view returns (Permit memory p) {
        if (value == 0) return p;
        p.value = value;
        p.deadline = _deadline();
        bytes32 h = keccak256(
            abi.encode(
                keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"),
                user,
                address(gw),
                value,
                pbUSD.nonces(user),
                p.deadline
            )
        );
        (p.v, p.r, p.s) = vm.sign(USER_PK, keccak256(abi.encodePacked(hex"1901", pbUSD.DOMAIN_SEPARATOR(), h)));
    }
}
