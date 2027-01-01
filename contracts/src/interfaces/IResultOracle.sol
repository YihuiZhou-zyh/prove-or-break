// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IResultOracle {
    struct Result {
        bytes32 root;
        uint128 total;
        uint64 finalAt;
    }

    event ValidatorsSet(
        uint256 indexed epoch, address[] validators, uint256 oldThreshold, uint256 newThreshold, address indexed by
    );
    event ResultSubmitted(uint256 indexed round, bytes32 root, uint256 total, uint256 finalAt);
    event ResultVetoed(uint256 indexed round, bytes32 root, bytes32 indexed reason, address indexed by);

    error BadValidatorSet();
    error NotEnoughSignatures(uint256 given, uint256 needed);
    error NotAValidator(address signer);
    error SignersNotAscending();
    error ResultExists(uint256 round);
    error ResultWasVetoed(uint256 round, bytes32 root);
    error NothingToVeto(uint256 round);
    error ResultNotFinal(uint256 round);
    error BadResult();

    /// @notice Anyone may submit. `sigs` must be ordered by ascending signer address.
    function submitResult(uint256 round, bytes32 root, uint256 total, bytes[] calldata sigs) external;
    /// @notice Kill a result that is still inside its challenge period. Effective immediately.
    function veto(uint256 round, bytes32 reason) external;
    function setValidators(address[] calldata validators, uint256 newThreshold) external;
    function setChallengePeriod(uint256 newPeriod) external;

    /// @notice Reverts unless the round has a result whose challenge period is over.
    function finalResult(uint256 round) external view returns (bytes32 root, uint256 total);
    function resultOf(uint256 round) external view returns (Result memory);
    function isValidator(address account) external view returns (bool);
    function threshold() external view returns (uint256);
    function challengePeriod() external view returns (uint256);
    function domainSeparator() external view returns (bytes32);
}
