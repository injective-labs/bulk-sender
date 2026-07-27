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
- Connect only through INJ Pass, read its balance, simulate gas, request a
  passkey-secured signature, and open the transaction in Blockscout
- Reuse the authenticated INJ Pass host wallet when running as a mini-app
- Non-custodial: private keys never leave the wallet

## Run locally

```bash
npm install
npm run dev
```

The production INJ Pass embed URL is used by default. To point at a local or
staging INJ Pass frontend, copy `.env.example` to `.env.local` and change
`NEXT_PUBLIC_INJPASS_EMBED_URL`.

## Safety

The current version sends native INJ on Injective EVM. Every child transfer is
atomic: if one target rejects the transfer, the complete transaction reverts.
Generic Cosmos Hub `cosmos1…` addresses are rejected because their derivation
scheme differs. Only Injective `inj1…` addresses map directly to EVM addresses.

Network parameters and the Multicall3 address come from the
[Injective EVM Network Information](https://docs.injective.network/developers-evm/network-information)
and [Injective FAQ](https://docs.injective.network/faq).
