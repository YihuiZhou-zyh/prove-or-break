// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IFeeOracle {
    event RateUpdated(uint256 oldRate, uint256 newRate, address indexed by);
    event PriceSet(
        uint8 indexed op, uint256 oldPrice, uint256 newPrice, bool oldFree, bool newFree, address indexed by
    );

    error RateStale(uint256 updatedAt);
    error RateOutOfBounds(uint256 rate);
    error RateJump(uint256 oldRate, uint256 newRate);
    error RateTooSoon(uint256 nextAllowedAt);
    error UnknownOp(uint8 op);

    /// @notice pbUSD base units per 1 TAO (1e18 wei).
    function setRate(uint256 newRate) external;
    function setPrice(uint8 op, uint256 newPrice, bool freeEligible) external;
    function setMarkup(uint256 newMarkupBps) external;

    /// @notice Fee in pbUSD base units. `gasCost` is in wei; 0 means the user pays their own gas.
    /// @return fee what the user pays
    /// @return subsidised true when a discount pushed the fee below the gas cost
    function quote(uint8 op, uint256 gasCost, uint256 discountBps, bool canSubsidise)
        external
        view
        returns (uint256 fee, bool subsidised);
    function priceOf(uint8 op) external view returns (uint256 price, bool freeEligible);
    function rate() external view returns (uint256);
    function rateUpdatedAt() external view returns (uint256);
    function markupBps() external view returns (uint256);
}
