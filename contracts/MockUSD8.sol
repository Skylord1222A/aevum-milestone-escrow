// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/**
 * @title MockUSD8
 * @notice Mintable ERC-20 with 6 decimals, standing in for tUSD8 on local
 * networks. TESTS AND LOCAL DEMO ONLY — never deployed to Aevum Testnet.
 */
contract MockUSD8 is ERC20 {
    constructor() ERC20("Mock tUSD8", "tUSD8") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    /// @notice Mint `amount` tokens to `to`. Anyone may mint (test token only).
    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}
