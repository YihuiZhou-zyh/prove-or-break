// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {PausableModule, Module} from "./Module.sol";
import {IResultOracle} from "./interfaces/IResultOracle.sol";

/// @title Round results: M of N validator signatures, then a challenge period
/// @notice A result is final once its challenge period has passed without a veto. A final result never changes.
contract ResultOracle is PausableModule, EIP712, IResultOracle {
    bytes32 private constant RESULT_TYPEHASH = keccak256("Result(uint256 round,bytes32 root,uint256 total)");
    uint256 public constant MAX_VALIDATORS = 32;
    uint256 public constant MIN_CHALLENGE_PERIOD = 10 minutes;
    uint256 public constant MAX_CHALLENGE_PERIOD = 7 days;

    uint256 public epoch;
    uint256 public threshold;
    uint256 public challengePeriod;
    mapping(uint256 epoch => mapping(address => bool)) private _isValidator;
    mapping(uint256 round => Result) private _results;
    mapping(bytes32 structHash => bool) private _vetoed;

    constructor(address manager, address[] memory validators, uint256 threshold_, uint256 challengePeriod_)
        Module(manager)
        EIP712("ProveOrBreakResults", "1")
    {
        _setValidators(validators, threshold_);
        _requireInRange("challengePeriod", challengePeriod_, MIN_CHALLENGE_PERIOD, MAX_CHALLENGE_PERIOD);
        challengePeriod = challengePeriod_;
    }

    function submitResult(uint256 round, bytes32 root, uint256 total, bytes[] calldata sigs) external whenNotPaused {
        if (root == bytes32(0) || total == 0 || total > type(uint128).max) revert BadResult();
        if (_results[round].finalAt != 0) revert ResultExists(round);
        bytes32 structHash = _hashResult(round, root, total);
        // The old signatures stay valid cryptographically, so a vetoed result must be remembered.
        if (_vetoed[structHash]) revert ResultWasVetoed(round, root);

        // Ascending order makes duplicates impossible. All signers must be validators, which bounds the loop.
        if (sigs.length < threshold) revert NotEnoughSignatures(sigs.length, threshold);
        bytes32 digest = _hashTypedDataV4(structHash);
        address last = address(0);
        for (uint256 i = 0; i < sigs.length; ++i) {
            address signer = ECDSA.recoverCalldata(digest, sigs[i]);
            if (signer <= last) revert SignersNotAscending();
            if (!_isValidator[epoch][signer]) revert NotAValidator(signer);
            last = signer;
        }

        uint64 finalAt = uint64(block.timestamp + challengePeriod);
        _results[round] = Result(root, uint128(total), finalAt);
        emit ResultSubmitted(round, root, total, finalAt);
    }

    function veto(uint256 round, bytes32 reason) external restricted {
        Result memory r = _results[round];
        if (r.finalAt == 0 || block.timestamp >= r.finalAt) revert NothingToVeto(round);
        _vetoed[_hashResult(round, r.root, r.total)] = true;
        delete _results[round];
        emit ResultVetoed(round, r.root, reason, msg.sender);
    }

    /// @notice Replace the whole set. `validators` must be in ascending order.
    function setValidators(address[] calldata validators, uint256 newThreshold) external restricted {
        _setValidators(validators, newThreshold);
    }

    /// @notice Applies to results submitted from now on.
    function setChallengePeriod(uint256 newPeriod) external restricted {
        _requireInRange("challengePeriod", newPeriod, MIN_CHALLENGE_PERIOD, MAX_CHALLENGE_PERIOD);
        emit ParameterChanged("challengePeriod", challengePeriod, newPeriod, msg.sender);
        challengePeriod = newPeriod;
    }

    function finalResult(uint256 round) external view returns (bytes32 root, uint256 total) {
        Result memory r = _results[round];
        if (r.finalAt == 0 || block.timestamp < r.finalAt) revert ResultNotFinal(round);
        return (r.root, r.total);
    }

    function resultOf(uint256 round) external view returns (Result memory) {
        return _results[round];
    }

    function isValidator(address account) external view returns (bool) {
        return _isValidator[epoch][account];
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    /// @dev At least 2 signatures and always a strict majority.
    function _setValidators(address[] memory validators, uint256 newThreshold) private {
        uint256 n = validators.length;
        if (n > MAX_VALIDATORS || newThreshold > n || newThreshold < 2 || newThreshold * 2 <= n) {
            revert BadValidatorSet();
        }
        uint256 e = ++epoch; // drops the old set without looping over it
        address last = address(0);
        for (uint256 i = 0; i < n; ++i) {
            if (validators[i] <= last) revert BadValidatorSet();
            last = validators[i];
            _isValidator[e][last] = true;
        }
        emit ValidatorsSet(e, validators, threshold, newThreshold, msg.sender);
        threshold = newThreshold;
    }

    function _hashResult(uint256 round, bytes32 root, uint256 total) private pure returns (bytes32) {
        return keccak256(abi.encode(RESULT_TYPEHASH, round, root, total));
    }
}
