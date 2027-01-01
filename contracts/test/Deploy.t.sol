// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {IAccessManager} from "@openzeppelin/contracts/access/manager/IAccessManager.sol";
import {Test} from "forge-std/Test.sol";
import {Deploy} from "../script/Deploy.s.sol";
import {Deployer} from "../script/Deployer.sol";
import {Roles} from "../src/lib/Roles.sol";
import {Base} from "./Base.t.sol";

contract DeployScriptTest is Test {
    function test_scriptRunsLocallyAndRefusesOtherChains() public {
        uint256 key = uint256(keccak256("deployer"));
        address deployer = vm.addr(key);
        vm.deal(deployer, 10 ether);
        vm.setEnv("DEPLOYER_PRIVATE_KEY", vm.toString(bytes32(key)));
        // unsorted on purpose
        vm.setEnv(
            "VALIDATORS",
            string.concat(
                vm.toString(address(0x30000)), ",", vm.toString(address(0x10000)), ",", vm.toString(address(0x20000))
            )
        );
        vm.setEnv("RELAYER", vm.toString(address(0x40000)));
        vm.setEnv("GUARDIAN", vm.toString(address(0x50000)));
        vm.setEnv("TANK_FUND", "500000000000000000");

        Deploy script = new Deploy();
        Deployer.System memory s = script.run();
        assertEq(address(s.tank).balance, 0.5 ether);
        assertEq(s.resultOracle.threshold(), 2);
        (bool isRelayer,) = s.manager.hasRole(Roles.RELAYER, address(0x40000));
        assertTrue(isRelayer);
        (, uint32 delay) = s.manager.hasRole(Roles.ADMIN, deployer);
        assertEq(delay, 1 hours);

        vm.chainId(945);
        script.run();
        uint256[3] memory wrong = [uint256(1), 964, 11155111];
        for (uint256 i = 0; i < 3; ++i) {
            vm.chainId(wrong[i]);
            vm.expectRevert(abi.encodeWithSelector(Deployer.NotATestChain.selector, wrong[i]));
            script.run();
        }
    }
}

/// @notice The final check in the deployment must notice a wrong permission.
contract PermissionCheckTest is Base {
    function check() external {
        _assertPermissions(_testConfig(), s);
    }

    function _asAdmin(bytes memory data) private {
        _scheduled(admin, address(s.manager), data);
    }

    function test_cleanDeploymentPasses() public {
        this.check();
    }

    function test_wrongFunctionRoleIsNoticed() public {
        bytes4[] memory f = new bytes4[](1);
        f[0] = s.tank.withdraw.selector;
        _asAdmin(abi.encodeCall(IAccessManager.setTargetFunctionRole, (address(s.tank), f, Roles.RELAYER)));
        vm.expectPartialRevert(Deployer.PermissionMismatch.selector);
        this.check();
    }

    function test_extraRoleIsNoticed() public {
        _asAdmin(abi.encodeCall(IAccessManager.grantRole, (Roles.GATEWAY, relayer, 0)));
        vm.expectPartialRevert(Deployer.PermissionMismatch.selector);
        this.check();
    }

    function test_missingRoleIsNoticed() public {
        _asAdmin(abi.encodeCall(IAccessManager.revokeRole, (Roles.RELAYER, relayer)));
        vm.expectPartialRevert(Deployer.PermissionMismatch.selector);
        this.check();
    }

    function test_changedDelayIsNoticed() public {
        _asAdmin(abi.encodeCall(IAccessManager.grantRole, (Roles.TANK, tankManager, 2 hours)));
        vm.expectPartialRevert(Deployer.PermissionMismatch.selector);
        this.check();
    }

    function test_bootstrapAdminIsGone() public view {
        (bool isAdmin,) = s.manager.hasRole(Roles.ADMIN, address(this));
        assertFalse(isAdmin);
    }
}
