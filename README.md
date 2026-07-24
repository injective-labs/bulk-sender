# INJ BATCH

An atomic native INJ multisender for Injective EVM. Send to many recipients
with one wallet signature and freely mix `0x…` and `inj1…` addresses.

## Features

- Paste any number of addresses into one multiline field, one address per line
- Show a three-address example that disappears when the field receives focus
- Automatically validate and label EVM and Injective Cosmos addresses
- Confirm recipients first, then configure transfer amounts in a separate step
- Choose one fixed amount for every recipient or enter custom amounts per address
- Convert Injective Bech32 (`inj1…`) addresses to 20-byte EVM addresses locally
- Send one atomic batch through the official Injective Multicall3 deployment
- Switch between Mainnet (Chain ID `1776`) and Testnet (Chain ID `1439`)
- Connect a wallet, read its balance, simulate gas, and open the transaction in
  Blockscout
- Non-custodial: private keys never leave the wallet

## Run locally

```bash
npm install
npm run dev
```

## Safety

The current version sends native INJ on Injective EVM. Every child transfer is
atomic: if one target rejects the transfer, the complete transaction reverts.
Generic Cosmos Hub `cosmos1…` addresses are rejected because their derivation
scheme differs. Only Injective `inj1…` addresses map directly to EVM addresses.

Network parameters and the Multicall3 address come from the
[Injective EVM Network Information](https://docs.injective.network/developers-evm/network-information)
and [Injective FAQ](https://docs.injective.network/faq).
