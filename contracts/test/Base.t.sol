// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Test} from "forge-std/Test.sol";
import {Deployer} from "../script/Deployer.sol";
import {IntentHash} from "../src/lib/IntentHash.sol";
import "../src/interfaces/Intents.sol";

/// @notice Full deployment with a separate account for every role, plus signing helpers.
abstract contract Base is Test, Deployer {
    uint256 internal constant GAS_PRICE = 10 gwei;
    uint256 internal constant NO_LIMIT = type(uint256).max;
    uint256 internal constant START = 1_800_000_000;

    /// @dev The settings tests refer to. (solc cannot copy the whole Config to storage.)
    struct Settings {
        uint32 minDelay;
        uint256 mintLimit;
        uint256 redeemLimit;
        uint256 challengePeriod;
    }

    Settings internal cfg;
    System internal s;

    address internal admin = makeAddr("admin");
    address internal guardian = makeAddr("guardian");
    address internal pricing = makeAddr("pricing");
    address internal rateSetter = makeAddr("rateSetter");
    address internal tankManager = makeAddr("tankManager");
    address internal treasurer = makeAddr("treasurer");
    address internal limitsRaiser = makeAddr("limitsRaiser");
    address internal limitsLowerer = makeAddr("limitsLowerer");
    address internal compliance = makeAddr("compliance");
    address internal vipManager = makeAddr("vipManager");
    address internal resultAdmin = makeAddr("resultAdmin");
    address internal resultVeto = makeAddr("resultVeto");
    address internal relayer = makeAddr("relayer");
    address internal stranger = makeAddr("stranger");

    address internal alice;
    uint256 internal aliceKey;
    address internal bob;
    uint256 internal bobKey;
    address internal sessionKey;
    uint256 internal sessionPk;

    uint256[3] internal validatorPks;
    Permit internal noPermit;

    function setUp() public virtual {
        vm.warp(START);
        vm.txGasPrice(GAS_PRICE);
        (alice, aliceKey) = makeAddrAndKey("alice");
        (bob, bobKey) = makeAddrAndKey("bob");
        (sessionKey, sessionPk) = makeAddrAndKey("sessionKey");

        Config memory c = _testConfig();
        cfg = Settings(c.minDelay, c.mintLimit, c.redeemLimit, c.challengePeriod);
        s = _deploy(c);

        vm.deal(address(s.tank), 1000 ether);
        vm.deal(relayer, 100 ether);
        s.reserveToken.mint(address(this), 1_000_000e6);
        s.reserveToken.approve(address(s.pool), NO_LIMIT);
        s.pool.deposit(1_000e6, alice);
        s.pool.deposit(1_000e6, bob);
    }

    function _testConfig() internal returns (Config memory c) {
        c = _defaultConfig(address(this), _makeValidators());
        c.holders = [
            admin,
            guardian,
            pricing,
            rateSetter,
            tankManager,
            treasurer,
            limitsRaiser,
            limitsLowerer,
            compliance,
            vipManager,
            resultAdmin,
            resultVeto,
            relayer,
            address(0)
        ];
    }

    function _makeValidators() internal returns (address[] memory v) {
        for (uint256 i = 0; i < 3; ++i) {
            validatorPks[i] = uint256(keccak256(abi.encode("validator", i)));
        }
        for (uint256 i = 1; i < 3; ++i) {
            for (uint256 j = i; j > 0 && vm.addr(validatorPks[j - 1]) > vm.addr(validatorPks[j]); --j) {
                (validatorPks[j - 1], validatorPks[j]) = (validatorPks[j], validatorPks[j - 1]);
            }
        }
        v = new address[](3);
        for (uint256 i = 0; i < 3; ++i) {
            v[i] = vm.addr(validatorPks[i]);
        }
    }

    // ---- intents ----

    function _nonce(address user) internal view returns (uint256) {
        return s.verifier.nonces(user);
    }

    /// @dev Free (maxFee 0), except for the refill, which can only be paid.
    function _action(address user, uint8 kind) internal view returns (Action memory) {
        uint256 maxFee = kind == KIND_ENERGY_REFILL ? 5e6 : 0;
        return Action(user, kind, keccak256("ref"), maxFee, _nonce(user), block.timestamp + 10 minutes);
    }

    function _paidAction(address user, uint8 kind) internal view returns (Action memory a) {
        a = _action(user, kind);
        a.maxFee = 5e6;
    }

    function _transferIntent(address user, address to, uint256 amount) internal view returns (Transfer memory) {
        return Transfer(user, to, amount, 5e6, _nonce(user), block.timestamp + 10 minutes);
    }

    function _redeemIntent(address user, address to, uint256 amount) internal view returns (Redeem memory) {
        return Redeem(user, to, amount, 5e6, _nonce(user), block.timestamp + 10 minutes);
    }

    function _claimIntent(address user, address to, uint256 round, uint256 amount)
        internal
        view
        returns (Claim memory)
    {
        return Claim(user, to, round, amount, _nonce(user), block.timestamp + 10 minutes);
    }

    /// @dev Free; set maxFee to make it paid.
    function _delegateIntent(address user, address key, uint256 kinds, uint256 limit)
        internal
        view
        returns (Delegate memory)
    {
        return
            Delegate(user, key, kinds, limit, block.timestamp + 7 days, 0, _nonce(user), block.timestamp + 10 minutes);
    }

    // ---- signatures ----

    function _sign(uint256 pk, bytes32 domain, bytes32 structHash) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 ss) = vm.sign(pk, keccak256(abi.encodePacked(hex"1901", domain, structHash)));
        return abi.encodePacked(r, ss, v);
    }

    function _signIntent(uint256 pk, bytes32 structHash) internal view returns (bytes memory) {
        return _sign(pk, s.verifier.domainSeparator(), structHash);
    }

    function _sig(uint256 pk, Action memory a) internal view returns (bytes memory) {
        return _signIntent(
            pk, keccak256(abi.encode(IntentHash.ACTION_TYPEHASH, a.user, a.kind, a.ref, a.maxFee, a.nonce, a.deadline))
        );
    }

    function _sig(uint256 pk, Transfer memory t) internal view returns (bytes memory) {
        return _signIntent(
            pk,
            keccak256(abi.encode(IntentHash.TRANSFER_TYPEHASH, t.user, t.to, t.amount, t.maxFee, t.nonce, t.deadline))
        );
    }

    function _sig(uint256 pk, Redeem memory r) internal view returns (bytes memory) {
        return _signIntent(
            pk, keccak256(abi.encode(IntentHash.REDEEM_TYPEHASH, r.user, r.to, r.amount, r.maxFee, r.nonce, r.deadline))
        );
    }

    function _sig(uint256 pk, Claim memory c) internal view returns (bytes memory) {
        return _signIntent(
            pk, keccak256(abi.encode(IntentHash.CLAIM_TYPEHASH, c.user, c.to, c.round, c.amount, c.nonce, c.deadline))
        );
    }

    function _sig(uint256 pk, Delegate memory d) internal view returns (bytes memory) {
        return _signIntent(
            pk,
            keccak256(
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
            )
        );
    }

    function _permit(address owner, uint256 pk, uint256 value) internal view returns (Permit memory p) {
        p.value = value;
        p.deadline = block.timestamp + 10 minutes;
        bytes32 h = keccak256(
            abi.encode(
                keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"),
                owner,
                address(s.gateway),
                value,
                s.pbUSD.nonces(owner),
                p.deadline
            )
        );
        (p.v, p.r, p.s) = vm.sign(pk, keccak256(abi.encodePacked(hex"1901", s.pbUSD.DOMAIN_SEPARATOR(), h)));
    }

    // ---- shortcuts ----

    function _approveGateway(address user) internal {
        vm.prank(user);
        s.pbUSD.approve(address(s.gateway), NO_LIMIT);
    }

    /// @dev Move past the minimum interval between two actions of one user.
    function _tick() internal {
        vm.warp(vm.getBlockTimestamp() + 2);
    }

    function _relay(Action memory a, bytes memory sig) internal {
        vm.prank(relayer);
        s.gateway.executeAction(a, sig, noPermit);
    }

    function _relayAction(address user, uint256 pk, uint8 kind) internal {
        Action memory a = _action(user, kind);
        _relay(a, _sig(pk, a));
        _tick();
    }

    function _relayPaidAction(address user, uint256 pk, uint8 kind) internal {
        Action memory a = _paidAction(user, kind);
        _relay(a, _sig(pk, a));
        _tick();
    }

    /// @dev Burn today's free actions.
    function _useFreeActions(address user, uint256 pk) internal {
        (, uint256 free) = s.policy.remainingToday(user);
        for (uint256 i = 0; i < free; ++i) {
            _relayAction(user, pk, KIND_TRAIN);
        }
    }

    /// @dev A delayed role schedules, waits and then calls the target itself.
    function _scheduled(address holder, address target, bytes memory data) internal {
        vm.prank(holder);
        s.manager.schedule(target, data, 0);
        vm.warp(vm.getBlockTimestamp() + cfg.minDelay);
        vm.prank(holder);
        _call(target, data);
    }

    function _call(address target, bytes memory data) internal {
        (bool ok, bytes memory ret) = target.call(data);
        if (!ok) {
            assembly {
                revert(add(ret, 32), mload(ret))
            }
        }
    }

    function _blacklist(address account) internal {
        vm.prank(compliance);
        s.policy.blacklist(account, "test");
    }

    function _vip(address account, uint8 tier) internal {
        vm.prank(vipManager);
        s.policy.setVip(account, tier, type(uint64).max);
    }

    // ---- results ----

    function _resultHash(uint256 round, bytes32 root, uint256 total) internal pure returns (bytes32) {
        return keccak256(abi.encode(keccak256("Result(uint256 round,bytes32 root,uint256 total)"), round, root, total));
    }

    function _validatorSigs(uint256 n, uint256 round, bytes32 root, uint256 total)
        internal
        view
        returns (bytes[] memory sigs)
    {
        sigs = new bytes[](n);
        for (uint256 i = 0; i < n; ++i) {
            sigs[i] = _sign(validatorPks[i], s.resultOracle.domainSeparator(), _resultHash(round, root, total));
        }
    }

    function _hashPair(bytes32 a, bytes32 b) internal pure returns (bytes32) {
        return a < b ? keccak256(abi.encode(a, b)) : keccak256(abi.encode(b, a));
    }

    function _tree(uint256 round, uint256 a, uint256 b)
        internal
        view
        returns (bytes32 root, bytes32[] memory proofAlice, bytes32[] memory proofBob)
    {
        bytes32 la = s.prizePool.leafOf(round, alice, a);
        bytes32 lb = s.prizePool.leafOf(round, bob, b);
        (proofAlice, proofBob) = (new bytes32[](1), new bytes32[](1));
        (proofAlice[0], proofBob[0]) = (lb, la);
        root = _hashPair(la, lb);
    }

    function _fund(uint256 round, uint256 amount) internal {
        s.pool.deposit(amount, address(this));
        s.pbUSD.approve(address(s.prizePool), amount);
        s.prizePool.fund(round, amount);
    }

    /// @dev Two-leaf round: alice gets a, bob gets b. Funded and final on return.
    function _finalRound(uint256 round, uint256 a, uint256 b)
        internal
        returns (bytes32[] memory proofAlice, bytes32[] memory proofBob)
    {
        bytes32 root;
        (root, proofAlice, proofBob) = _tree(round, a, b);
        _fund(round, a + b);
        s.resultOracle.submitResult(round, root, a + b, _validatorSigs(2, round, root, a + b));
        vm.warp(vm.getBlockTimestamp() + cfg.challengePeriod);
    }
}
