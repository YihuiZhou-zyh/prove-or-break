// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {Deployer} from "./Deployer.sol";
import {Roles} from "../src/lib/Roles.sol";

/// @notice Deploy everything to chain 945 or a local anvil. Reverts on any other chain and on any permission mismatch.
///
/// Required: DEPLOYER_PRIVATE_KEY, VALIDATORS (comma-separated, at least 2 addresses).
/// Optional addresses, all defaulting to the deployer: ADMIN, GUARDIAN, PRICING, RATE_SETTER, TANK_MANAGER,
///   TREASURY_MANAGER, LIMITS_MANAGER, COMPLIANCE, VIP_MANAGER, RESULT_ADMIN, RELAYER.
/// Optional numbers: THRESHOLD, MIN_DELAY, CHALLENGE_PERIOD (seconds), TAO_RATE (pbUSD base units per TAO),
///   TANK_MAX_GAS_PRICE, TANK_MAX_PER_TX, TANK_DAILY_BUDGET, TANK_DAILY_FREE_BUDGET, TANK_FUND (all wei),
///   MOCK_MINT (mUSD base units, minted to the deployer).
///
/// forge script script/Deploy.s.sol --rpc-url <url> --broadcast --slow
contract Deploy is Script, Deployer {
    function run() external returns (System memory s) {
        if (block.chainid != 945 && block.chainid != 31337) revert NotATestChain(block.chainid);
        uint256 key = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address deployer = vm.addr(key);
        Config memory c = _config(deployer);

        vm.startBroadcast(key);
        s = _deploy(c);
        uint256 fund = vm.envOr("TANK_FUND", uint256(0));
        if (fund != 0) {
            (bool ok,) = address(s.tank).call{value: fund}("");
            require(ok, "tank funding failed");
        }
        uint256 mockMint = vm.envOr("MOCK_MINT", uint256(0));
        if (mockMint != 0) s.reserveToken.mint(deployer, mockMint);
        vm.stopBroadcast();

        _print(s);
    }

    function _config(address deployer) private view returns (Config memory c) {
        c = _defaultConfig(deployer, _sorted(vm.envAddress("VALIDATORS", ",")));
        c.holders[Roles.ADMIN] = vm.envOr("ADMIN", deployer);
        c.holders[Roles.GUARDIAN] = vm.envOr("GUARDIAN", deployer);
        c.holders[Roles.PRICING] = vm.envOr("PRICING", deployer);
        c.holders[Roles.RATE] = vm.envOr("RATE_SETTER", deployer);
        c.holders[Roles.TANK] = vm.envOr("TANK_MANAGER", deployer);
        c.holders[Roles.TREASURY] = vm.envOr("TREASURY_MANAGER", deployer);
        c.holders[Roles.LIMITS_RAISE] = vm.envOr("LIMITS_MANAGER", deployer);
        c.holders[Roles.LIMITS_LOWER] = vm.envOr("LIMITS_MANAGER", deployer);
        c.holders[Roles.COMPLIANCE] = vm.envOr("COMPLIANCE", deployer);
        c.holders[Roles.VIP_MANAGER] = vm.envOr("VIP_MANAGER", deployer);
        c.holders[Roles.RESULT_ADMIN] = vm.envOr("RESULT_ADMIN", deployer);
        c.holders[Roles.RESULT_VETO] = vm.envOr("RESULT_ADMIN", deployer);
        c.holders[Roles.RELAYER] = vm.envOr("RELAYER", deployer);

        c.threshold = vm.envOr("THRESHOLD", c.threshold);
        c.minDelay = uint32(vm.envOr("MIN_DELAY", uint256(c.minDelay)));
        c.challengePeriod = vm.envOr("CHALLENGE_PERIOD", c.challengePeriod);
        c.rate = vm.envOr("TAO_RATE", c.rate);
        c.tankLimits.maxGasPrice = uint64(vm.envOr("TANK_MAX_GAS_PRICE", uint256(c.tankLimits.maxGasPrice)));
        c.tankLimits.maxPerTx = uint64(vm.envOr("TANK_MAX_PER_TX", uint256(c.tankLimits.maxPerTx)));
        c.tankLimits.dailyBudget = uint96(vm.envOr("TANK_DAILY_BUDGET", uint256(c.tankLimits.dailyBudget)));
        c.tankLimits.dailyFreeBudget = uint96(vm.envOr("TANK_DAILY_FREE_BUDGET", uint256(c.tankLimits.dailyFreeBudget)));
    }

    function _sorted(address[] memory a) private pure returns (address[] memory) {
        for (uint256 i = 1; i < a.length; ++i) {
            for (uint256 j = i; j > 0 && a[j - 1] > a[j]; --j) {
                (a[j - 1], a[j]) = (a[j], a[j - 1]);
            }
        }
        return a;
    }

    function _print(System memory s) private view {
        console.log("CHAIN_ID=%s", block.chainid);
        console.log("PET_ACCESS_MANAGER=%s", address(s.manager));
        console.log("MOCK_USD=%s", address(s.reserveToken));
        console.log("PBUSD=%s", address(s.pbUSD));
        console.log("RESERVE_POOL=%s", address(s.pool));
        console.log("TREASURY=%s", address(s.treasury));
        console.log("INTENT_VERIFIER=%s", address(s.verifier));
        console.log("DELEGATION_REGISTRY=%s", address(s.delegations));
        console.log("ACCOUNT_POLICY=%s", address(s.policy));
        console.log("FEE_ORACLE=%s", address(s.feeOracle));
        console.log("GAS_TANK=%s", address(s.tank));
        console.log("ACTION_LEDGER=%s", address(s.ledger));
        console.log("RESULT_ORACLE=%s", address(s.resultOracle));
        console.log("PRIZE_POOL=%s", address(s.prizePool));
        console.log("PET_GATEWAY=%s", address(s.gateway));
    }
}
