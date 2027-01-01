// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Base} from "./Base.t.sol";
import {IGasTank} from "../src/interfaces/IGasTank.sol";
import "../src/interfaces/Intents.sol";

/// @notice Random sequences of honest and hostile calls. Two users, one relayer, one thief, passing time.
contract InvariantsTest is Base {
    uint256 private constant ROUNDS = 4;

    mapping(address => uint256) private _lastNonce;
    mapping(uint256 day => uint256) private _outflow;
    mapping(uint256 round => uint256) private _paidOut;
    mapping(address => uint256) private _executed;
    mapping(address => uint256) private _cancelled;
    bytes32[][2][ROUNDS] private _proofs;
    bytes private _lastSig;
    Transfer private _lastTransfer;
    bool private _haveLast;
    bool private _nonceWentBack;
    bool private _replayWorked;
    uint256 private _tankStart;

    // what the run really exercised, checked in afterInvariant
    uint256 private _ok;

    function setUp() public override {
        super.setUp();
        _approveGateway(alice);
        _approveGateway(bob);
        for (uint256 r = 0; r < ROUNDS; ++r) {
            (_proofs[r][0], _proofs[r][1]) = _finalRound(r, 10e6 + r, 20e6 + r);
        }
        // Small budgets, so that the sequences really run into them.
        _scheduled(
            tankManager,
            address(s.tank),
            abi.encodeCall(s.tank.setLimits, (IGasTank.Limits(30 gwei, 0.005 ether, 0.02 ether, 0.01 ether)))
        );
        _tankStart = address(s.tank).balance;

        bytes4[] memory f = new bytes4[](10);
        f[0] = this.act.selector;
        f[1] = this.send.selector;
        f[2] = this.redeemRelayed.selector;
        f[3] = this.redeemDirect.selector;
        f[4] = this.mint.selector;
        f[5] = this.claimPrize.selector;
        f[6] = this.cancel.selector;
        f[7] = this.replay.selector;
        f[8] = this.attack.selector;
        f[9] = this.passTime.selector;
        targetContract(address(this));
        targetSelector(FuzzSelector(address(this), f));
    }

    modifier tracked() {
        uint256 day = vm.getBlockTimestamp() / 1 days;
        uint256 before = address(s.tank).balance;
        _;
        _outflow[day] += before - address(s.tank).balance;
        address[2] memory users = [alice, bob];
        for (uint256 i = 0; i < 2; ++i) {
            uint256 n = _nonce(users[i]);
            if (n < _lastNonce[users[i]]) _nonceWentBack = true;
            _lastNonce[users[i]] = n;
        }
        _tick();
    }

    function _user(uint256 seed) private view returns (address user, uint256 pk) {
        return seed % 2 == 0 ? (alice, aliceKey) : (bob, bobKey);
    }

    function _gateway(bytes memory data) private returns (bool ok) {
        vm.prank(relayer);
        (ok,) = address(s.gateway).call(data);
        if (ok) ++_ok;
    }

    // ---- honest use ----

    function act(uint256 seed, uint8 kind, uint256 gasPrice) external tracked {
        (address user, uint256 pk) = _user(seed);
        vm.txGasPrice(bound(gasPrice, 1, 100 gwei));
        Action memory a = _action(user, kind % KIND_COUNT);
        a.maxFee = (seed >> 8) % 2 == 0 ? 0 : 100e6; // free or paid
        if (_gateway(abi.encodeCall(s.gateway.executeAction, (a, _sig(pk, a), noPermit)))) ++_executed[user];
    }

    function send(uint256 seed, uint256 amount) external tracked {
        (address user, uint256 pk) = _user(seed);
        Transfer memory t = _transferIntent(user, user == alice ? bob : alice, bound(amount, 0, 200e6));
        bytes memory sig = _sig(pk, t);
        if (_gateway(abi.encodeCall(s.gateway.executeTransfer, (t, sig, noPermit)))) {
            ++_executed[user];
            (_lastTransfer, _lastSig, _haveLast) = (t, sig, true);
        }
    }

    function redeemRelayed(uint256 seed, uint256 amount) external tracked {
        (address user, uint256 pk) = _user(seed);
        Redeem memory r = _redeemIntent(user, user, bound(amount, 0, 100e6));
        if (_gateway(abi.encodeCall(s.gateway.executeRedeem, (r, _sig(pk, r), noPermit)))) ++_executed[user];
    }

    function redeemDirect(uint256 seed, uint256 amount) external tracked {
        (address user,) = _user(seed);
        vm.prank(user);
        try s.pool.redeem(bound(amount, 0, 50e6), user, 0) {} catch {}
    }

    function mint(uint256 seed, uint256 amount) external tracked {
        (address user,) = _user(seed);
        try s.pool.deposit(bound(amount, 0, 500e6), user) {} catch {}
    }

    function claimPrize(uint256 seed, uint256 round, bool relayed) external tracked {
        round %= ROUNDS;
        (address user, uint256 pk) = _user(seed);
        uint256 amount = (user == alice ? 10e6 : 20e6) + round;
        bytes32[] memory proof = _proofs[round][user == alice ? 0 : 1];
        uint256 before = s.pbUSD.balanceOf(address(s.prizePool));
        if (relayed) {
            Claim memory c = _claimIntent(user, user, round, amount);
            if (_gateway(abi.encodeCall(s.gateway.executeClaim, (c, proof, _sig(pk, c), noPermit)))) {
                ++_executed[user];
            }
        } else {
            try s.prizePool.claim(round, user, amount, proof) {} catch {}
        }
        _paidOut[round] += before - s.pbUSD.balanceOf(address(s.prizePool));
    }

    function cancel(uint256 seed, uint256 jump) external tracked {
        (address user,) = _user(seed);
        jump = bound(jump, 0, 3);
        uint256 target = _nonce(user) + jump;
        vm.prank(user);
        try s.verifier.cancelNonces(target) {
            _cancelled[user] += jump;
        } catch {}
    }

    // ---- hostile use ----

    function replay() external tracked {
        if (!_haveLast) return;
        if (_gateway(abi.encodeCall(s.gateway.executeTransfer, (_lastTransfer, _lastSig, noPermit)))) {
            _replayWorked = true;
        }
    }

    function attack(uint256 seed, uint256 amount) external tracked {
        vm.startPrank(stranger);
        (bool ok,) = address(s.tank).call(abi.encodeCall(s.tank.reimburse, (payable(stranger), amount, false)));
        assertFalse(ok);
        (ok,) = address(s.pbUSD).call(abi.encodeCall(s.pbUSD.mint, (stranger, amount)));
        assertFalse(ok);
        vm.stopPrank();
        (address user,) = _user(seed);
        Transfer memory t = _transferIntent(user, stranger, bound(amount, 1, 10e6));
        (, uint256 wrongPk) = _user(seed % 2 + 1);
        assertFalse(_gateway(abi.encodeCall(s.gateway.executeTransfer, (t, _sig(wrongPk, t), noPermit))));
    }

    function passTime(uint256 seconds_) external {
        vm.warp(vm.getBlockTimestamp() + bound(seconds_, 1, 10 hours));
        vm.txGasPrice(GAS_PRICE);
        uint256 rate = s.feeOracle.rate();
        vm.prank(rateSetter);
        try s.feeOracle.setRate(rate) {} catch {}
    }

    // ---- invariants ----

    function invariant_reserveCoversSupply() public view {
        assertGe(s.pool.reserves(), s.pbUSD.totalSupply());
    }

    function invariant_noncesNeverDecreaseAndCountEveryIntentOnce() public view {
        assertFalse(_nonceWentBack);
        assertFalse(_replayWorked);
        assertEq(_nonce(alice), _executed[alice] + _cancelled[alice]);
        assertEq(_nonce(bob), _executed[bob] + _cancelled[bob]);
    }

    function invariant_claimsStayWithinFunding() public view {
        uint256 left = 0;
        for (uint256 r = 0; r < ROUNDS; ++r) {
            assertLe(_paidOut[r], s.prizePool.funded(r));
            assertEq(_paidOut[r], s.prizePool.claimed(r));
            left += s.prizePool.funded(r) - s.prizePool.claimed(r);
        }
        assertEq(s.pbUSD.balanceOf(address(s.prizePool)), left);
    }

    function invariant_tankOutflowPerDayWithinBudget() public view {
        uint256 budget = s.tank.limits().dailyBudget;
        uint256 sum = 0;
        for (uint256 d = START / 1 days; d <= vm.getBlockTimestamp() / 1 days; ++d) {
            assertLe(_outflow[d], budget);
            sum += _outflow[d];
        }
        assertEq(_tankStart - address(s.tank).balance, sum);
        assertEq(sum % 1e9, 0);
    }

    function invariant_gatewayKeepsNothingAndThiefGetsNothing() public view {
        assertEq(s.pbUSD.balanceOf(address(s.gateway)), 0);
        assertEq(s.reserveToken.balanceOf(address(s.gateway)), 0);
        assertEq(address(s.gateway).balance, 0);
        assertEq(s.pbUSD.balanceOf(stranger), 0);
    }

    /// @dev Guards against a handler in which everything silently fails.
    function afterInvariant() public view {
        assertGt(_ok, 0, "no intent succeeded in this run");
    }
}
