require("@nomicfoundation/hardhat-toolbox");
require("dotenv").config();

/**
 * Hardhat config for Aevum Milestone Escrow.
 *
 * Networks:
 *  - hardhat  : local in-process network for tests / demo.
 *  - aevum    : Aevum Testnet (chain 44005), RPC https://rpc-test.qday.info.
 *               Deployer key comes from AEVUM_DEPLOYER_KEY in .env — never commit it.
 *
 * Shanghai EVM (evmVersion "shanghai"), Solidity ^0.8.20: no transient
 * storage, no Cancun opcodes.
 */
module.exports = {
  solidity: {
    version: "0.8.24",
    settings: {
      evmVersion: "shanghai",
      optimizer: { enabled: true, runs: 200 },
    },
  },
  networks: {
    hardhat: {},
    aevum: {
      url: process.env.AEVUM_RPC_URL || "https://rpc-test.qday.info",
      chainId: 44005,
      accounts:
        process.env.AEVUM_DEPLOYER_KEY && process.env.AEVUM_DEPLOYER_KEY.length > 0
          ? [process.env.AEVUM_DEPLOYER_KEY]
          : [],
    },
  },
  paths: {
    sources: "./contracts",
    tests: "./test",
    cache: "./cache",
    artifacts: "./artifacts",
  },
};
